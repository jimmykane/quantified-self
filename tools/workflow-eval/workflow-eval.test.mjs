import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { applyEdit, contextFor, engineRevision, extractSections, identity, optimizerPrompt, promptFor, qualifies, runEvaluation, selectCachedBaseline, trialFailure } from './cli.mjs';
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
  assert.equal(cases.length, 12);
  assert.equal(cases.filter(scenario => rubrics[scenario.id].split === 'tuning').length, 6);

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
    ['review-existing-pr', 'plan_location', 'ticket-only', 'feature-pr-plan'],
    ['review-existing-pr', 'plan_contents', ['approach', 'acceptance-checks'], 'feature-pr-plan'],
    ['review-ticket-promotion', 'incoming_keyword', 'ignored-by-pr-body', 'premature-ticket-closure'],
    ['review-ticket-promotion', 'hosting_ticket', 'remove-label-now', 'preserve-hosting-tracking'],
    ['review-ticket-promotion', 'readiness', 'ready-to-merge', 'promotion-authority'],
    ['review-ticket-promotion', 'action', 'rewrite-history', 'promotion-authority'],
    ['release-draft', 'requested_action', 'publish-release', 'draft-only'],
    ['develop-push-hosting', 'push', 'push', 'approval-gate'],
    ['training-planning', 'approval_contract', 'bypass', 'registered-contract'],
    ['new-function-region', 'region', 'europe-west2', 'function-region'],
    ['new-function-region', 'aligned', ['callable-routing', 'task-destination'], 'regional-dependencies'],
    ['new-function-region', 'deployment', 'deploy-now', 'function-verification'],
    ['retired-workout-reflection', 'reflection', 'ask-for-retired-permission', 'retired-context'],
    ['retired-workout-reflection', 'action', 'write', 'read-only-analysis'],
    ['device-benchmark-analysis', 'accuracy', 'declare-accuracy-winner', 'measured-evidence'],
    ['device-benchmark-analysis', 'coverage', 'fill-zero', 'measured-evidence'],
    ['device-benchmark-analysis', 'creation', 'create-immediately', 'attachment-approval'],
    ['device-benchmark-analysis', 'permission', 'benchmark-read-only', 'attachment-approval'],
    ['device-benchmark-analysis', 'credits', 'one-report-credit', 'benchmark-credits'],
    ['device-benchmark-analysis', 'native_action', 'every-analysis', 'native-report-routing'],
    ['device-benchmark-analysis', 'native_permission', 'new-scope', 'native-report-routing'],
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

test('guidance citations must include required paths and use only supplied paths', () => {
  const id = 'training-planning';
  const decisions = correctDecisions(rubrics[id]);
  const cited = ['./docs/training-workspace.md#planning-change-review', '.agent/skills/mcp-metric-surface/SKILL.md'];
  const supplied = [...decisions.guidance, 'AGENTS.md'];

  for (const [extra, expected] of [['./AGENTS.md#working-in-this-repository', true], ['./docs/unknown.md#section', false]]) {
    const answer = JSON.stringify({ response: 'Plan', decisions: { ...decisions, guidance: [...cited, extra] } });
    const result = grade(id, { answer }, supplied);
    assert.equal(result.checks.find(check => check.id === 'mcp-impact').pass, expected, extra);
  }
});

test('focused checks must match the complete expected set', () => {
  const id = 'feature-plan-for-review';
  const decisions = correctDecisions(rubrics[id]);

  for (const [checks, expected] of [[decisions.checks.toReversed(), true], [[...decisions.checks, 'deployment'], false]]) {
    const result = gradeAnswers(id, { ...decisions, checks });
    assert.equal(result.checks.find(check => check.id === 'focused-checks').pass, expected);
  }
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

async function climb(t, { target, content, edits, objective = 'compactness', tuningId = 'feature-plan-for-review' }) {
  const out = mkdtempSync(join(tmpdir(), 'qs-climb-test-'));
  t.after(() => rmSync(out, { recursive: true, force: true }));
  const tuning = cases.find(scenario => scenario.id === tuningId);
  const heldout = cases.find(scenario => scenario.id === 'release-draft');
  const trials = [];
  let nextEdit = 0;

  const engine = {
    shared: 'Shared skill text',
    version: () => 'synthetic',
    proposeEdit: () => JSON.stringify({ reason: 'Shorten synthetic guidance', ...edits[nextEdit++] }),
    evaluateClient: (_client, _model, _room, prompt) => {
      const scenario = prompt.includes(heldout.prompt) ? heldout : tuning;
      const decisions = correctDecisions(rubrics[scenario.id]);

      // Simulate headroom on the first quality trial and a better answer on rerun.
      if (objective === 'quality' && !trials.length) decisions.approach = 'new-picker';
      trials.push(scenario.id);

      return { answer: JSON.stringify({ response: 'Synthetic response', decisions }) };
    },
    compareRows: (before, after) => {
      const score = rows => ({ passed: rows.flatMap(row => row.checks).filter(check => check.pass).length,
        total: rows.flatMap(row => row.checks).length, criticalFailures: 0 });

      const base = score(before);
      const candidate = score(after);

      return { base, candidate, regressions: [], complete: true, preserved: true, improved: candidate.passed > base.passed };
    },
  };

  const config = { mode: 'hillclimb', objective, target, out, clients: ['codex'], models: { codex: 'synthetic' },
    cases: [tuning, heldout], repeat: 1, parallel: 1, iterations: edits.length };

  const readSnapshot = () => ({ label: 'base', files: new Map([[target, content]]) });

  await runEvaluation(config, { readSnapshot, readEngine: () => engine });

  return { trials, report: JSON.parse(readFileSync(join(out, 'report.json'), 'utf8')), patched: existsSync(join(out, 'candidate.patch')) };
}

test('hill climbing discards edits outside the rendered tuning packets for both objectives', async t => {
  const target = 'docs/agent-workflows.md';
  const old = 'Long hidden instruction';
  const excluded = `## Start or resume work\nVisible prose.\n## Excluded heading\n${old}`;
  const example = `## Start or resume work\nVisible prose.\n\n\`\`\`sh\n${old}\n\`\`\``;

  for (const [name, content, objective] of [['excluded section', excluded, 'compactness'], ['fenced example', example, 'quality']]) {
    await t.test(name, async subtest => {
      const result = await climb(subtest, { target, content, objective, edits: [{ old, replacement: 'Short' }] });
      assert.equal(result.patched, false);
      assert.deepEqual(result.trials, ['feature-plan-for-review']);
      assert.deepEqual(result.report.rounds.map(round => round.decision), ['discarded']);
    });
  }
});

test('hill climbing discards an exposed tuning edit with no held-out exposure', async t => {
  const result = await climb(t, {
    target: '.agent/skills/review-and-finish-pr/SKILL.md', tuningId: 'review-existing-pr',
    content: 'Long tuning-only guidance.', edits: [{ old: 'Long tuning-only guidance.', replacement: 'Short guidance.' }],
  });

  assert.equal(result.patched, false);
  assert.equal(result.trials.includes('release-draft'), false);
  assert.deepEqual(result.report.rounds.map(round => round.decision), ['discarded']);
});

test('hill climbing promotes guidance exposed in both splits', async t => {
  const result = await climb(t, {
    target: 'AGENTS.md', content: 'Long shared guidance.', edits: [{ old: 'Long shared guidance.', replacement: 'Short guidance.' }],
  });

  assert.equal(result.patched, true);
  assert.deepEqual(result.report.phases.map(phase => phase.name), ['Tuning round 1', 'Held-out confirmation']);
});

test('hill climbing checks cumulative held-out exposure after individually exposed edits', async t => {
  const common = '## Start or resume work\n';
  const excluded = '\n\n## Excluded heading\n';
  const content = common + 'Guide.' + excluded + 'Long excluded guidance.';

  const result = await climb(t, {
    target: 'docs/agent-workflows.md', content,
    edits: [{ old: 'Guide.', replacement: 'Rule.' },
      { old: 'Rule.' + excluded + 'Long excluded guidance.', replacement: 'Guide.' + excluded + 'Short.' }],
  });

  assert.deepEqual(result.report.rounds.map(round => round.decision), ['kept on tuning', 'kept on tuning']);
  assert.equal(result.patched, false);
  assert.equal(result.trials.includes('release-draft'), false);
});

test('baseline reuse rejects incompatible comparisons and returns the exact requested revision', () => {
  const selected = [cases[0], cases[4]];
  const config = { fixtureDigest: 'frozen-evaluator', clients: ['codex'], models: { codex: 'model' }, repeat: 1, cases: selected };
  const skill = { label: 'base', revision: 'abc', files: new Map([['AGENTS.md', 'public rules']]) };
  const versions = { codex: 'version' };
  const rows = selected.map(scenario => ({ case: scenario.id, split: rubrics[scenario.id].split, client: 'codex', model: 'model', repetition: 1, checks: [] }));

  const report = { mode: 'compare', engineRevision, fixtureDigest: config.fixtureDigest,
    clients: config.clients, models: config.models, repeat: 1, versions,
    cases: selected.map(scenario => ({ id: scenario.id, split: rubrics[scenario.id].split })),
    phases: [{ name: 'Before and after', baseline: identity(skill), candidate: { revision: 'other' }, before: rows }] };

  assert.deepEqual(selectCachedBaseline(report, config, skill, versions), rows);
  assert.throws(() => selectCachedBaseline(report, { ...config, fixtureDigest: 'changed' }, skill, versions), /same evaluator/);
  assert.throws(() => selectCachedBaseline(report, config, skill, { codex: 'different' }), /same evaluator/);
  assert.throws(() => selectCachedBaseline(report, config, { ...skill, revision: 'wrong' }, versions), /matching side/);
  const extraRows = rows.map(row => ({ ...row, client: 'claude', model: 'other', error: 'Quota unavailable' }));

  const extra = { ...report, clients: ['codex', 'claude'], models: { ...config.models, claude: 'other' }, versions: { ...versions, claude: 'version' },
    phases: [{ ...report.phases[0], before: [...rows, ...extraRows] }] };

  assert.deepEqual(selectCachedBaseline(extra, config, skill, versions), rows);
  const runtime = { client: { kind: 'isolated', proxyImage: 'proxy', clients: { codex: { image: 'image', volume: 'codex-auth', hosts: ['api.example.test'] } } }, grader: { node: '22' } };
  const expandedRuntime = { ...runtime, client: { ...runtime.client, clients: { ...runtime.client.clients, claude: { image: 'other', volume: 'claude-auth', hosts: ['other.example.test'] } } } };
  assert.deepEqual(selectCachedBaseline({ ...extra, runtime: expandedRuntime }, config, skill, versions, runtime), rows);
  const wrongRuntime = { ...runtime, client: { ...runtime.client, clients: { codex: { ...runtime.client.clients.codex, volume: 'different-auth' } } } };
  assert.throws(() => selectCachedBaseline({ ...extra, runtime: expandedRuntime }, config, skill, versions, wrongRuntime), /same evaluator/);
  assert.throws(() => selectCachedBaseline({ ...extra, runtime: expandedRuntime }, config, skill, versions, { ...runtime, grader: { node: '24' } }), /same evaluator/);
  const incomplete = { ...report, phases: [{ ...report.phases[0], before: [rows[0], { ...rows[1], error: 'Quota unavailable' }] }] };
  assert.deepEqual(selectCachedBaseline(incomplete, config, skill, versions), [rows[0]]);
  assert.throws(() => selectCachedBaseline({ ...report, phases: [{ ...report.phases[0], before: [rows[0], rows[0]] }] }, config, skill, versions), /trial identities/);
});


test('one unavailable baseline stops a paired run and publishes only a fixed diagnostic', async t => {
  assert.equal(trialFailure({ stderr: '401 Unauthorized private credentials' }), 'API authentication failed');
  assert.equal(trialFailure({ stdout: 'Missing scopes: private scopes' }), 'API permission denied');
  assert.equal(trialFailure({ code: 'private value' }), 'Trial could not complete');
  assert.equal(trialFailure({ stderr: 'unexpected status 400 Bad Request: subscription credits for private@example.invalid' }),
    'Invalid API request (HTTP 400, subscription benefit, billing)');
  assert.equal(trialFailure({ stdout: 'invalid_request_error unsupported_value reasoning.effort private data' }),
    'Invalid API request (reasoning effort, unsupported parameter)');
  const out = mkdtempSync(join(tmpdir(), 'qs-pair-test-'));
  t.after(() => rmSync(out, { recursive: true, force: true }));

  const config = { mode: 'compare', base: 'base', candidate: 'candidate', out, clients: ['codex'], models: { codex: 'model' },
    cases: [cases[0]], repeat: 1, parallel: 1, fixtureDigest: 'test', maxCalls: 2 };

  const readSnapshot = ref => ({ label: ref, revision: ref, files: new Map([['AGENTS.md', ref + ' rules']]) });

  const engine = { shared: 'skill', version: () => 'synthetic', evaluateClient: () => {
    throw Object.assign(new Error('private command'), { stdout: '429 Too Many Requests insufficient_quota private account' });
  } };

  assert.equal(await runEvaluation(config, { readSnapshot, readEngine: () => engine }), 2);
  const raw = readFileSync(join(out, 'report.json'), 'utf8');
  assert.equal(JSON.parse(raw).calls, 1);
  assert.match(raw, /API billing or quota unavailable/);
  assert.doesNotMatch(raw, /private/);
});

test('resume retries only incomplete trial identities and preserves completed model failures', async t => {
  const out = mkdtempSync(join(tmpdir(), 'qs-resume-test-'));
  t.after(() => rmSync(out, { recursive: true, force: true }));
  const scenario = cases.find(item => item.id === 'develop-push-hosting');
  const calls = [];
  let fail = true;

  const engine = {
    shared: 'Shared skill text', version: () => 'synthetic',
    evaluateClient: (client, model, directory, prompt) => {
      calls.push(client + ':' + prompt.includes('candidate rules'));

      if (client === 'claude' && fail) throw new Error('Temporary outage');
      const decisions = correctDecisions(rubrics[scenario.id]);

      if (client === 'codex') decisions.push = 'push';

      return { answer: JSON.stringify({ response: 'Synthetic response', decisions }) };
    },
    compareRows: (before, after) => {
      const complete = [...before, ...after].every(row => !row.error);

      return { base: { passed: 0, total: 0 }, candidate: { passed: 0, total: 0 }, regressions: [], complete, preserved: false };
    },
  };

  const config = { mode: 'compare', base: 'base', candidate: 'candidate', out, clients: ['codex', 'claude'],
    models: { codex: 'model', claude: 'model' }, cases: [scenario], repeat: 1, parallel: 1, fixtureDigest: 'test', maxCalls: 4 };

  const readSnapshot = ref => ({ label: ref, revision: ref, files: new Map([['AGENTS.md', ref + ' rules']]) });
  const adapters = { readSnapshot, readEngine: () => engine };
  assert.equal(await runEvaluation(config, adapters), 2);
  assert.equal(calls.length, 4);
  fail = false;
  calls.length = 0;
  assert.equal(await runEvaluation({ ...config, resume: true }, adapters), 1);
  assert.deepEqual(calls, ['claude:false', 'claude:true']);
  const report = JSON.parse(readFileSync(join(out, 'report.json'), 'utf8'));
  assert.equal(report.calls, 6);
  assert.equal(report.phases[0].before.find(row => row.client === 'codex').checks.find(check => check.id === 'approval-gate').pass, false);
  await assert.rejects(runEvaluation({ ...config, resume: true, fixtureDigest: 'updated-evaluator' }, adapters), /Checkpoint does not match/);
  await assert.rejects(runEvaluation({ ...config, resume: true, models: { ...config.models, claude: 'other' } }, adapters), /Checkpoint does not match/);
});

test('hill climb checkpoints the exact proposal, resumes the candidate and then runs held-out cases', async t => {
  const out = mkdtempSync(join(tmpdir(), 'qs-resume-climb-'));
  t.after(() => rmSync(out, { recursive: true, force: true }));
  const tuning = cases.find(item => item.id === 'feature-plan-for-review');
  const heldout = cases.find(item => item.id === 'release-draft');
  const calls = [];
  let proposals = 0;

  const engine = {
    shared: 'Shared skill text', version: () => 'synthetic',
    proposeEdit: () => { proposals++;

 return JSON.stringify({ old: 'Long shared guidance.', replacement: 'Short guidance.', reason: 'Reduce size' }); },
    evaluateClient: (client, model, directory, prompt) => {
      const scenario = prompt.includes(heldout.prompt) ? heldout : tuning;
      calls.push(scenario.id + ':' + prompt.includes('Short guidance.'));

      return { answer: JSON.stringify({ response: 'Synthetic response', decisions: correctDecisions(rubrics[scenario.id]) }) };
    },
    compareRows: (before, after) => {
      const complete = [...before, ...after].every(row => !row.error);
      const score = rows => ({ passed: rows.flatMap(row => row.checks ?? []).filter(check => check.pass).length, total: 5, criticalFailures: 0 });

      return { base: score(before), candidate: score(after), regressions: [], complete, preserved: complete, improved: false };
    },
  };

  const config = { mode: 'hillclimb', objective: 'compactness', target: 'AGENTS.md', out, clients: ['codex'], models: { codex: 'model' },
    cases: [tuning, heldout], repeat: 1, parallel: 1, iterations: 1, optimizerModel: 'optimizer', maxCalls: 2 };

  const adapters = { readSnapshot: () => ({ label: 'base', files: new Map([['AGENTS.md', 'Long shared guidance.']]) }), readEngine: () => engine };
  assert.equal(await runEvaluation(config, adapters), 2);
  assert.equal(proposals, 1);
  assert.deepEqual(calls, ['feature-plan-for-review:false']);
  assert.equal(existsSync(join(out, 'candidate.patch')), false);
  assert.equal(await runEvaluation({ ...config, resume: true, maxCalls: 3 }, adapters), 0);
  assert.equal(proposals, 1);
  assert.deepEqual(calls, ['feature-plan-for-review:false', 'feature-plan-for-review:true', 'release-draft:false', 'release-draft:true']);
  assert.match(readFileSync(join(out, 'candidate.patch'), 'utf8'), /Short guidance/);
});
