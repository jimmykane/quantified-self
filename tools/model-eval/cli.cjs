#!/usr/bin/env node
'use strict';

const { execFileSync } = require('node:child_process');
const { existsSync, readFileSync, realpathSync, writeFileSync } = require('node:fs');
const { basename, dirname, isAbsolute, join, relative, resolve } = require('node:path');
const { parseArgs } = require('node:util');
const { cases, fixtureVersion } = require('./cases.cjs');
const { runCase } = require('./evaluate.cjs');
const { compareReports, evaluationDigest, fixtureDigest } = require('./report.cjs');

const runnerCheckout = resolve(__dirname, '../..');

function git(checkout, args) {
  return execFileSync('git', args, { cwd: checkout, encoding: 'utf8' }).trim();
}

function outsideCheckout(path, roots) {
  const absolute = resolve(path);
  const destination = join(realpathSync(dirname(absolute)), basename(absolute));

  if (roots.some(root => {
    const fromRoot = relative(root, destination);

    return fromRoot === '' || (fromRoot !== '..' && !fromRoot.startsWith('../') && !isAbsolute(fromRoot));
  })) throw new Error('Write evaluation reports outside the source checkouts.');

  if (existsSync(destination)) throw new Error('Choose a new report path.');

  return destination;
}

function saveReport(path, text) {
  writeFileSync(path, text, { flag: 'wx', mode: 0o600 });
}

function cleanRevision(checkout) {
  const root = realpathSync(git(checkout, ['rev-parse', '--show-toplevel']));

  if (root !== checkout) throw new Error('Choose the root of the source checkout.');

  if (git(checkout, ['status', '--porcelain', '--untracked-files=normal'])) {
    throw new Error('Use a clean committed checkout to tie the results to an exact revision.');
  }

  return git(checkout, ['rev-parse', 'HEAD']);
}

function loadApi(checkout) {
  const compiled = join(checkout, 'functions', 'lib');
  const assistant = name => require(join(compiled, 'functions', 'src', 'assistant', `${name}.js`));
  const mcp = name => require(join(compiled, 'functions', 'src', 'mcp', `${name}.js`));

  return {
    defaultDayWorkoutControls: require(join(compiled, 'shared', 'day-workout.js')).defaultDayWorkoutControls,
    MCP_TRAINING_METRIC_SCHEMA_VERSION: mcp('derived-output-schemas').MCP_TRAINING_METRIC_SCHEMA_VERSION,
    createMcpServer: mcp('server').createMcpServer,
    createAssistantMcpSession: assistant('mcp-session').createAssistantMcpSession,
    createAssistantRuntime: assistant('runtime').createAssistantRuntime,
    generateAssistantModelAnswer: assistant('runtime').generateAssistantModelAnswer,
    generateDayWorkoutSuggestion: assistant('day-workout-callable').generateDayWorkoutSuggestion,
    runGenerateDayWorkout: assistant('day-workout-callable').runGenerateDayWorkout,
    validateDayWorkoutSuggestion: assistant('day-workout-validation').validateDayWorkoutSuggestion,
    runDailyWorkoutSuggestion: assistant('daily-workout-suggestion').runDailyWorkoutSuggestion,
    assistantGenkit: assistant('model').assistantGenkit,
    model: assistant('model').ASSISTANT_MODEL_NAME,
  };
}

function validateRunEnvironment(githubActions) {
  if (process.env.K_SERVICE || process.env.FUNCTION_TARGET) {
    throw new Error('Paid evaluations cannot run in a deployed service.');
  }

  if (githubActions) {
    if (process.env.GITHUB_ACTIONS !== 'true' || process.env.GITHUB_EVENT_NAME !== 'workflow_dispatch'
      || process.env.GITHUB_REF !== 'refs/heads/main') {
      throw new Error('Use --github-actions only from the manual Model evaluation workflow on main.');
    }

    return;
  }

  if (process.env.CI || process.env.GITHUB_ACTIONS) {
    throw new Error('Run paid evaluations from a local development shell or the manual Model evaluation workflow.');
  }
}

async function run(args) {
  const { values } = parseArgs({ args, options: {
    live: { type: 'boolean' }, all: { type: 'boolean' }, case: { type: 'string', multiple: true },
    checkout: { type: 'string' }, out: { type: 'string' }, 'repeat-high-risk': { type: 'boolean' },
    'github-actions': { type: 'boolean' },
  } });

  if (!values.live || !values.out || Boolean(values.all) === Boolean(values.case?.length)) {
    throw new Error('Use run --live with --out and either --all or one or more --case IDs.');
  }

  const ids = new Set(values.case);
  const selected = values.all ? cases : cases.filter(testCase => ids.has(testCase.id));

  if (!values.all && selected.length !== ids.size) throw new Error('Unknown evaluation case. Use list to find case IDs.');

  validateRunEnvironment(values['github-actions']);

  const developmentKey = process.env.QS_EVAL_GEMINI_API_KEY;

  if (!developmentKey?.trim()) throw new Error('Set QS_EVAL_GEMINI_API_KEY to a dedicated development key.');

  const checkout = realpathSync(values.checkout ?? runnerCheckout);
  const outputPath = outsideCheckout(values.out, [runnerCheckout, checkout]);
  const revision = cleanRevision(checkout);

  const buildEnvironment = { ...process.env };

  for (const key of ['QS_EVAL_GEMINI_API_KEY', 'GEMINI_API_KEY', 'GOOGLE_API_KEY']) delete buildEnvironment[key];
  execFileSync('npm', ['--prefix', 'functions', 'run', 'build'], {
    cwd: checkout, env: buildEnvironment, stdio: ['ignore', 2, 2],
  });

  if (cleanRevision(checkout) !== revision) {
    throw new Error('The source checkout changed during the build.');
  }

  process.env.GEMINI_API_KEY = developmentKey;
  // Give the SDK the same evaluation key regardless of environment precedence.
  process.env.GOOGLE_API_KEY = developmentKey;
  const api = loadApi(checkout);
  const startedAt = new Date().toISOString();
  const rows = [];

  for (const testCase of selected) {
    const repetitions = values['repeat-high-risk'] ? testCase.repetitions : 1;

    for (let repetition = 1; repetition <= repetitions; repetition++) {
      const row = await runCase(testCase, api);
      rows.push({ ...row, repetition });
      process.stderr.write(`${testCase.id} (run ${repetition}) ${row.verdict}\n`);
    }
  }

  saveReport(outputPath, `${JSON.stringify({ revision, model: api.model, startedAt, fixtureVersion, fixtureDigest, evaluationDigest, rows }, null, 2)}\n`);

  return rows.some(row => row.verdict === 'fail') ? 1 : 0;
}

function compare(args) {
  const { values } = parseArgs({ args, options: {
    base: { type: 'string' }, candidate: { type: 'string' }, out: { type: 'string' }, 'key-out': { type: 'string' },
  } });

  if (!values.base || !values.candidate || !values.out || !values['key-out']) {
    throw new Error('Use compare --base REPORT --candidate REPORT --out REVIEW --key-out KEY.');
  }

  const outputPath = outsideCheckout(values.out, [runnerCheckout]);
  const keyPath = outsideCheckout(values['key-out'], [runnerCheckout]);

  if (outputPath === keyPath) throw new Error('Use separate paths for the blinded report and its answer key.');
  const results = compareReports(JSON.parse(readFileSync(values.base, 'utf8')), JSON.parse(readFileSync(values.candidate, 'utf8')));
  saveReport(outputPath, results.markdown);
  saveReport(keyPath, `${JSON.stringify(results.answerKey, null, 2)}\n`);

  return results.answerKey.regressions.length ? 1 : 0;
}

async function main([command, ...args]) {
  if (command === 'list' && args.length === 0) {
    for (const testCase of cases) process.stdout.write(`${testCase.id}\n`);

    return 0;
  }

  if (command === 'run') return run(args);

  if (command === 'compare') return compare(args);
  throw new Error('Choose list, run, or compare. See docs/assistant.md for examples.');
}

main(process.argv.slice(2)).then(exitCode => {
  process.exitCode = exitCode;
}).catch(error => {
  process.stderr.write(`${error.message}\n`);
  process.exitCode = 2;
});
