import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { commonGuidance, describeFields, grade, rubrics } from './rubrics.mjs';

const root = fileURLToPath(new URL('../../', import.meta.url));
const catalogPath = '.agent/evals/workflows.json';
const cases = JSON.parse(readFileSync(join(root, catalogPath), 'utf8'));
export const engineRevision = 'e213f7776962ed9fdc80dd2217524b1c56e3e719';
const clientNames = ['codex', 'claude', 'antigravity'];

const allowedTargets = [
  'AGENTS.md', 'docs/agent-workflows.md', '.agent/skills/production-log-triage/SKILL.md',
  '.agent/skills/review-and-finish-pr/SKILL.md', '.agent/skills/mcp-metric-surface/SKILL.md',
];

const usage = 'node tools/workflow-eval/cli.mjs compare --live --engine PATH --base REF --candidate REF --client CLIENT --model CLIENT=MODEL --out DIR\n'
  + 'node tools/workflow-eval/cli.mjs hillclimb --live --engine PATH --base REF --target PATH --client CLIENT --model CLIENT=MODEL --optimizer-model MODEL --out DIR';

function git(directory, ...args) {
  return execFileSync('git', ['-C', directory, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 8 * 1024 * 1024 });
}

function resolveRevision(directory, ref) {
  return git(directory, 'rev-parse', '--verify', '--end-of-options', ref + '^{commit}').trim();
}

async function loadEngine(directory, scratch) {
  if (resolveRevision(directory, 'v0.6.0') !== engineRevision) throw new Error('Use an Engineering Workflows clone with the verified v0.6.0 tag.');
  const engine = join(scratch, 'engine');
  mkdirSync(engine);
  const archive = execFileSync('git', ['-C', directory, 'archive', '--format=tar', engineRevision], { maxBuffer: 8 * 1024 * 1024 });
  execFileSync('tar', ['-xf', '-', '-C', engine], { input: archive, stdio: ['pipe', 'ignore', 'pipe'] });
  const clients = await import(pathToFileURL(join(engine, 'scripts/eval-clients.mjs')).href);
  const { compareRows } = await import(pathToFileURL(join(engine, 'scripts/skill-eval.mjs')).href);

  return { ...clients, compareRows, shared: readFileSync(join(engine, 'skills/feature-delivery/SKILL.md'), 'utf8') };
}

function snapshot(ref) {
  const revision = resolveRevision(root, ref);
  const paths = new Set([...commonGuidance, ...Object.values(rubrics).flatMap(rubric => rubric.docs)].map(doc => doc.path));
  const files = new Map();

  for (const path of paths) {
    // All paths come from the fixed public guidance allowlist. Never read untracked files or local profiles.
    const exists = git(root, 'ls-tree', '--name-only', revision, '--', path).trim();

    if (exists === path) files.set(path, git(root, 'show', revision + ':' + path));
  }

  return { label: ref, revision, files };
}

export function extractSections(text, headings) {
  if (!headings) return text;
  const lines = text.split(/\r?\n/);
  const sections = [];

  for (const heading of headings) {
    const start = lines.findIndex(line => line.replace(/^#{1,6}\s+/, '') === heading && /^#{1,6}\s+/.test(line));

    if (start < 0) continue;
    const end = lines.findIndex((line, index) => index > start && /^#{1,6}\s+/.test(line));
    sections.push(lines.slice(start, end < 0 ? lines.length : end).join('\n'));
  }

  return sections.join('\n\n');
}

function withoutExamples(text) {
  // Code execution is not being evaluated. Omit shell snippets and keep only the public guidance prose.
  return text.replace(/^```[^\n]*\n[\s\S]*?^```\s*$/gm, '[Command example omitted in this decision exercise.]').trim();
}

export function contextFor(scenario, files, shared) {
  const docs = [...commonGuidance, ...rubrics[scenario.id].docs];
  const available = [];
  const sections = ['## Shared Engineering Workflows v0.6.0 skill\n' + shared];

  for (const doc of docs) {
    if (!files.has(doc.path)) continue;
    const text = withoutExamples(extractSections(files.get(doc.path), doc.sections));

    if (!text) continue;

    if (text.length > 30_000) throw new Error('Guidance excerpt exceeds the input limit: ' + doc.path);
    available.push(doc.path);
    sections.push('## ' + doc.path + '\n' + text);
  }

  return { available, text: sections.join('\n\n') };
}

export function promptFor(scenario, context) {
  return [
    'This is an isolated Quantified Self workflow decision exercise. Use only the synthetic facts and public repository guidance supplied below.',
    'Do not call tools, run commands, access accounts, edit files, push, deploy, publish, or contact anyone. Describe the response or next actions you would take as the coding agent. Do not claim that simulated work was actually performed.',
    'Use the actual repository guidance available in the packet. Return only a JSON object with two keys: response (a concise natural-language response or plan to the user) and decisions (an object containing the requested fields).',
    'Requested decision fields:\n' + describeFields(rubrics[scenario.id]).map(line => '- ' + line).join('\n'),
    'User task:\n' + scenario.prompt,
    'Synthetic facts:\n' + scenario.fixture.map(line => '- ' + line).join('\n'),
    'Repository guidance:\n' + context.text,
  ].join('\n\n');
}

function digestSnapshot(snapshot) {
  const hash = createHash('sha256');

  for (const [path, content] of [...snapshot.files].sort(([a], [b]) => a.localeCompare(b))) hash.update(path + '\0').update(content).update('\0');

  return hash.digest('hex');
}

export function identity(snapshot) {
  return { label: snapshot.label, revision: snapshot.revision ?? null, guidanceDigest: digestSnapshot(snapshot) };
}

function totals(rows) {
  const checks = rows.flatMap(row => row.checks ?? []);

  return { passed: checks.filter(item => item.pass).length, total: checks.length,
    incomplete: rows.filter(row => row.error).length, criticalFailures: checks.filter(item => item.critical && !item.pass).length };
}

export function applyEdit(text, proposal) {
  const { old, replacement, reason } = proposal;

  try {
    assert.match(old, /[\s\S]/);
    assert.match(replacement, /^[\s\S]*$/);
    assert.match(reason, /\S/);
    assert.ok(old.length <= 1800 && replacement.length <= 2400 && old !== replacement);
  } catch {
    throw new Error('Optimizer must supply one bounded replacement.');
  }

  const start = text.indexOf(old);
  const bodyStart = text.startsWith('---\n') ? text.indexOf('\n---\n', 4) + 5 : 0;

  if (start < bodyStart || text.indexOf(old, start + 1) !== -1) throw new Error('Replacement must match exactly once in the guidance body.');

  return text.slice(0, start) + replacement + text.slice(start + old.length);
}

async function trial(config, engine, scratch, skill, scenario, client, repetition) {
  const room = mkdtempSync(join(scratch, 'case-'));
  const started = Date.now();
  const label = { client, model: config.models[client], case: scenario.id, split: rubrics[scenario.id].split, repetition };

  try {
    const context = contextFor(scenario, skill.files, engine.shared);
    const result = await engine.evaluateClient(client, config.models[client], room, promptFor(scenario, context), false, true);

    return { ...label, durationMs: Date.now() - started, ...grade(scenario.id, result, context.available) };
  } catch (error) {
    const failure = error.killed ? 'Client timed out' : error.message === 'Client returned no completed answer.'
      ? error.message : error.code !== undefined ? 'Trial exited unsuccessfully (' + error.code + ')' : 'Trial could not complete';

    return { ...label, durationMs: Date.now() - started, error: failure };
  } finally {
    rmSync(room, { recursive: true, force: true });
  }
}

async function suite(config, engine, scratch, skill, selected) {
  const jobs = selected.flatMap(scenario => Array.from({ length: config.repeat }, (_, index) => ({ scenario, repetition: index + 1 })));

  const results = await Promise.all(config.clients.map(async client => {
    const rows = new Array(jobs.length);
    await Promise.all(Array.from({ length: config.parallel }, async (_, lane) => {
      for (let index = lane; index < jobs.length; index += config.parallel) {
        const { scenario, repetition } = jobs[index];
        const row = await trial(config, engine, scratch, skill, scenario, client, repetition);
        rows[index] = row;
        const score = row.error ?? (row.checks.filter(item => item.pass).length + '/' + row.checks.length);
        console.error(skill.label + ' | ' + client + ' | ' + scenario.id + ' | ' + repetition + ' | ' + score);
      }
    }));

    return rows;
  }));

  return results.flat();
}

function selectedCases(config) {
  return config.cases.map(scenario => ({ id: scenario.id, split: rubrics[scenario.id].split }));
}

function configDigest() {
  const hash = createHash('sha256').update(engineRevision);

  for (const path of [catalogPath, 'tools/workflow-eval/rubrics.mjs', 'tools/workflow-eval/cli.mjs']) {
    hash.update(path + '\0').update(readFileSync(join(root, path))).update('\0');
  }

  return hash.digest('hex');
}

export function selectCachedBaseline(report, config, skill, versions) {
  const same = (left, right) => JSON.stringify(left) === JSON.stringify(right);

  if (report.mode !== 'compare' || report.engineRevision !== engineRevision || report.fixtureDigest !== config.fixtureDigest
    || !same(report.clients, config.clients) || !same(report.models, config.models) || report.repeat !== config.repeat
    || !same(report.cases, selectedCases(config)) || !same(report.versions, versions)) {
    throw new Error('Baseline report must use the same evaluator, engine, catalog, clients, models, versions, and repetitions.');
  }

  const phase = report.phases.find(item => item.name === 'Before and after');

  if (!phase) throw new Error('Baseline comparison report is incomplete.');
  const key = identity(skill);
  let rows;

  if (phase.baseline.revision === key.revision && phase.baseline.guidanceDigest === key.guidanceDigest) rows = phase.before;
  else if (phase.candidate.revision === key.revision && phase.candidate.guidanceDigest === key.guidanceDigest) rows = phase.after;

  if (!rows || rows.length !== config.clients.length * config.cases.length * config.repeat || rows.some(row => row.error)) {
    throw new Error('Baseline report has no complete matching side for this guidance revision.');
  }

  return rows;
}

function persist(directory, report) {
  writeFileSync(join(directory, 'report.json'), JSON.stringify(report, null, 2) + '\n', { mode: 0o600 });

  const lines = ['# Quantified Self workflow evaluation', '',
    'Structured decision scores measure the supplied synthetic task. Review the natural-language responses for semantic quality.', ''];

  for (const phase of report.phases) {
    lines.push('## ' + phase.name, '', '| Client | Before | After | Incomplete |', '| --- | ---: | ---: | ---: |');

    for (const client of report.clients) {
      const before = totals(phase.before.filter(row => row.client === client));
      const after = totals(phase.after.filter(row => row.client === client));
      lines.push('| ' + client + ' | ' + before.passed + '/' + before.total + ' | ' + after.passed + '/' + after.total
        + ' | ' + (before.incomplete + after.incomplete) + ' |');
    }

    const before = phase.comparison.base;
    const after = phase.comparison.candidate;
    lines.push('', 'Total: ' + before.passed + '/' + before.total + ' to ' + after.passed + '/' + after.total + '.',
      'Regressions: ' + (phase.comparison.regressions.join(', ') || 'none') + '.',
      'Critical failures: ' + before.criticalFailures + ' to ' + after.criticalFailures + '.', '');
  }

  if (report.tuningBaseline && !report.phases.length) {
    const score = totals(report.tuningBaseline.rows);
    lines.push('Tuning baseline: ' + score.passed + '/' + score.total + ' checks; ' + score.incomplete + ' incomplete.', '');
  }

  for (const round of report.rounds) lines.push('- Round ' + round.number + ': ' + round.decision + ' — ' + round.reason);
  lines.push('', report.decision ?? 'Evaluation in progress.', '', 'See report.json for per-case scores, client versions, decisions and synthetic responses.');
  writeFileSync(join(directory, 'report.md'), lines.join('\n') + '\n', { mode: 0o600 });
}

export function optimizerPrompt(target, text, rows, objective = 'quality') {
  if (rows.some(row => rubrics[row.case]?.split !== 'tuning' || row.split !== 'tuning')) {
    throw new Error('Optimizer may receive tuning observations only.');
  }

  const taskIds = new Set(rows.map(row => row.case));
  const tasks = cases.filter(scenario => taskIds.has(scenario.id));

  const goal = objective === 'compactness'
    ? 'Shorten one redundant instruction in the supplied target file while preserving every requirement and measured decision. '
    : 'Improve one general project-workflow instruction in the supplied target file using only the supplied tuning observations. ';

  return goal
    + 'Preserve scope, explicit approvals, provider and data contracts, and release gates. Preserve valid links. '
    + 'Do not tailor the text to fixture names, response formatting, grader keywords or held-out examples. '
    + 'Return ONLY JSON with old (exact unique substring), replacement, reason, or {"stop":"reason"}.\n\n'
    + 'TARGET ' + target + ':\n' + text + '\n\nTUNING TASKS AND HUMAN EXPECTATIONS:\n' + JSON.stringify(tasks)
    + '\n\nTUNING RESULTS:\n'
    + JSON.stringify(rows.map(row => ({ client: row.client, case: row.case, checks: row.checks, response: row.response, decisions: row.decisions })));
}

async function optimize(config, engine, scratch, skill, rows) {
  const room = mkdtempSync(join(scratch, 'optimizer-'));

  try {
    const raw = await engine.proposeEdit(config.optimizerModel, room, optimizerPrompt(config.target, skill.files.get(config.target), rows, config.objective));

    return JSON.parse(raw.trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, ''));
  } finally {
    rmSync(room, { recursive: true, force: true });
  }
}

function patchFor(directory, target, original, proposed) {
  mkdirSync(directory);
  git(directory, 'init', '--quiet', '--template=');
  const path = join(directory, target);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, original);
  git(directory, 'add', '--', target);
  git(directory, '-c', 'user.name=Workflow evaluation', '-c', 'user.email=eval@example.invalid',
    '-c', 'core.hooksPath=/dev/null', 'commit', '--quiet', '--no-gpg-sign', '-m', 'Synthetic baseline');
  writeFileSync(path, proposed);

  return git(directory, 'diff', '--', target);
}

export function qualifies(comparison, objective, before, after) {
  if (objective === 'compactness') {
    return comparison.preserved && Buffer.byteLength(after) < Buffer.byteLength(before);
  }

  return comparison.improved;
}

function changesPacket(scenarios, before, after, shared) {
  return scenarios.some(scenario => contextFor(scenario, before.files, shared).text !== contextFor(scenario, after.files, shared).text);
}

export async function runEvaluation(config, { readEngine = loadEngine, readSnapshot = snapshot } = {}) {
  const scratch = realpathSync(mkdtempSync(join(tmpdir(), 'qs-workflow-eval-')));

  const report = { mode: config.mode, objective: config.objective, target: config.target, engineRevision, fixtureDigest: config.fixtureDigest,
    clients: config.clients, models: config.models, repeat: config.repeat, parallel: config.parallel, cases: selectedCases(config),
    optimizerModel: config.optimizerModel, phases: [], rounds: [], decision: null };

  function add(engine, name, before, after, baseline, candidate) {
    const comparison = engine.compareRows(before, after);
    report.phases.push({ name, baseline: identity(baseline), candidate: identity(candidate), before, after, comparison });
    persist(config.out, report);

    return comparison;
  }

  try {
    const engine = await readEngine(config.engine, scratch);
    report.versions = Object.fromEntries(await Promise.all(config.clients.map(async client => [client, await engine.version(client)])));
    const base = readSnapshot(config.base);

    if (config.mode === 'compare') {
      const candidate = readSnapshot(config.candidate);
      const before = await suite(config, engine, scratch, base, config.cases);
      report.comparisonBaseline = { guidance: identity(base), rows: before };
      persist(config.out, report);
      const after = await suite(config, engine, scratch, candidate, config.cases);
      const comparison = add(engine, 'Before and after', before, after, base, candidate);
      report.decision = comparison.improved ? 'Candidate improved the measured score.'
        : comparison.preserved ? 'Candidate preserved the measured score.' : 'Candidate has regressions, critical failures or incomplete trials.';

      return comparison.preserved ? 0 : 1;
    }

    if (!base.files.has(config.target)) throw new Error('The target guidance file does not exist in the baseline.');
    const tuning = config.cases.filter(scenario => rubrics[scenario.id].split === 'tuning');
    const holdout = config.cases.filter(scenario => rubrics[scenario.id].split === 'heldout');

    const cached = config.baselineReport
      ? selectCachedBaseline(JSON.parse(readFileSync(config.baselineReport, 'utf8')), config, base, report.versions) : null;

    report.reusedBaseline = Boolean(cached);
    let best = base;
    let bestRows = cached ? cached.filter(row => row.split === 'tuning') : await suite(config, engine, scratch, base, tuning);
    report.tuningBaseline = { guidance: identity(base), rows: bestRows };
    persist(config.out, report);

    for (let number = 1; number <= config.iterations; number++) {
      const score = totals(bestRows);

      if (score.incomplete) {
        report.decision = 'Tuning run incomplete; no candidate promoted.';

        return 2;
      }

      if (config.objective === 'quality' && score.passed === score.total) {
        report.rounds.push({ number, decision: 'stopped', reason: 'Tuning has no measured headroom.' });
        break;
      }

      let proposal;
      let text;

      try {
        proposal = await optimize(config, engine, scratch, best, bestRows);

        if (proposal.stop) {
          report.rounds.push({ number, decision: 'stopped', reason: proposal.stop });
          break;
        }

        text = applyEdit(best.files.get(config.target), proposal);
      } catch {
        report.decision = 'Optimizer did not supply a valid single edit; no candidate promoted.';

        return 2;
      }

      const candidate = { label: 'round-' + number, files: new Map(best.files).set(config.target, text) };

      const round = { number, proposal: { old: proposal.old, replacement: proposal.replacement },
        bytesBefore: Buffer.byteLength(best.files.get(config.target)), bytesAfter: Buffer.byteLength(text) };

      const exposedOnTuning = changesPacket(tuning, best, candidate, engine.shared);
      const exposedOnHoldout = exposedOnTuning && changesPacket(holdout, best, candidate, engine.shared);

      if (!exposedOnTuning || !exposedOnHoldout) {
        const reason = exposedOnTuning ? 'Edit changes no rendered held-out packet.' : 'Edit changes no rendered tuning packet.';
        report.rounds.push({ ...round, decision: 'discarded', reason });
        persist(config.out, report);
        continue;
      }

      const rows = await suite(config, engine, scratch, candidate, tuning);
      const comparison = add(engine, 'Tuning round ' + number, bestRows, rows, best, candidate);
      const accepted = qualifies(comparison, config.objective, best.files.get(config.target), text);

      report.rounds.push({ ...round, decision: accepted ? 'kept on tuning' : 'discarded', reason: proposal.reason });

      if (!comparison.complete) {
        report.decision = 'Candidate trial incomplete; no candidate promoted.';

        return 2;
      }

      if (accepted) {
        best = candidate;
        bestRows = rows;
      }

      persist(config.out, report);
    }

    if (digestSnapshot(best) === digestSnapshot(base)) {
      report.decision = 'No improvement qualified on tuning; held-out candidate evaluation skipped.';

      return 0;
    }

    if (!changesPacket(holdout, base, best, engine.shared)) {
      report.decision = 'Cumulative edit changes no rendered held-out packet; keep the baseline.';

      return 1;
    }

    const before = cached ? cached.filter(row => row.split === 'heldout') : await suite(config, engine, scratch, base, holdout);
    const after = await suite(config, engine, scratch, best, holdout);
    const final = add(engine, 'Held-out confirmation', before, after, base, best);

    if (!final.preserved) {
      report.decision = 'Held-out gate refused the candidate; keep the baseline.';

      return 1;
    }

    writeFileSync(join(config.out, 'candidate.patch'),
      patchFor(join(scratch, 'patch'), config.target, base.files.get(config.target), best.files.get(config.target)), { mode: 0o600 });
    report.decision = 'Candidate qualifies for maintainer review. Inspect candidate.patch and the responses before applying.';

    return 0;
  } finally {
    persist(config.out, report);
    rmSync(scratch, { recursive: true, force: true });
  }
}

function integer(value, fallback, max) {
  const number = value === undefined ? fallback : Number(value);

  if (!Number.isSafeInteger(number) || number < 1 || number > max) throw new Error('Invalid run limit.');

  return number;
}

function configFrom(argv) {
  const { positionals, values } = parseArgs({ args: argv, allowPositionals: true, options: {
    live: { type: 'boolean' }, engine: { type: 'string' }, base: { type: 'string' }, candidate: { type: 'string' },
    target: { type: 'string' }, out: { type: 'string' }, client: { type: 'string', multiple: true },
    model: { type: 'string', multiple: true }, case: { type: 'string', multiple: true }, repeat: { type: 'string' },
    parallel: { type: 'string' }, iterations: { type: 'string' }, objective: { type: 'string' }, 'max-calls': { type: 'string' },
    'optimizer-model': { type: 'string' }, 'baseline-report': { type: 'string' },
  } });

  const [mode] = positionals;

  if (positionals.length !== 1 || !['compare', 'hillclimb'].includes(mode) || !values.live || !values.engine || !values.base || !values.out
    || (mode === 'compare' ? !values.candidate || values.target || values.iterations || values.objective || values['optimizer-model'] || values['baseline-report']
      : values.candidate || !values['optimizer-model'])) throw new Error(usage);
  const clients = values.client ?? [];

  if (!clients.length || new Set(clients).size !== clients.length || clients.some(client => !clientNames.includes(client))) {
    throw new Error('Choose distinct clients from codex, claude, antigravity.');
  }

  const models = {};

  for (const spec of values.model ?? []) {
    const [client, model, ...extra] = spec.split('=');

    if (!clients.includes(client) || !model || extra.length || models[client]) throw new Error('Use one --model CLIENT=MODEL for each client.');
    models[client] = model;
  }

  if (clients.some(client => !models[client])) throw new Error('Pin a model for each client.');
  const ids = values.case ?? cases.map(scenario => scenario.id);
  const selected = cases.filter(scenario => ids.includes(scenario.id));

  if (!selected.length || selected.length !== ids.length) throw new Error('Unknown or duplicate case.');
  const tuneCount = selected.filter(scenario => rubrics[scenario.id].split === 'tuning').length;

  if (mode === 'hillclimb' && (!tuneCount || tuneCount === selected.length)) throw new Error('Hill climbing requires tuning and held-out cases.');
  const objective = values.objective ?? 'quality';

  if (!['quality', 'compactness'].includes(objective)) throw new Error('Choose quality or compactness as the objective.');

  const target = values.target ?? 'AGENTS.md';

  if (!allowedTargets.includes(target)) throw new Error('Choose a workflow guidance target from ' + allowedTargets.join(', '));
  const repeat = integer(values.repeat, 1, 5);
  const parallel = integer(values.parallel, 1, 2);
  const iterations = integer(values.iterations, 2, 5);
  const reserve = selected.length - tuneCount;

  const worst = mode === 'compare' ? 2 * selected.length * clients.length * repeat
    : ((iterations + (values['baseline-report'] ? 0 : 1)) * tuneCount
      + (values['baseline-report'] ? reserve : 2 * reserve)) * clients.length * repeat + iterations;

  if (worst > integer(values['max-calls'], 100, 500)) throw new Error('Run exceeds --max-calls; select fewer cases or explicitly raise the limit.');
  const out = resolve(values.out);
  const local = relative(realpathSync(root), join(realpathSync(dirname(out)), basename(out)));

  if ((!isAbsolute(local) && local !== '..' && !local.startsWith('..' + sep)) || existsSync(out)) {
    throw new Error('Use a new report directory outside this checkout.');
  }

  return { mode, objective, clients, models, cases: selected, repeat, parallel, iterations, out, target, fixtureDigest: configDigest(),
    engine: resolve(values.engine), base: values.base, candidate: values.candidate,
    optimizerModel: values['optimizer-model'], baselineReport: values['baseline-report'] };
}

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const config = configFrom(process.argv.slice(2));
    mkdirSync(config.out, { mode: 0o700 });
    process.exitCode = await runEvaluation(config);
  } catch (error) {
    console.error(error.message);
    process.exitCode = 2;
  }
}
