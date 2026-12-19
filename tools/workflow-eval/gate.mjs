import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { configDigest, contextFor, engineRevision, identity, snapshot } from './cli.mjs';
import { executionCheckSchema, executionIds } from './execution.mjs';
import { fixtureToolBoundary, fixtureVersions } from './fixture-tools.mjs';
import { commonGuidance, decisionCheckSchema, rubrics } from './rubrics.mjs';

const root = fileURLToPath(new URL('../../', import.meta.url));
const receiptDirectory = '.agent/evals/evidence';
export const requiredClients = ['codex', 'claude', 'antigravity'];
const defaultModels = { codex: 'gpt-6.2-sol', claude: 'claude-haiku-5-5', antigravity: 'gemini-4-hydrogen-low' };
const hex = /^[0-9a-f]{64}$/;
const commitSha = /^[0-9a-f]{40}$/;
const versionText = /^[A-Za-z0-9][A-Za-z0-9 ._:/()+@-]{0,119}$/;

function git(repository, ...args) {
  return execFileSync('git', ['-C', repository, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 8 * 1024 * 1024 });
}

function revision(repository, ref) {
  assert.match(ref, /\S/);

  return git(repository, 'rev-parse', '--verify', '--end-of-options', ref + '^{commit}').trim();
}

function blob(repository, ref, path) {
  const entry = git(repository, 'ls-tree', '-z', ref, '--', path);

  return entry.match(/^\d+ blob ([0-9a-f]{40})\t/)?.[1] ?? null;
}

function hash(value) { return createHash('sha256').update(value).digest('hex'); }

function digest(value) { return hash(JSON.stringify(value)); }

const coverage = new Map();

for (const [id, rubric] of Object.entries(rubrics)) {
  for (const doc of [...commonGuidance, ...rubric.docs]) {
    const entries = coverage.get(doc.path) ?? [];
    entries.push({ id, sections: doc.sections });
    coverage.set(doc.path, entries);
  }
}

function canonicalPath(path) {
  return path.startsWith('.agents/skills/') ? '.agent/' + path.slice('.agents/'.length) : path;
}

function instructionFile(path) {
  return /(?:^|\/)(?:AGENTS|SKILL)\.md$/.test(path) || /^\.agent\/rules\/[^/]+\.md$/.test(path)
    || /(?:^|\/)skills\/[^/]+\/references\/.+\.md$/.test(path);
}

function packet(id, path, files) {
  const input = new Map(files.has(path) ? [[path, files.get(path)]] : []);

  return contextFor({ id }, input, '').text;
}

function isSigningOnly(repository, baseline, candidate, changes) {
  if (changes.length !== 1 || changes[0].path !== 'AGENTS.md') return false;

  // Quantified Self PR #1175, head 4f4c9f7e1aa0d6b7236201721ac19eb69f483cf1. Match the complete root blobs and file modes.
  const entry = ref => git(repository, 'ls-tree', '-z', ref, '--', 'AGENTS.md');

  return entry(baseline) === '100644 blob 6485b3fadcf52a6c69cfadf19388e06e233f47ab\tAGENTS.md\0'
    && entry(candidate) === '100644 blob 877c533f187b1f5cc78e715a88d9aebc6139b882\tAGENTS.md\0';
}

export function planGate(repository, baseRef, candidateRef) {
  const candidateRevision = revision(repository, candidateRef);
  const targetRevision = revision(repository, baseRef);
  const baselineRevision = git(repository, 'merge-base', targetRevision, candidateRevision).trim();
  const before = snapshot(baselineRevision, repository);
  const after = snapshot(candidateRevision, repository);
  const baseline = identity(before);
  const candidate = identity(after);
  const changedPaths = git(repository, 'diff', '--name-only', '-z', '--no-renames', baselineRevision, candidateRevision, '--').split('\0').filter(Boolean).sort();
  const changes = [];
  const uncovered = [];
  const affected = new Set();

  for (const path of changedPaths) {
    const canonical = canonicalPath(path);
    const entries = coverage.get(canonical) ?? [];
    const strict = instructionFile(path);

    if (!strict && !entries.length) continue;

    // Operational documentation outside the excerpts consumed by the evaluator has its usual documentation checks.
    const packetChanged = ({ id }) => packet(id, canonical, before.files) !== packet(id, canonical, after.files);
    const relevant = strict ? entries : entries.filter(packetChanged);

    if (!strict && !relevant.length) continue;
    changes.push({ path, baseBlob: blob(repository, baselineRevision, path), candidateBlob: blob(repository, candidateRevision, path) });

    if (!relevant.length) {
      uncovered.push(path + ' (no case consumes this guidance)');
      continue;
    }

    for (const entry of relevant) {
      // A forwarding adapter is checked against its canonical skill by the existing discovery tests.
      // Its source revision is also bound to the evidence below.
      if (strict && path === canonical && !packetChanged(entry)) {
        uncovered.push(path + ' (' + entry.id + ' does not receive the changed text)');
      } else {
        affected.add(entry.id);
      }
    }
  }

  const decision = isSigningOnly(repository, baselineRevision, candidateRevision, changes) ? ['agent-commit-signing'] : [...affected].sort();
  const execution = decision.filter(id => executionIds.includes(id));
  const required = { decision, execution };

  const inputs = { schema: 2, engineRevision, fixtureDigest: configDigest(), baselineGuidanceDigest: baseline.guidanceDigest,
    candidateGuidanceDigest: candidate.guidanceDigest, changes, required, clients: requiredClients };

  const key = digest(inputs);

  return { ...inputs, key, baselineRevision, candidateRevision, uncovered: [...new Set(uncovered)], receipt: join(receiptDirectory, key + '.json') };
}

function requireCoverage(plan) {
  if (plan.uncovered.length) throw new Error('Add evaluation coverage for the changed guidance before merging:\n- ' + plan.uncovered.join('\n- '));
}

function exactKeys(value, expected, message) {
  assert.deepEqual(Object.keys(value).sort(), [...expected].sort(), message);
}

function expectedChecks(suite, id) {
  return suite === 'decision' ? decisionCheckSchema(id) : executionCheckSchema[id];
}

function rowKey(row) { return [row.client, row.case, row.repetition].join('/'); }

function validateRows(rows, run, side) {
  assert.ok(Array.isArray(rows), side + ' trial rows missing.');

  const keys = new Set(requiredClients.flatMap(client => run.cases.flatMap(id =>
    Array.from({ length: run.repeat }, (_, index) => [client, id, index + 1].join('/')))));

  const passes = new Map();
  let total = 0;
  let criticalFailures = 0;

  for (const row of rows) {
    exactKeys(row, ['client', 'case', 'repetition', 'checks'], 'Unexpected evidence row fields.');
    const key = rowKey(row);
    assert.ok(keys.delete(key), 'Unexpected or duplicate ' + side + ' trial: ' + key);
    assert.ok(Number.isInteger(row.repetition), 'Invalid trial repetition.');
    const schema = expectedChecks(run.suite, row.case);
    assert.ok(Array.isArray(row.checks) && row.checks.length === Object.keys(schema).length, 'Missing checks for ' + key);
    const expected = new Set(Object.keys(schema));

    for (const check of row.checks) {
      exactKeys(check, ['id', 'critical', 'pass'], 'Unexpected check evidence fields.');
      assert.ok(expected.delete(check.id), 'Unexpected or duplicate check: ' + key + '/' + check.id);
      assert.equal(check.critical, schema[check.id], 'Incorrect critical check flag: ' + key + '/' + check.id);
      assert.ok(check.pass === true || check.pass === false, 'Check requires a boolean result.');
      const criterion = [row.client, row.case, check.id].join('/');
      passes.set(criterion, (passes.get(criterion) ?? 0) + Number(check.pass));
      total++;

      if (check.critical && !check.pass) criticalFailures++;
    }
  }

  assert.equal(keys.size, 0, 'Missing or incomplete ' + side + ' trials.');

  return { passes, total, criticalFailures };
}

function validateRun(run, plan) {
  exactKeys(run, ['suite', 'reportSha256', 'baselineRevision', 'candidateRevision', 'runtimeDigest', 'fixtureTools', 'models', 'versions', 'repeat', 'cases', 'before', 'after'], 'Invalid run receipt fields.');
  assert.ok(Object.hasOwn(plan.required, run.suite) && plan.required[run.suite].length, 'Unexpected evaluation suite.');
  assert.match(run.reportSha256, hex);
  assert.match(run.runtimeDigest, hex);
  assert.match(run.baselineRevision, commitSha);
  assert.match(run.candidateRevision, commitSha);
  assert.equal(run.fixtureTools, run.suite === 'execution' ? fixtureToolBoundary : null, 'Evidence has an incompatible fixture tool boundary.');
  assert.ok(Number.isInteger(run.repeat) && run.repeat >= 1 && run.repeat <= 5, 'Invalid repetition count.');
  exactKeys(run.models, requiredClients, 'All three agent models are required.');
  exactKeys(run.versions, requiredClients, 'All three agent versions are required.');

  for (const client of requiredClients) {
    assert.match(run.models[client], versionText);
    assert.match(run.versions[client], versionText);

    if (run.suite === 'execution') assert.equal(run.versions[client], fixtureVersions[client], 'Unverified fixture tool policy for ' + client);
  }

  assert.ok(Array.isArray(run.cases) && new Set(run.cases).size === run.cases.length, 'Duplicate or missing case identities.');
  const available = run.suite === 'decision' ? Object.keys(rubrics) : executionIds;
  assert.ok(run.cases.every(id => available.includes(id)) && plan.required[run.suite].every(id => run.cases.includes(id)), 'Missing required ' + run.suite + ' cases.');
  const before = validateRows(run.before, run, 'baseline');
  const after = validateRows(run.after, run, 'candidate');
  const regressions = [...before.passes].flatMap(([key, count]) => after.passes.get(key) < count ? [key] : []);
  assert.equal(after.criticalFailures, 0, run.suite + ': candidate has critical evaluation failures.');
  assert.deepEqual(regressions, [], run.suite + ': evaluation regressed.');

  return { suite: run.suite, before: [...before.passes.values()].reduce((sum, count) => sum + count, 0),
    after: [...after.passes.values()].reduce((sum, count) => sum + count, 0), total: after.total };
}

export function validateReceipt(receipt, plan) {
  requireCoverage(plan);
  exactKeys(receipt, ['schema', 'key', 'engineRevision', 'fixtureDigest', 'baselineGuidanceDigest', 'candidateGuidanceDigest', 'runs'], 'Unexpected receipt fields.');

  for (const field of ['schema', 'key', 'engineRevision', 'fixtureDigest', 'baselineGuidanceDigest', 'candidateGuidanceDigest']) {
    assert.equal(receipt[field], plan[field], 'Evaluation evidence is stale or mismatched: ' + field);
  }

  assert.ok(Array.isArray(receipt.runs), 'Missing evaluation runs.');
  const required = Object.keys(plan.required).filter(suite => plan.required[suite].length);
  assert.deepEqual(receipt.runs.map(run => run.suite).sort(), required.sort(), 'Missing or duplicate required evaluation suites.');

  return receipt.runs.map(run => validateRun(run, plan));
}

function verifySource(repository, id, expectedDigest, expectedPaths, side) {
  assert.match(id.revision, commitSha, 'Report revision must be an exact commit SHA.');
  const source = identity(snapshot(id.revision, repository));
  assert.equal(source.guidanceDigest, id.guidanceDigest, 'Report guidance fingerprint does not match its commit.');
  assert.equal(source.guidanceDigest, expectedDigest, 'Report guidance differs from the planned ' + side + '.');

  for (const change of expectedPaths) {
    assert.equal(blob(repository, id.revision, change.path), side === 'baseline' ? change.baseBlob : change.candidateBlob,
      'Report did not evaluate the exact changed guidance: ' + change.path);
  }
}

function projectRows(rows, report) {
  assert.ok(Array.isArray(rows), 'Missing source trial rows.');

  return rows.map(row => {
    assert.ok(!Object.hasOwn(row, 'error'), 'Incomplete live trial: ' + row.client + '/' + row.case);
    assert.equal(row.model, report.models[row.client], 'Trial model does not match its report.');
    assert.equal(row.split, rubrics[row.case]?.split, 'Trial split does not match the catalog.');

    return { client: row.client, case: row.case, repetition: row.repetition,
      checks: row.checks.map(({ id, critical, pass }) => ({ id, critical, pass })) };
  });
}

export function receiptFromReports(repository, plan, sources) {
  requireCoverage(plan);
  assert.ok(plan.changes.length, 'No guidance changes require live evidence.');

  const runs = sources.map(source => {
    const report = JSON.parse(source);
    assert.equal(report.mode, 'compare', 'Use a before-and-after comparison report.');
    assert.equal(report.engineRevision, plan.engineRevision, 'Report used a different shared engine.');
    assert.equal(report.fixtureDigest, plan.fixtureDigest, 'Report used a different evaluator or rubric.');
    assert.equal(report.runtime?.client?.kind, 'docker-networkless-connect-v1', 'A live isolated evaluation report is required.');

    if (report.suite === 'execution') {
      assert.equal(report.runtime.client.fixtureTools, fixtureToolBoundary, 'A credential-free fixture execution report is required.');
      assert.ok(report.runtime.grader?.node, 'The independent execution grader is required.');
    }

    assert.deepEqual([...report.clients].sort(), [...requiredClients].sort(), 'Evaluate all three agents.');

    for (const client of requiredClients) assert.match(report.runtime.client.clients[client].image, /^sha256:[0-9a-f]{64}$/);
    assert.ok(Array.isArray(report.phases) && report.phases.length === 1 && report.phases[0].name === 'Before and after', 'Incomplete comparison report.');
    const phase = report.phases[0];
    verifySource(repository, phase.baseline, plan.baselineGuidanceDigest, plan.changes, 'baseline');
    verifySource(repository, phase.candidate, plan.candidateGuidanceDigest, plan.changes, 'candidate');
    assert.ok(report.cases.every(item => rubrics[item.id]?.split === item.split), 'Report case split is incompatible.');

    const run = { suite: report.suite, reportSha256: hash(source), baselineRevision: phase.baseline.revision,
      candidateRevision: phase.candidate.revision, runtimeDigest: digest(report.runtime), fixtureTools: report.runtime.client.fixtureTools ?? null,
      models: report.models, versions: report.versions, repeat: report.repeat,
      cases: report.cases.map(item => item.id), before: projectRows(phase.before, report), after: projectRows(phase.after, report) };

    validateRun(run, plan);
    assert.ok(phase.comparison.complete === true && phase.comparison.preserved === true, 'Source comparison failed its own gate.');

    return run;
  });

  const { schema, key, engineRevision, fixtureDigest, baselineGuidanceDigest, candidateGuidanceDigest } = plan;
  const receipt = { schema, key, engineRevision, fixtureDigest, baselineGuidanceDigest, candidateGuidanceDigest, runs };
  validateReceipt(receipt, plan);

  return receipt;
}

function showPlan(plan) {
  if (!plan.changes.length) {
    console.log('Skill evaluation skipped: no changed evaluated guidance or instruction files.');

    return;
  }

  console.log('Workflow evaluation guidance changes:\n- ' + plan.changes.map(change => change.path).join('\n- '));

  for (const [suite, ids] of Object.entries(plan.required)) if (ids.length) console.log(suite + ': ' + ids.join(', '));
  console.log('Baseline ' + plan.baselineRevision + '\nCandidate ' + plan.candidateRevision + '\nEvidence ' + plan.receipt);
}

export function checkGate(repository, plan) {
  showPlan(plan);
  requireCoverage(plan);

  if (!plan.changes.length) return [];
  let receipt;

  try { receipt = JSON.parse(git(repository, 'show', plan.candidateRevision + ':' + plan.receipt)); }
  catch { throw new Error('Missing valid committed local evaluation evidence: ' + plan.receipt + '. Run the skill evaluation gate locally and commit its receipt.'); }

  const results = validateReceipt(receipt, plan);

  for (const run of receipt.runs) {
    verifySource(repository, { revision: run.baselineRevision, guidanceDigest: receipt.baselineGuidanceDigest },
      plan.baselineGuidanceDigest, plan.changes, 'baseline');
    verifySource(repository, { revision: run.candidateRevision, guidanceDigest: receipt.candidateGuidanceDigest },
      plan.candidateGuidanceDigest, plan.changes, 'candidate');
  }

  for (const result of results) console.log(result.suite + ': ' + result.before + '/' + result.total + ' → ' + result.after + '/' + result.total);
  console.log('Skill evaluation evidence passed. Review the referenced private local reports before merging.');

  return results;
}

function outsideCheckout(repository, path) {
  const location = relative(realpathSync(repository), path);

  return isAbsolute(location) || location === '..' || location.startsWith('..' + sep);
}

function record(repository, plan, paths) {
  const sources = paths.map(path => {
    const source = realpathSync(path);
    assert.ok(outsideCheckout(repository, source), 'Keep full evaluation reports outside the checkout.');

    return readFileSync(source);
  });

  const receipt = receiptFromReports(repository, plan, sources);
  const file = join(repository, plan.receipt);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, JSON.stringify(receipt, null, 2) + '\n');
  console.log('Commit the generated compact evidence receipt: ' + plan.receipt);

  return receipt;
}

function runLocal(plan, options) {
  showPlan(plan);
  requireCoverage(plan);

  if (!plan.changes.length) return;
  assert.ok(options.engine && options['runtime-config'] && options.out, 'Provide --engine, --runtime-config and a private --out directory.');
  const output = resolve(options.out);
  const parent = realpathSync(dirname(output));
  assert.ok(outsideCheckout(root, join(parent, output.split(sep).at(-1))), 'Use a report directory outside the checkout.');

  if (!existsSync(output)) mkdirSync(output, { mode: 0o700 });
  assert.ok(outsideCheckout(root, realpathSync(output)), 'Report directory resolves inside the checkout.');
  const models = { ...defaultModels };

  for (const entry of options.model ?? []) {
    const [client, model, ...extra] = entry.split('=');
    assert.ok(requiredClients.includes(client) && model && !extra.length, 'Use --model CLIENT=MODEL.');
    models[client] = model;
  }

  const reports = [];
  let failed = false;

  for (const [suite, ids] of Object.entries(plan.required)) {
    if (!ids.length) continue;
    const directory = join(output, suite);

    const args = ['compare', '--live', '--suite', suite, '--base', plan.baselineRevision, '--candidate', plan.candidateRevision,
      '--engine', resolve(options.engine), '--runtime-config', resolve(options['runtime-config']), '--out', directory,
      '--max-calls', options['max-calls'] ?? '100', '--parallel', options.parallel ?? '1', '--repeat', options.repeat ?? '1',
      ...ids.flatMap(id => ['--case', id]), ...requiredClients.flatMap(client => ['--client', client, '--model', client + '=' + models[client]]),
      ...(options['defer-client'] ?? []).flatMap(client => ['--defer-client', client])];

    if (options.resume && existsSync(join(directory, 'checkpoint.json'))) args.push('--resume');
    const result = spawnSync(process.execPath, [fileURLToPath(new URL('./cli.mjs', import.meta.url)), ...args], { stdio: 'inherit' });

    if (result.error || result.status !== 0) failed = true;
    reports.push(join(directory, 'report.json'));
  }

  if (failed) throw new Error('No evidence receipt generated. Inspect the private reports and resume incomplete runs when available.');
  record(root, plan, reports);
}

export function ciTargets(eventName, event, ref, lookupBases) {
  if (eventName === 'pull_request') return [{ base: event.pull_request.base.sha, candidate: event.pull_request.head.sha }];

  if (eventName !== 'push' || ['refs/heads/main', 'refs/heads/develop'].includes(ref) || event.deleted) return [];
  assert.match(event.after, commitSha);
  const bases = lookupBases(event.after);

  return (bases.length ? [...new Set(bases)] : ['origin/develop']).map(base => ({ base, candidate: event.after }));
}

function runCi() {
  const event = JSON.parse(readFileSync(process.env.GITHUB_EVENT_PATH, 'utf8'));

  const targets = ciTargets(process.env.GITHUB_EVENT_NAME, event, process.env.GITHUB_REF, candidate => {
    const result = execFileSync('gh', ['api', '--method', 'GET', 'repos/' + process.env.GITHUB_REPOSITORY + '/pulls',
      '-f', 'state=open', '-f', 'head=' + process.env.GITHUB_REPOSITORY_OWNER + ':' + process.env.GITHUB_REF_NAME,
      '-f', 'per_page=100', '--jq', '.[] | [.head.sha,.base.sha] | @tsv'], { encoding: 'utf8', timeout: 30_000 });

    return result.split('\n').map(line => line.split('\t')).filter(([head]) => head === candidate).map(([, base]) => base);
  });

  if (!targets.length) console.log('Skill evaluation is enforced on feature branch and pull request checks.');

  for (const { base, candidate } of targets) checkGate(root, planGate(root, base, candidate));
}

function main(argv) {
  const { positionals, values } = parseArgs({ args: argv, allowPositionals: true, options: {
    base: { type: 'string' }, candidate: { type: 'string' }, report: { type: 'string', multiple: true },
    engine: { type: 'string' }, 'runtime-config': { type: 'string' }, out: { type: 'string' }, model: { type: 'string', multiple: true },
    resume: { type: 'boolean' }, 'max-calls': { type: 'string' }, parallel: { type: 'string' }, repeat: { type: 'string' },
    'defer-client': { type: 'string', multiple: true },
  } });

  const [mode] = positionals;

  if (positionals.length !== 1 || !['plan', 'run', 'record', 'check', 'ci'].includes(mode)) throw new Error('Use gate.mjs plan|run|record|check|ci [--base REF --candidate REF].');

  if (mode === 'ci') return runCi();
  const plan = planGate(root, values.base ?? 'origin/develop', values.candidate ?? 'HEAD');

  if (mode === 'plan') { showPlan(plan); requireCoverage(plan); }
  else if (mode === 'record') record(root, plan, values.report ?? []);
  else if (mode === 'check') checkGate(root, plan);
  else runLocal(plan, values);
}

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try { main(process.argv.slice(2)); }
  catch (error) { console.error(error.message); process.exitCode = 1; }
}
