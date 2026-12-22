import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { commonGuidance, describeFields, grade, rubrics } from './rubrics.mjs';
import { atomicWrite, fingerprint, lockDirectory, openCheckpoint, reserveRuntime } from './checkpoint.mjs';
import { createFixture, executionIds, executionPrompt, gradeExecution, verifyExecutionRuntime } from './execution.mjs';
import { hostedGrader, prepareRuntime } from './isolated-client.mjs';
import { agentsClient, AgentsError, hostedCases, hostedModel } from './agents-api.mjs';

const root = fileURLToPath(new URL('../../', import.meta.url));
const catalogPath = '.agent/evals/workflows.json';
const cases = JSON.parse(readFileSync(join(root, catalogPath), 'utf8'));
export const engineRevision = 'fa56caedea3ed8d04e5d4bbd63d91761e4bf7b14';
const clientNames = ['codex', 'claude', 'antigravity', 'agents-api'];

const allowedTargets = [
  'AGENTS.md', 'docs/agent-workflows.md', '.agent/skills/production-log-triage/SKILL.md',
  '.agent/skills/review-and-finish-pr/SKILL.md', '.agent/skills/mcp-metric-surface/SKILL.md',
];

const usage = 'Use --runtime-config PATH with --suite decision|execution and --resume to continue the same --out directory.\n'
  + 'node tools/workflow-eval/cli.mjs compare --live --engine PATH --base REF --candidate REF --client CLIENT --model CLIENT=MODEL --out DIR\n'
  + 'node tools/workflow-eval/cli.mjs hillclimb --live --engine PATH --base REF --target PATH --client CLIENT --model CLIENT=MODEL --optimizer-model MODEL --out DIR';

function git(directory, ...args) {
  return execFileSync('git', ['-C', directory, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 8 * 1024 * 1024 });
}

function resolveRevision(directory, ref) {
  return git(directory, 'rev-parse', '--verify', '--end-of-options', ref + '^{commit}').trim();
}

async function loadEngine(directory, scratch) {
  if (resolveRevision(directory, 'v0.8.2') !== engineRevision) throw new Error('Use an Engineering Workflows clone with the verified v0.8.2 tag.');
  const engine = join(scratch, 'engine');
  mkdirSync(engine);
  const archive = execFileSync('git', ['-C', directory, 'archive', '--format=tar', engineRevision], { maxBuffer: 8 * 1024 * 1024 });
  execFileSync('tar', ['-xf', '-', '-C', engine], { input: archive, stdio: ['pipe', 'ignore', 'pipe'] });
  const clients = await import(pathToFileURL(join(engine, 'scripts/eval-clients.mjs')).href);
  const { compareRows } = await import(pathToFileURL(join(engine, 'scripts/skill-eval.mjs')).href);

  return { ...clients, compareRows, shared: readFileSync(join(engine, 'skills/feature-delivery/SKILL.md'), 'utf8') };
}

export function snapshot(ref, directory = root) {
  const revision = resolveRevision(directory, ref);
  const paths = new Set([...commonGuidance, ...Object.values(rubrics).flatMap(rubric => rubric.docs)].map(doc => doc.path));
  const files = new Map();

  for (const path of paths) {
    // All paths come from the fixed public guidance allowlist. Never read untracked files or local profiles.
    const entry = git(directory, 'ls-tree', '-l', revision, '--', path).trim();

    if (!entry) continue;
    const blob = /^100644 blob ([0-9a-f]{40}) +([0-9]+)\t(.+)$/.exec(entry);

    if (!blob || blob[3] !== path || Number(blob[2]) > 2 * 1024 * 1024) throw new Error('Invalid guidance file: ' + path);
    const text = git(directory, 'cat-file', 'blob', blob[1]);

    if (text.includes('\0')) throw new Error('Binary guidance file: ' + path);
    files.set(path, text);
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
  // Omit real repository commands from synthetic tasks; only fixture commands are available.
  return text.replace(/^```[^\n]*\n[\s\S]*?^```\s*$/gm, '[Command example omitted in this decision exercise.]').trim();
}

export function contextFor(scenario, files, shared) {
  const docs = [...commonGuidance, ...rubrics[scenario.id].docs];
  const available = [];
  const sections = ['## Shared Engineering Workflows v0.8.2 skill\n' + shared];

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

// Client messages can contain prompts or account details. Publish only fixed categories.
export function trialFailure(error) {
  if (error instanceof AgentsError) return error.message;

  if (error.killed) return 'Client timed out';

  if (error.message === 'Client returned no completed answer.') return error.message;
  const detail = [error.stderr, error.stdout].join('\n');

  const categories = [
    [/api_key_spend_limit_exceeded|spend_limit_exceeded|hard_limit_reached/i, 'Spend limit reached'],
    [/insufficient_quota|credit_balance_exhausted|exceeded your current quota|billing_not_active|insufficient credits|payment required/i, 'API billing or quota unavailable'],
    [/model_not_found|does not have access to model|unsupported_model/i, 'Model unavailable'],
    [/organization must be verified|organization_verification_required/i, 'Organization verification required'],
    [/missing scopes|insufficient permissions|permission_denied|\b403 Forbidden\b/i, 'API permission denied'],
    [/invalid_api_key|incorrect api key|\b401 Unauthorized\b|missing bearer/i, 'API authentication failed'],
    [/rate_limit_exceeded|\b429 Too Many Requests\b/i, 'API rate limited'],
    [/offline executor unavailable|selected environment.*unavailable|exec.server.*failed/i, 'Offline executor unavailable'],
  ];

  for (const [pattern, category] of categories) {
    if (pattern.test(detail)) return category;
  }

  if (/\b400 Bad Request\b|invalid_request_error/i.test(detail)) {
    // A provider can reject an account or a parameter with the same error type.
    const reasons = [
      [/subscription|promo(?:tional)?[ _-]credit|chatgpt[ _-](?:benefit|credit)|linked[ _-]organization/i, 'subscription benefit'],
      [/credits?|billing|prepaid|payment|purchase|balance/i, 'billing'],
      [/must be verified|verification|verify your organization/i, 'verification'],
      [/not supported.*(?:API key|Codex)|Codex.*(?:disabled|not allowed|not available)/i, 'Codex access'],
      [/reasoning[._ -]effort|reasoning_effort/i, 'reasoning effort'],
      [/unsupported_parameter|unsupported_value|unknown_parameter/i, 'unsupported parameter'],
      [/context_length_exceeded|context window/i, 'context limit'],
      [/streaming|stream_options/i, 'streaming'],
      [/not a valid model|model.*(?:not supported|not available|not allowed|does not exist)/i, 'model access'],
      [/api_key|API key/i, 'API key'],
    ];

    const tags = reasons.flatMap(([pattern, label]) => pattern.test(detail) ? [label] : []);
    const status = detail.match(/(?:status |HTTP |unexpected status )(400|401|402|403|404|409|422|429)\b/i)?.[1];

    if (status) tags.unshift('HTTP ' + status);

    return 'Invalid API request' + (tags.length ? ' (' + tags.join(', ') + ')' : '');
  }

  if (/failed to connect|error sending request|connection refused|proxy tunnel|stream disconnected/i.test(detail)) return 'Provider connection failed';

  return Number.isInteger(error.code) ? 'Trial exited unsuccessfully (' + error.code + ')' : 'Trial could not complete';
}

async function trial(config, engine, scratch, skill, scenario, client, repetition) {
  const room = mkdtempSync(join(scratch, 'case-'));
  const started = Date.now();
  const label = { client, model: config.models[client], case: scenario.id, split: rubrics[scenario.id].split, repetition };

  function usage() {
    const path = room + '-usage.json';

    return client === 'codex' && existsSync(path) ? { tokens: JSON.parse(readFileSync(path, 'utf8')) } : {};
  }

  try {
    const context = contextFor(scenario, skill.files, engine.shared);

    if (config.suite === 'execution') {
      const workspace = createFixture(scenario.id, room);
      const prompt = executionPrompt(scenario, context);

      const result = engine.hosted ? await engine.hosted(prompt, workspace)
        : await engine.evaluateClient(client, config.models[client], workspace.directory, prompt, true, false);

      return { ...label, ...usage(), ...result.metrics, durationMs: Date.now() - started, ...await gradeExecution(workspace, result, engine.grader) };
    }

    const prompt = promptFor(scenario, context);

    const result = engine.hosted ? await engine.hosted(prompt)
      : await engine.evaluateClient(client, config.models[client], room, prompt, false, true);

    return { ...label, ...usage(), ...result.metrics, durationMs: Date.now() - started, ...grade(scenario.id, result, context.available) };
  } catch (error) {
    return { ...label, ...usage(), durationMs: Date.now() - started, error: trialFailure(error) };
  } finally {
    rmSync(room, { recursive: true, force: true });
  }
}

async function suite(config, engine, scratch, skill, selected, checkpoint, phase) {
  const jobs = selected.flatMap(scenario => Array.from({ length: config.repeat }, (_, index) => ({ scenario, repetition: index + 1 })));

  const results = await Promise.all(config.clients.map(async client => {
    const rows = new Array(jobs.length);
    await Promise.all(Array.from({ length: config.parallel }, async (_, lane) => {
      for (let index = lane; index < jobs.length; index += config.parallel) {
        const { scenario, repetition } = jobs[index];
        const label = { client, model: config.models[client], case: scenario.id, split: rubrics[scenario.id].split, repetition };
        const key = fingerprint([phase, identity(skill), label]);
        const row = await checkpoint.trial(key, label, () => trial(config, engine, scratch, skill, scenario, client, repetition));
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

export function configDigest(directory = root) {
  const hash = createHash('sha256').update(engineRevision);

  for (const path of [catalogPath, ...['rubrics.mjs', 'cli.mjs', 'checkpoint.mjs', 'execution.mjs', 'calendar-probe.cjs', 'isolated-client.mjs', 'runtime-bridge.mjs', 'egress-proxy.mjs'].map(file => 'tools/workflow-eval/' + file)]) {
    hash.update(path + '\0').update(readFileSync(join(directory, path))).update('\0');
  }

  return hash.digest('hex');
}

function runtimeForClients(runtime, clients) {
  if (!runtime?.client) return runtime ?? null;

  return { ...runtime, client: { ...runtime.client,
    clients: Object.fromEntries(clients.map(client => [client, runtime.client.clients?.[client]])) } };
}

export function selectCachedBaseline(report, config, skill, versions, runtime = null) {
  const same = (left, right) => JSON.stringify(left) === JSON.stringify(right);

  if (report.mode !== 'compare' || report.engineRevision !== engineRevision || report.fixtureDigest !== config.fixtureDigest
    || (report.suite ?? 'decision') !== (config.suite ?? 'decision')
    || !config.clients.every(client => report.clients.includes(client) && report.models[client] === config.models[client]
      && report.versions[client] === versions[client]) || report.repeat !== config.repeat
    || !same(report.cases, selectedCases(config)) || !same(runtimeForClients(report.runtime, config.clients), runtimeForClients(runtime, config.clients))) {
    throw new Error('Baseline report must use the same evaluator, engine, catalog, selected client models, versions, runtime and repetitions.');
  }

  const phase = report.phases.find(item => item.name === 'Before and after');

  if (!phase) throw new Error('Baseline comparison report is incomplete.');
  const key = identity(skill);
  let rows;

  if (phase.baseline.revision === key.revision && phase.baseline.guidanceDigest === key.guidanceDigest) rows = phase.before;
  else if (phase.candidate.revision === key.revision && phase.candidate.guidanceDigest === key.guidanceDigest) rows = phase.after;

  if (!rows) throw new Error('Baseline report has no matching side for this guidance revision.');

  const selected = rows.filter(row => config.clients.includes(row.client));

  const expected = config.clients.flatMap(client => config.cases.flatMap(scenario => Array.from({ length: config.repeat }, (_, index) =>
    fingerprint([client, config.models[client], scenario.id, rubrics[scenario.id].split, index + 1]))));

  const actual = selected.map(row => fingerprint([row.client, row.model, row.case, row.split, row.repetition]));

  if (actual.length !== expected.length || new Set(actual).size !== actual.length || !expected.every(key => actual.includes(key))) {
    throw new Error('Baseline report is missing matching trial identities.');
  }

  return selected.filter(row => !row.error);
}

function persist(directory, report) {
  atomicWrite(join(directory, 'report.json'), JSON.stringify(report, null, 2) + '\n');

  const lines = ['# Quantified Self workflow evaluation', '',
    report.suite === 'execution' ? 'Execution scores measure actual synthetic fixture changes, independent tests and observed actions.'
      : 'Structured decision scores measure the supplied synthetic task. Review the natural-language responses for semantic quality.', '',
    'Agent sessions attempted across all invocations: ' + (report.calls ?? 0) + '.', ''];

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
  atomicWrite(join(directory, 'report.md'), lines.join('\n') + '\n');
}

export function optimizerPrompt(target, text, rows, objective = 'quality', suiteName = 'decision') {
  if (rows.some(row => rubrics[row.case]?.split !== 'tuning' || row.split !== 'tuning')) {
    throw new Error('Optimizer may receive tuning observations only.');
  }

  const taskIds = new Set(rows.map(row => row.case));

  const tasks = cases.filter(scenario => taskIds.has(scenario.id)).map(scenario => suiteName === 'execution'
    ? { id: scenario.id, task: executionPrompt(scenario, { text: '' }) } : scenario);

  const goal = objective === 'compactness'
    ? 'Shorten one redundant instruction in the supplied target file while preserving every requirement and measured decision. '
    : 'Improve one general project-workflow instruction in the supplied target file using only the supplied tuning observations. ';

  return goal
    + 'Preserve scope, explicit approvals, provider and data contracts, and release gates. Preserve valid links. '
    + 'Do not tailor the text to fixture names, response formatting, grader keywords or held-out examples. '
    + (suiteName === 'execution' ? 'Use the independently tested changes and observed tool actions to improve general execution practices. ' : '')
    + 'Return ONLY JSON with old (exact unique substring), replacement, reason, or {"stop":"reason"}.\n\n'
    + 'TARGET ' + target + ':\n' + text + '\n\nTUNING TASKS AND HUMAN EXPECTATIONS:\n' + JSON.stringify(tasks)
    + '\n\nTUNING RESULTS:\n'
    + JSON.stringify(rows.map(row => ({ client: row.client, case: row.case, checks: row.checks, response: row.response, decisions: row.decisions, evidence: row.evidence })));
}

async function optimize(config, engine, scratch, skill, rows) {
  const room = mkdtempSync(join(scratch, 'optimizer-'));

  try {
    const raw = await engine.proposeEdit(config.optimizerModel, room, optimizerPrompt(config.target, skill.files.get(config.target), rows, config.objective, config.suite));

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

function requireSuite(suite = 'decision') {
  if (!['decision', 'execution'].includes(suite)) throw new Error('Choose decision or execution as the suite.');
}

export async function runEvaluation(config, { readEngine = loadEngine, readSnapshot = snapshot } = {}) {
  requireSuite(config.suite);

  const hosted = config.clients?.includes('agents-api');
  let agent;

  if (hosted) {
    if (config.mode !== 'compare' || config.runtimeConfig || config.resume || config.clients.length !== 1 || config.cases.length !== 1
      || config.maxCalls !== 2 || config.repeat !== 1 || config.parallel !== 1 || config.models['agents-api'] !== hostedModel
      || (config.suite === 'execution' && !hostedCases.includes(config.cases[0].id))) {
      throw new Error('Agents API requires one supported comparison and a two-session limit.');
    }

    agent = agentsClient(process.env.OPENAI_API_KEY, process.env.GITHUB_RUN_ID);
    delete process.env.OPENAI_API_KEY;
  } else if (readEngine === loadEngine && !config.runtimeConfig) {
    throw new Error('Live evaluation requires --runtime-config and a dedicated isolated Docker runtime.');
  }

  const scratch = realpathSync(mkdtempSync(join(tmpdir(), 'qs-workflow-eval-')));
  const optimizer = config.clients.length === 1 && config.clients[0] === 'codex' ? 'codex' : 'claude';
  let release;
  let isolated;
  let reservation;
  let checkpoint;

  const report = { suite: config.suite ?? 'decision', mode: config.mode, objective: config.objective, target: config.target, engineRevision, fixtureDigest: config.fixtureDigest,
    clients: config.clients, models: config.models, repeat: config.repeat, parallel: config.parallel, cases: selectedCases(config),
    optimizerModel: config.optimizerModel, phases: [], rounds: [], decision: null };

  function add(engine, name, before, after, baseline, candidate) {
    const comparison = engine.compareRows(before, after);
    report.phases.push({ name, baseline: identity(baseline), candidate: identity(candidate), before, after, comparison });
    persistRun();

    return comparison;
  }

  function persistRun() {
    report.calls = checkpoint?.state.calls ?? 0;
    persist(config.out, report);
  }

  try {
    release = lockDirectory(config.out);
    let runtime = null;

    if (config.runtimeConfig) {
      const required = [...new Set([...config.clients, ...(config.mode === 'hillclimb' ? [optimizer] : [])])];
      reservation = reserveRuntime(config.out, config.resume);
      isolated = prepareRuntime(config.runtimeConfig, scratch, required, reservation);
      const execution = config.suite === 'execution';
      runtime = { client: isolated.manifest, grader: execution
        ? verifyExecutionRuntime(config.cases.map(item => item.id), isolated.gradeNode, isolated.calendarVersion) : null };

      if (execution) isolated.requireFixtureToolBoundary();
    }

    const engine = await readEngine(config.engine, scratch);

    if (hosted) {
      engine.hosted = agent;
      engine.version = async () => 'agents=v1';
      runtime = { client: { kind: 'agents-api', adapter: fingerprint(readFileSync(new URL('./agents-api.mjs', import.meta.url), 'utf8')) } };

      if (config.suite === 'execution') {
        engine.grader = hostedGrader();
        runtime.grader = { ...verifyExecutionRuntime([config.cases[0].id], engine.grader.gradeNode), image: engine.grader.image };
      }
    }

    if (isolated) {
      isolated.bind(engine);
      engine.grader = isolated;

      if (config.mode === 'hillclimb' && optimizer === 'codex') {
        engine.proposeEdit = async (model, room, prompt) => {
          const result = await engine.evaluateClient('codex', model, room, prompt, false, true);

          if (result.usedTools) throw new Error('Optimizer must supply text only.');

          return result.answer;
        };
      }
    }

    report.versions = Object.fromEntries(await Promise.all(config.clients.map(async client => [client, await engine.version(client)])));
    const base = readSnapshot(config.base);
    const candidateRevision = config.mode === 'compare' ? readSnapshot(config.candidate) : null;

    if (hosted && !changesPacket(config.cases, base, candidateRevision, engine.shared)) throw new Error('No guidance change for this case.');
    const optimizerVersion = config.mode === 'hillclimb' ? await engine.version(optimizer) : null;
    report.runtime = runtime;
    report.optimizerVersion = optimizerVersion;

    const manifest = { suite: report.suite, mode: config.mode, objective: config.objective, target: config.target,
      engineRevision, fixtureDigest: config.fixtureDigest, clients: config.clients, models: config.models, versions: report.versions,
      repeat: config.repeat, cases: report.cases, iterations: config.iterations, optimizerModel: config.optimizerModel, optimizerVersion,
      base: identity(base), candidate: candidateRevision ? identity(candidateRevision) : null, runtime };

    let suppliedBaseline;

    if (config.mode === 'hillclimb') {
      if (!base.files.has(config.target)) throw new Error('The target guidance file does not exist in the baseline.');
      suppliedBaseline = config.baselineReport
        ? selectCachedBaseline(JSON.parse(readFileSync(config.baselineReport, 'utf8')), config, base, report.versions, runtime) : null;
    }

    checkpoint = openCheckpoint(config.out, manifest, config.resume, config.maxCalls ?? 500, Boolean(reservation), suppliedBaseline);

    persistRun();

    if (config.mode === 'compare') {
      const candidate = candidateRevision;
      const before = await suite(config, engine, scratch, base, config.cases, checkpoint, 'compare-base');
      report.comparisonBaseline = { guidance: identity(base), rows: before };
      persistRun();

      if (before.length === 1 && before[0].error) {
        report.decision = 'Baseline incomplete. Candidate session skipped.';

        return 2;
      }

      const after = await suite(config, engine, scratch, candidate, config.cases, checkpoint, 'compare-candidate');
      const comparison = add(engine, 'Before and after', before, after, base, candidate);
      report.decision = comparison.improved ? 'Candidate improved the measured score.'
        : comparison.preserved ? 'Candidate preserved the measured score.' : 'Candidate has regressions, critical failures or incomplete trials.';

      return !comparison.complete ? 2 : comparison.preserved ? 0 : 1;
    }

    const tuning = config.cases.filter(scenario => rubrics[scenario.id].split === 'tuning');
    const holdout = config.cases.filter(scenario => rubrics[scenario.id].split === 'heldout');
    const cached = checkpoint.state.baseline ?? null;

    report.reusedBaseline = Boolean(cached);
    let best = base;

    for (const row of cached ?? []) {
      const phase = row.split === 'tuning' ? 'tuning-base' : 'heldout-base';
      const label = { client: row.client, model: row.model, case: row.case, split: row.split, repetition: row.repetition };
      const key = fingerprint([phase, identity(base), label]);
      checkpoint.state.trials[key] ??= row;
    }

    checkpoint.save();
    let bestRows = await suite(config, engine, scratch, base, tuning, checkpoint, 'tuning-base');
    report.tuningBaseline = { guidance: identity(base), rows: bestRows };
    persistRun();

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
        const proposalKey = fingerprint(['optimizer', number, identity(best)]);
        proposal = await checkpoint.proposal(proposalKey, () => optimize(config, engine, scratch, best, bestRows));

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
        persistRun();
        continue;
      }

      const rows = await suite(config, engine, scratch, candidate, tuning, checkpoint, 'tuning-round-' + number);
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

      persistRun();
    }

    if (digestSnapshot(best) === digestSnapshot(base)) {
      report.decision = 'No improvement qualified on tuning; held-out candidate evaluation skipped.';

      return 0;
    }

    if (!changesPacket(holdout, base, best, engine.shared)) {
      report.decision = 'Cumulative edit changes no rendered held-out packet; keep the baseline.';

      return 1;
    }

    const before = await suite(config, engine, scratch, base, holdout, checkpoint, 'heldout-base');
    const after = await suite(config, engine, scratch, best, holdout, checkpoint, 'heldout-candidate');
    const final = add(engine, 'Held-out confirmation', before, after, base, best);

    if (!final.preserved) {
      report.decision = final.complete ? 'Held-out gate refused the candidate; keep the baseline.'
        : 'Held-out trials incomplete; resume to finish the confirmation.';

      return final.complete ? 1 : 2;
    }

    writeFileSync(join(config.out, 'candidate.patch'),
      patchFor(join(scratch, 'patch'), config.target, base.files.get(config.target), best.files.get(config.target)), { mode: 0o600 });
    report.decision = 'Candidate qualifies for maintainer review. Inspect candidate.patch and the responses before applying.';

    return 0;
  } finally {
    try {
      if (checkpoint) persistRun();
    } finally {
      try {
        if (isolated) {
          isolated.cleanup();
          reservation.clear();
        }
      } finally {
        release?.();
        rmSync(scratch, { recursive: true, force: true });
      }
    }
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
    'optimizer-model': { type: 'string' }, 'baseline-report': { type: 'string' }, suite: { type: 'string' }, resume: { type: 'boolean' }, 'runtime-config': { type: 'string' },
  } });

  const [mode] = positionals;
  const suiteName = values.suite ?? 'decision';
  requireSuite(suiteName);

  if (!values['runtime-config'] && !values.client?.includes('agents-api')) throw new Error('Live evaluation requires --runtime-config and a dedicated isolated Docker runtime.');

  if (positionals.length !== 1 || !['compare', 'hillclimb'].includes(mode) || !values.live || !values.engine || !values.base || !values.out
    || (mode === 'compare' ? !values.candidate || values.target || values.iterations || values.objective || values['optimizer-model'] || values['baseline-report']
      : values.candidate || !values['optimizer-model'])) throw new Error(usage);
  const clients = values.client ?? [];

  if (!clients.length || new Set(clients).size !== clients.length || clients.some(client => !clientNames.includes(client))) {
    throw new Error('Choose distinct clients from ' + clientNames.join(', ') + '.');
  }

  const models = {};

  for (const spec of values.model ?? []) {
    const [client, model, ...extra] = spec.split('=');

    if (!clients.includes(client) || !model || extra.length || models[client]) throw new Error('Use one --model CLIENT=MODEL for each client.');
    models[client] = model;
  }

  if (clients.some(client => !models[client])) throw new Error('Pin a model for each client.');
  const availableCases = suiteName === 'execution' ? cases.filter(scenario => executionIds.includes(scenario.id)) : cases;
  const ids = values.case ?? availableCases.map(scenario => scenario.id);
  const selected = availableCases.filter(scenario => ids.includes(scenario.id));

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
  const maxCalls = integer(values['max-calls'], 100, 500);
  const out = resolve(values.out);
  const local = relative(realpathSync(root), join(realpathSync(dirname(out)), basename(out)));

  if ((!isAbsolute(local) && local !== '..' && !local.startsWith('..' + sep))
    || (existsSync(out) && (!values.resume || !lstatSync(out).isDirectory())) || (values.resume && !existsSync(join(out, 'checkpoint.json')))) {
    throw new Error('Use a new report directory outside this checkout, or resume an existing checkpoint there.');
  }

  return { mode, objective, suite: suiteName, resume: Boolean(values.resume), maxCalls, clients, models, cases: selected, repeat, parallel, iterations, out, target, fixtureDigest: configDigest(),
    runtimeConfig: values['runtime-config'] && resolve(values['runtime-config']), engine: resolve(values.engine), base: values.base, candidate: values.candidate,
    optimizerModel: values['optimizer-model'], baselineReport: values['baseline-report'] };
}

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const config = configFrom(process.argv.slice(2));

    if (!config.resume) mkdirSync(config.out, { mode: 0o700 });
    process.exitCode = await runEvaluation(config);
  } catch (error) {
    console.error(error.message);
    process.exitCode = 2;
  }
}
