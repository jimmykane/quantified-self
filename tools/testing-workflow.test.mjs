import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, relative, resolve, sep } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { runInNewContext } from 'node:vm';
import { load } from 'js-yaml';
import { androidArtifactDirectory, androidBuildDirectory } from './android/android-device.mjs';
import { fixtureVersion } from './model-eval/cases.cjs';
import { evaluationDigest, fixtureDigest } from './model-eval/report.cjs';
import { stageRulesConfig, rulesTestArgs } from './test-rules.mjs';
import { classify, isVersionOnly } from './version-only-ci.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const workflow = file => load(readFileSync(resolve(root, '.github/workflows', file), 'utf8'));
const testing = workflow('testing.yaml');
const shared = workflow('_run-tests.yml');

test('public plugin version checks cover feature PRs and their required push gate', () => {
  const packaging = workflow('publicPluginSubmission.yml').jobs.package;
  const validation = shared.jobs.unit_tests.steps.find(step => step.name === 'Validate local Quantified Self plugin');

  assert.ok(validation);
  assert.equal(packaging.env.QS_PLUGIN_RELEASE_BASE, packaging.env.QS_PLUGIN_CHANGE_BASE);
  assert.ok(shared.jobs.run_tests.needs.includes('unit_tests'));
  assert.equal(validation.if, undefined);
  assert.equal(validation['continue-on-error'], undefined);
  assert.match(validation.run, /QS_PLUGIN_RELEASE_BASE="\$\(git merge-base HEAD origin\/develop\)"/);
  assert.match(validation.run, /^node tools\/quantified-self-plugin\/submission-tool\.mjs$/m);

  for (const baseRef of ['develop', 'main']) {
    const github = {
      event_name: 'pull_request',
      base_ref: baseRef,
      event: { pull_request: { base: { sha: 'pr-base' } } },
    };

    assert.equal(evaluate(packaging.env.QS_PLUGIN_RELEASE_BASE, github), 'pr-base');
    assert.equal(evaluate(validation.env.QS_PLUGIN_RELEASE_BASE, github), 'pr-base');
  }

  const event = { pull_request: { base: { sha: '' } }, before: 'previous-commit' };

  for (const branch of ['develop', 'main']) {
    const github = { event_name: 'push', event, ref: `refs/heads/${branch}` };

    assert.equal(evaluate(packaging.env.QS_PLUGIN_RELEASE_BASE, github), 'previous-commit');
    assert.equal(evaluate(validation.env.QS_PLUGIN_RELEASE_BASE, github), 'previous-commit');
  }

  assert.equal(evaluate(validation.env.QS_PLUGIN_RELEASE_BASE, {
    event_name: 'push', event, ref: 'refs/heads/codex/feature',
  }), '');
});

test('checks demo monitoring and runs the isolated Admin lifecycle once', () => {
  const tests = Object.values(shared.jobs).flatMap(job => job.steps.filter(step => step.run?.includes('test:demo-account')));
  assert.equal(tests.length, 1);
  assert.ok(shared.jobs.rules_tests.steps.includes(tests[0]));
  assert.ok(shared.jobs.rules_tests.steps.some(step => step.run === 'npm --prefix functions ci'));
  assert.equal(tests[0].run, 'npm run test:demo-account -- --admin --core');
  assert.ok(shared.jobs.unit_tests.steps.some(step => step.run === 'node --test tools/demo-account-monitoring/monitoring.test.mjs'));
});

test('paid model evaluation is manual and only exposes the evaluation key to the paid step', () => {
  const modelEvaluation = workflow('model-evaluation.yml');
  assert.deepEqual(Object.keys(modelEvaluation.on), ['workflow_dispatch']);
  const suite = modelEvaluation.on.workflow_dispatch.inputs.suite;
  assert.equal(suite.default, 'smoke');
  assert.deepEqual(suite.options, ['smoke', 'full', 'mcp-smoke', 'mcp-full', 'agents-decision', 'agents-execution']);
  assert.deepEqual(modelEvaluation.permissions, { contents: 'read' });
  assert.equal(modelEvaluation.concurrency['cancel-in-progress'], false);

  const job = modelEvaluation.jobs.compare;
  assert.equal(job.if, "github.ref == 'refs/heads/main' && (inputs.suite == 'smoke' || inputs.suite == 'full' || inputs.suite == 'mcp-smoke' || inputs.suite == 'mcp-full')");
  assert.deepEqual(job.environment, { name: 'model-evaluation', deployment: false });
  assert.equal(job.steps[0].with['persist-credentials'], false);
  const secretSteps = job.steps.filter(step => JSON.stringify(step).includes('secrets.'));
  assert.equal(secretSteps.length, 1);
  assert.equal(secretSteps[0].name, 'Collect model responses');
  assert.deepEqual(secretSteps[0].env, { QS_EVAL_GEMINI_API_KEY: '${{ secrets.MODEL_EVAL_GEMINI_API_KEY }}' });
});

test('manual model evaluation rejects commits outside main and develop before building them', t => {
  const checkout = mkdtempSync(resolve(tmpdir(), 'qs-eval-revisions-'));
  t.after(() => rmSync(checkout, { recursive: true, force: true }));

  const git = (...args) => {
    const result = spawnSync('git', args, { cwd: checkout, encoding: 'utf8' });
    assert.equal(result.status, 0, result.stderr);

    return result.stdout.trim();
  };

  git('init', '-q');

  const commit = message => {
    git('-c', 'user.name=Evaluation', '-c', 'user.email=eval@example.invalid',
      'commit', '--allow-empty', '--no-gpg-sign', '-qm', message);

    return git('rev-parse', 'HEAD');
  };

  const main = commit('Main');
  git('update-ref', 'refs/remotes/origin/main', main);
  const develop = commit('Develop');
  git('update-ref', 'refs/remotes/origin/develop', develop);
  const unmerged = commit('Unmerged');

  const prepare = workflow('model-evaluation.yml').jobs.compare.steps
    .find(step => step.name === 'Validate revisions and prepare isolated checkouts').run;

  const githubEnv = resolve(checkout, 'actions.env');

  const run = (candidate, prNumber = '') => spawnSync('bash', ['-e', '-o', 'pipefail', '-c', prepare], {
    cwd: checkout, encoding: 'utf8',
    env: { PATH: process.env.PATH, PR_NUMBER: prNumber, BASELINE_SHA: main, CANDIDATE_SHA: candidate, RUNNER_TEMP: checkout, GITHUB_ENV: githubEnv },
  });

  assert.match(run(develop, '1182').stderr, /PR numbers require/);
  assert.match(run('HEAD').stderr, /full lowercase commit SHAs/);
  assert.match(run(unmerged).stderr, /main or develop history/);
  const allowed = run(develop);
  assert.equal(allowed.status, 0, allowed.stderr);
  const workspace = readFileSync(githubEnv, 'utf8').trim().slice('EVAL_ROOT='.length);
  const expected = [[resolve(workspace, 'baseline'), main], [resolve(workspace, 'candidate'), develop]];

  for (const [path, revision] of expected) assert.equal(git('-C', path, 'rev-parse', 'HEAD'), revision);
});

test('the model runner accepts only the manual workflow on main in CI', () => {
  const workflowEnv = { CI: 'true', GITHUB_ACTIONS: 'true', GITHUB_EVENT_NAME: 'workflow_dispatch', GITHUB_REF: 'refs/heads/main' };

  const run = (env, args = []) => spawnSync(process.execPath, [
    'tools/model-eval/cli.cjs', 'run', '--live', '--case', 'workout-strict-time', '--out', '/unused.json', ...args,
  ], { cwd: root, encoding: 'utf8', env }).stderr;

  assert.match(run({}), /dedicated development key/);
  assert.match(run(workflowEnv), /local development shell/);
  assert.match(run({}, ['--github-actions']), /only from the manual/);
  assert.match(run({ ...workflowEnv, GITHUB_EVENT_NAME: 'push' }, ['--github-actions']), /only from the manual/);
  assert.match(run({ ...workflowEnv, GITHUB_REF: 'refs/heads/develop' }, ['--github-actions']), /only from the manual/);
  assert.match(run({ ...workflowEnv, K_SERVICE: 'deployed' }, ['--github-actions']), /deployed service/);
  assert.match(run(workflowEnv, ['--github-actions']), /dedicated development key/);
});

test('the real model CLI runs with dependencies only in the selected revision', t => {
  const directory = mkdtempSync(resolve(tmpdir(), 'qs-eval-runner-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const runner = resolve(directory, 'workflow/tools/model-eval');
  const baseline = resolve(directory, 'baseline');
  const candidate = resolve(directory, 'candidate');
  mkdirSync(runner, { recursive: true });
  cpSync(resolve(root, 'tools/model-eval'), runner, { recursive: true });

  const write = (checkout, path, content) => {
    const file = resolve(checkout, path);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, content);
  };

  const git = (...args) => execFileSync('git', args, { cwd: baseline, encoding: 'utf8' }).trim();
  write(baseline, '.gitignore', 'node_modules/\n');
  write(baseline, 'functions/package.json', JSON.stringify({ scripts: { build: 'node --version' } }));
  write(baseline, 'functions/lib/shared/day-workout.js', 'exports.defaultDayWorkoutControls = () => ({});');
  const compiled = 'functions/lib/functions/src/';
  write(baseline, compiled + 'mcp/derived-output-schemas.js', 'exports.MCP_TRAINING_METRIC_SCHEMA_VERSION = 1;');
  write(baseline, compiled + 'mcp/training-metric-catalog.js', 'exports.getMcpTrainingMetricDescriptors = () => [];');
  write(baseline, compiled + 'mcp/server.js', 'exports.createMcpServer = () => ({ connect: async () => {}, close: async () => {} });');

  for (const name of ['mcp-session', 'runtime', 'day-workout-callable', 'day-workout-validation']) {
    write(baseline, compiled + `assistant/${name}.js`, 'module.exports = {};');
  }

  write(baseline, compiled + 'assistant/daily-workout-suggestion.js',
    'exports.runDailyWorkoutSuggestion = async () => ({ state: "waiting-sleep" });');
  write(baseline, compiled + 'assistant/gemini-tool-schema.js', 'exports.projectGeminiToolInputSchema = schema => schema;');
  write(baseline, compiled + 'assistant/model.js', `
    exports.ASSISTANT_MODEL_NAME = 'synthetic';
    let round = 0;
    exports.assistantGenkit = {
      dynamicTool: definition => definition,
      generate: async ({ messages, tools, model }) => {
        if (process.env.QS_SYNTHETIC_MODEL && model?.name !== process.env.QS_SYNTHETIC_MODEL) throw new Error('Model override not used.');
        if (process.env.QS_SYNTHETIC_MODEL && round > 0 && (messages.at(-1)?.role !== 'user' || !messages.at(-1)?.content?.[0]?.toolResponse)) throw new Error('Incorrect native function response for the override.');
        if (tools.map(tool => tool.name).join(',') !== 'prepare_training_metrics,get_training_metric') throw new Error('Incorrect native tools.');
        if (++round === 3) return { text: 'Your Training Form is -17.25 points.', toolRequests: [] };
        const request = { toolRequest: { ref: String(round), ...(round === 1
          ? { name: 'prepare_training_metrics', input: { metricKinds: ['form_now'] } }
          : { name: 'get_training_metric', input: { metricKind: 'form_now' } }) } };
        return { messages, toolRequests: [request] };
      },
    };`);
  write(baseline, 'plugins/quantified-self/skills/analyze-quantified-self-training/SKILL.md', 'Synthetic skill.');
  git('init', '-q');
  git('add', '.');
  git('-c', 'user.name=Evaluation', '-c', 'user.email=eval@example.invalid', 'commit', '--no-gpg-sign', '-qm', 'Fixture');
  git('worktree', 'add', '--detach', candidate, 'HEAD');

  // The models and transport are deterministic in this layout test. The Functions
  // behavioral tests separately exercise the real MCP server and SDK.
  for (const checkout of [baseline, candidate]) {
    const modules = 'functions/node_modules/';
    write(checkout, modules + '@modelcontextprotocol/client/index.js', `
      exports.Client = class {
        async connect() {}
        async close() {}
        async listTools() { return { tools: ['prepare_training_metrics', 'get_training_metric'].map(name => ({ name, description: name, inputSchema: { type: 'object', properties: {} } })) }; }
        getInstructions() { return 'Synthetic instructions.'; }
        async callTool({ name }) { return { structuredContent: name === 'prepare_training_metrics'
          ? { status: 'ready', readyMetricKinds: ['form_now'] } : { payload: { value: -17.25 } } }; }
      };`);
    write(checkout, modules + '@modelcontextprotocol/server/index.js', 'exports.InMemoryTransport = { createLinkedPair: () => [{}, {}] };');
    write(checkout, modules + '@genkit-ai/google-genai/index.js', 'exports.googleAI = { model: name => ({ name }) };');
    symlinkSync(resolve(root, 'node_modules/zod'), resolve(checkout, modules + 'zod'), 'dir');
  }

  const cli = (...args) => spawnSync(process.execPath, ['--no-global-search-paths', resolve(runner, 'cli.cjs'), ...args], {
    cwd: resolve(directory, 'workflow'), encoding: 'utf8', env: { PATH: process.env.PATH, CI: 'true', GITHUB_ACTIONS: 'true',
      GITHUB_EVENT_NAME: 'workflow_dispatch', GITHUB_REF: 'refs/heads/main', QS_EVAL_GEMINI_API_KEY: 'synthetic' },
  });

  const app = cli('list');
  assert.equal(app.status, 0, app.stderr);
  assert.match(app.stdout, /workout-waits-for-sleep/);
  const mcp = cli('list', '--suite', 'mcp');
  assert.equal(mcp.status, 0, mcp.stderr);
  assert.match(mcp.stdout, /mcp-exact-form/);

  for (const [suite, caseId] of [['app', 'workout-waits-for-sleep'], ['mcp', 'mcp-exact-form']]) {
    const reports = [];

    for (const [side, checkout] of [['baseline', baseline], ['candidate', candidate]]) {
      const report = resolve(directory, `${suite}-${side}.json`);
      const result = cli('run', '--live', '--github-actions', '--suite', suite, '--case', caseId, '--checkout', checkout, '--out', report);
      assert.equal(result.status, 0, result.stderr);
      assert.equal(JSON.parse(readFileSync(report, 'utf8')).rows[0].verdict, 'pass');
      reports.push(report);
    }

    const comparison = cli('compare', '--base', reports[0], '--candidate', reports[1], '--out', resolve(directory, `${suite}-review.md`),
      '--key-out', resolve(directory, `${suite}-key.json`), '--summary');

    assert.equal(comparison.status, 0, comparison.stderr);
    assert.match(comparison.stdout, /pass \| pass/);
  }

  const strongerReport = resolve(directory, 'mcp-stronger.json');

  const stronger = spawnSync(process.execPath, ['--no-global-search-paths', resolve(runner, 'cli.cjs'), 'run', '--live', '--suite', 'mcp',
    '--case', 'mcp-exact-form', '--mcp-model', 'gemini-3.8-flash', '--checkout', baseline, '--out', strongerReport], {
    cwd: resolve(directory, 'workflow'), encoding: 'utf8', env: { PATH: process.env.PATH, QS_EVAL_GEMINI_API_KEY: 'synthetic', QS_SYNTHETIC_MODEL: 'gemini-3.8-flash' },
  });

  assert.equal(stronger.status, 0, stronger.stderr);
  assert.equal(JSON.parse(readFileSync(strongerReport, 'utf8')).model, 'gemini-3.8-flash');

  const mixedReport = resolve(directory, 'mixed-mcp.json');

  const mixed = cli('run', '--live', '--github-actions', '--suite', 'mcp', '--case', 'mcp-exact-form',
    '--case', 'mcp-benchmark-four', '--checkout', baseline, '--out', mixedReport);

  assert.equal(mixed.status, 1, mixed.stderr);

  const mixedRows = JSON.parse(readFileSync(mixedReport, 'utf8')).rows;
  assert.equal(mixedRows.find(row => row.id === 'mcp-exact-form').verdict, 'pass');

  const benchmarkRow = mixedRows.find(row => row.id === 'mcp-benchmark-four');
  assert.deepEqual(benchmarkRow.failures, ['execution-failed:unavailable']);
  assert.equal(benchmarkRow.modelRounds, 0);
});

test('model evaluation preserves the blinded report on a new regression', t => {
  const directory = mkdtempSync(resolve(tmpdir(), 'qs-eval-artifacts-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const reports = resolve(directory, 'reports');
  mkdirSync(reports);
  const output = resolve(directory, 'outputs');
  const summary = resolve(directory, 'summary');
  const githubEnv = resolve(directory, 'actions.env');
  const baseline = 'a'.repeat(40);
  const candidate = 'b'.repeat(40);
  const job = workflow('model-evaluation.yml').jobs.compare;

  const execute = (step, prefix = '', extraEnv = {}) => spawnSync('bash', ['-e', '-o', 'pipefail', '-c', prefix + step.run], {
    cwd: root, encoding: 'utf8',
    env: {
      PATH: process.env.PATH, EVAL_ROOT: directory, EVAL_SUITE: 'smoke', BASELINE_SHA: baseline,
      CANDIDATE_SHA: candidate, GITHUB_OUTPUT: output, GITHUB_STEP_SUMMARY: summary, GITHUB_ENV: githubEnv, ...extraEnv,
    },
  });

  const collect = job.steps.find(step => step.name === 'Collect model responses');
  const collectOutput = resolve(directory, 'collect-outputs');
  const writeReport = 'node() { printf "%s\\n" "$*"; printf "{}\\n" > "${@: -1}";';
  const calls = execute(collect, `${writeReport} return 1; }\n`, { GITHUB_OUTPUT: collectOutput });

  assert.equal(calls.status, 0, calls.stderr);
  assert.match(readFileSync(githubEnv, 'utf8'), /EVAL_CHECKS_FAILED=true/);
  assert.deepEqual(calls.stdout.trim().split('\n'), ['baseline', 'candidate'].map(side =>
    'tools/model-eval/cli.cjs run --live --github-actions --case workout-recent-load-negative-ramp ' +
      `--case workout-strict-time --case assistant-rest-preview --checkout ${directory}/${side} --out ${reports}/${side}.json`));
  const full = execute(collect, `${writeReport} }\n`, { EVAL_SUITE: 'full', GITHUB_OUTPUT: collectOutput });
  assert.equal(full.status, 0, full.stderr);
  assert.equal(full.stdout.match(/--all --repeat-high-risk/g)?.length, 2);

  const mcpSmoke = execute(collect, `${writeReport} }\n`, { EVAL_SUITE: 'mcp-smoke', GITHUB_OUTPUT: collectOutput });
  assert.equal(mcpSmoke.status, 0, mcpSmoke.stderr);
  assert.equal(mcpSmoke.stdout.match(/--suite mcp --case mcp-exact-form --case mcp-no-write-permission/g)?.length, 2);

  const mcpFull = execute(collect, `${writeReport} }\n`, { EVAL_SUITE: 'mcp-full', GITHUB_OUTPUT: collectOutput });
  assert.equal(mcpFull.status, 0, mcpFull.stderr);
  assert.equal(mcpFull.stdout.match(/--suite mcp --all --repeat-high-risk/g)?.length, 2);
  rmSync(resolve(reports, 'baseline.json'));
  rmSync(resolve(reports, 'candidate.json'));
  rmSync(collectOutput);
  const missingReport = execute(collect, 'node() { return 1; }\n', { GITHUB_OUTPUT: collectOutput });
  assert.equal(missingReport.status, 2, missingReport.stderr);
  assert.match(missingReport.stderr, /baseline run did not write/);

  const partial = execute(collect, 'node() { case "${@: -1}" in */candidate.json) return 2;; esac; ' +
    'printf "{}\\n" > "${@: -1}"; }\n', { GITHUB_OUTPUT: collectOutput });

  assert.equal(partial.status, 2, partial.stderr);
  assert.equal(readFileSync(collectOutput, 'utf8'), 'has_run_data=true\n');
  assert.equal(readFileSync(resolve(reports, 'baseline.json'), 'utf8'), '{}\n');

  for (const [side, revision, verdict] of [['baseline', baseline, 'pass'], ['candidate', candidate, 'fail']]) {
    writeFileSync(resolve(reports, `${side}.json`), JSON.stringify({
      revision, model: 'synthetic', fixtureVersion, fixtureDigest, evaluationDigest,
      rows: [{ id: 'workout-strict-time', surface: 'manual', repetition: 1, verdict,
        failures: verdict === 'fail' ? ['unexpected-workout-state'] : [] }],
    }));
  }

  const comparison = execute(job.steps.find(step => step.id === 'compare'));
  assert.equal(comparison.status, 1, comparison.stderr);
  assert.equal(readFileSync(output, 'utf8'), 'report_ready=true\n');
  assert.match(readFileSync(summary, 'utf8'), /New automated regressions found/);
  assert.match(readFileSync(resolve(reports, 'review.md'), 'utf8'), /^# Blinded evaluation/);
  assert.deepEqual(JSON.parse(readFileSync(resolve(reports, 'key.json'), 'utf8')).regressions, ['workout-strict-time/1']);

  const sameFailures = execute(job.steps.find(step => step.id === 'compare'), 'node() { return 0; }\n',
    { EVAL_CHECKS_FAILED: 'true' });

  assert.equal(sameFailures.status, 1, sameFailures.stderr);
  assert.match(readFileSync(summary, 'utf8'), /Automated checks failed on one or both revisions/);
  const uploads = job.steps.filter(step => step.uses?.startsWith('actions/upload-artifact@'));
  assert.deepEqual(uploads.map(step => step.with.name), ['model-evaluation-review', 'model-evaluation-results']);
  assert.equal(uploads[0].if, "${{ !cancelled() && !startsWith(inputs.suite, 'mcp-') && steps.compare.outputs.report_ready == 'true' }}");
  assert.equal(uploads[1].if, "${{ !cancelled() && !startsWith(inputs.suite, 'mcp-') && steps.collect.outputs.has_run_data == 'true' }}");
});

function packageTagFixture(t) {
  const directory = mkdtempSync(resolve(tmpdir(), 'qs-package-tag-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const cwd = resolve(directory, 'checkout');
  const remote = resolve(directory, 'origin.git');
  const output = resolve(directory, 'output');
  mkdirSync(cwd);

  const git = (...args) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();

  function version(value) {
    writeFileSync(resolve(cwd, 'package.json'), JSON.stringify({ name: 'tag-fixture', version: value }));
    writeFileSync(resolve(cwd, 'package-lock.json'), JSON.stringify({ version: value, packages: { '': { version: value } } }));
  }

  function commit() {
    git('add', '.');
    git('commit', '--no-gpg-sign', '-qm', 'package tag fixture');

    return git('rev-parse', 'HEAD');
  }

  function run(script) {
    writeFileSync(output, '');

    return spawnSync('bash', ['-e', '-o', 'pipefail', '-c', script], {
      cwd, encoding: 'utf8',
      env: { ...process.env, TARGET_SHA: git('rev-parse', 'HEAD'), TAG: 'v10.26.0', GITHUB_OUTPUT: output },
    });
  }

  execFileSync('git', ['init', '--bare', '-q', remote]);
  git('init', '-q');
  git('config', 'user.email', 'tests@example.invalid');
  git('config', 'user.name', 'Tag test');
  version('10.25.0');
  const previous = commit();
  git('tag', 'v10.25.0');
  version('10.26.0');
  commit();
  writeFileSync(resolve(cwd, 'retry.txt'), 'A Hosting fix does not require another version bump.\n');
  const target = commit();
  git('remote', 'add', 'origin', remote);
  git('push', '-q', 'origin', 'HEAD:refs/heads/main', 'refs/tags/v10.25.0');

  return { git, run, output, remote, previous, target };
}

test('package version tagging recovers a missing tag at the exact successfully deployed retry commit', t => {
  const { run, output, remote, previous, target } = packageTagFixture(t);
  const steps = workflow('tagPackageVersion.yml').jobs['tag-version'].steps;
  const decision = run(steps.find(step => step.id === 'release').run);
  assert.equal(decision.status, 0, decision.stderr);
  assert.match(readFileSync(output, 'utf8'), /^changed=true$/m);
  const creation = run(steps.find(step => step.name === 'Create package version tag').run);
  assert.equal(creation.status, 0, creation.stderr);
  const remoteTag = tag => execFileSync('git', ['-C', remote, 'rev-parse', tag + '^{}'], { encoding: 'utf8' }).trim();
  assert.equal(remoteTag('v10.26.0'), target);
  assert.equal(remoteTag('v10.25.0'), previous);
});

test('package version tagging preserves an existing published tag when the version is unchanged', t => {
  const { git, run, output, remote } = packageTagFixture(t);
  git('tag', '-a', 'v10.26.0', 'HEAD^', '-m', 'Existing published release');
  const published = git('rev-parse', 'v10.26.0^{}');
  git('push', '-q', 'origin', 'refs/tags/v10.26.0');
  const steps = workflow('tagPackageVersion.yml').jobs['tag-version'].steps;
  const decision = run(steps.find(step => step.id === 'release').run);
  assert.equal(decision.status, 0, decision.stderr);
  assert.match(readFileSync(output, 'utf8'), /^changed=false$/m);
  const creation = run(steps.find(step => step.name === 'Create package version tag').run);
  assert.notEqual(creation.status, 0);
  assert.match(creation.stdout + creation.stderr, /already exists at/);
  assert.equal(execFileSync('git', ['-C', remote, 'rev-parse', 'v10.26.0^{}'], { encoding: 'utf8' }).trim(), published);
});

test('package version tagging fails closed when remote tags cannot be checked', t => {
  const { git, run, output, remote } = packageTagFixture(t);
  git('remote', 'set-url', 'origin', remote + '-missing');
  const steps = workflow('tagPackageVersion.yml').jobs['tag-version'].steps;
  const result = run(steps.find(step => step.id === 'release').run);
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /Unable to inspect remote package tags/);
  assert.doesNotMatch(readFileSync(output, 'utf8'), /^changed=true$/m);
  assert.equal(git('tag', '--list', 'v10.26.0'), '');
});

test('PR Android artifacts use the demo profile and least-privilege checkout', () => {
  const android = workflow('android-demo-apk.yml');
  assert.deepEqual(Object.keys(android.on), ['pull_request']);
  assert.deepEqual(android.permissions, { contents: 'read' });

  for (const job of [android.jobs.apk, android.jobs['firebase-smoke']]) {
    const checkout = job.steps.find(step => step.uses?.startsWith('actions/checkout@'));
    assert.equal(checkout.with['persist-credentials'], false);
    assert.equal(checkout.with.ref, '${{ github.event.pull_request.head.sha }}');
  }

  const sdk = android.jobs.apk.steps.find(step => step.name === 'Install Android SDK');
  assert.ok(sdk.run.startsWith('"$ANDROID_HOME/cmdline-tools/latest/bin/sdkmanager" '));
  assert.ok(android.jobs.apk.steps.some(step => step.run === 'npm --prefix tools/android run android -- --profile demo'));
  const upload = android.jobs.apk.steps.find(step => step.uses?.startsWith('actions/upload-artifact@'));
  assert.equal(upload.with.path, androidArtifactDirectory + '/demo/');
  const angular = JSON.parse(readFileSync(resolve(root, 'angular.json'), 'utf8'));
  const hostingOutput = angular.projects['track-tools'].architect.build.options.outputPath;
  const androidFromHosting = relative(resolve(root, hostingOutput), resolve(root, androidBuildDirectory));
  assert.ok(androidFromHosting === '..' || androidFromHosting.startsWith('..' + sep),
    'Hosting builds must leave Android outputs and build locks intact');
  const smoke = android.jobs['firebase-smoke'].steps.find(step => step.run?.includes('emulators:exec'));
  assert.match(smoke.run, /--project demo-qs-mobile --config firebase\.android-demo\.json/);
  assert.match(smoke.run.trim().split('\n').at(-1), /^\s*'node tools\/android\/seed\.mjs --smoke'$/);
  assert.doesNotMatch(JSON.stringify(android), /secrets\.|id-token|--profile beta/);
});

test('Android demo credentials require a new absolute file outside Git checkouts', t => {
  const temp = mkdtempSync(resolve(tmpdir(), 'qs-android-demo-login-'));
  t.after(() => rmSync(temp, { recursive: true, force: true }));
  const checkout = resolve(temp, 'checkout');
  mkdirSync(checkout);
  writeFileSync(resolve(checkout, '.git'), 'gitdir: linked-worktree\n');
  const linkedCheckout = resolve(temp, 'linked-checkout');
  symlinkSync(checkout, linkedCheckout, 'dir');
  const linkedOutside = resolve(checkout, 'linked-outside');
  symlinkSync(temp, linkedOutside, 'dir');
  const existing = resolve(temp, 'existing');
  writeFileSync(existing, 'canary');
  const link = resolve(temp, 'dangling-link');
  symlinkSync(resolve(temp, 'missing'), link);

  const invalidPaths = [
    ['relative.txt', /requires an absolute path/],
    [resolve(checkout, 'demo-login.txt'), /outside Git checkouts/],
    [resolve(linkedCheckout, 'demo-login.txt'), /outside Git checkouts/],
    [resolve(linkedOutside, 'demo-login.txt'), /outside Git checkouts/],
    [existing, /requires a new file/],
    [link, /requires a new file/],
  ];

  for (const [file, error] of invalidPaths) {
    const result = spawnSync(process.execPath, [resolve(root, 'tools/android/seed.mjs'), '--smoke', '--login-file', file], {
      encoding: 'utf8',
      timeout: 5000,
    });

    assert.equal(result.status, 1);
    assert.match(result.stderr, error);
    assert.equal(result.stdout, '');
  }

  assert.equal(readFileSync(existing, 'utf8'), 'canary');
});

const requiredJobs = ['unit_tests', 'functions_tests', 'functions_build', 'functions_entrypoint_isolated', 'frontend_plan', 'frontend_tests', 'rules_tests', 'functions_emulators', 'delivery_plan', 'delivery_emulators'];

const resultVariables = {
  UNIT_RESULT: 'unit_tests', FUNCTIONS_RESULT: 'functions_tests', FRONTEND_RESULT: 'frontend_tests',
  FUNCTIONS_BUILD_RESULT: 'functions_build', FUNCTIONS_ENTRYPOINT_ISOLATED_RESULT: 'functions_entrypoint_isolated',
  FRONTEND_PLAN_RESULT: 'frontend_plan',
  RULES_RESULT: 'rules_tests', EMULATOR_RESULT: 'functions_emulators',
  DELIVERY_PLAN_RESULT: 'delivery_plan', DELIVERY_RESULT: 'delivery_emulators',
};

test('Firebase CI consumers install the shared pin instead of an unversioned CLI', () => {
  for (const file of ['buildAndDeployMain.yml', 'buildAndDeployBeta.yml', 'deployFunctionsManual.yml', 'deployDevelopers.yml', '_run-tests.yml']) {
    for (const [id, job] of Object.entries(workflow(file).jobs)) {
      const runs = (job.steps || []).map(step => step.run || '').join('\n');
      assert.doesNotMatch(runs, /npm install[^\n]*firebase-tools/, `${file}/${id} bypasses the shared pin`);

      if (/npm run (?:firebase --|test:functions-emulators|test:rules)/.test(runs)) {
        assert.match(runs, /npm run firebase:tools/, `${file}/${id} needs the pinned CLI`);
      }
    }
  }

  assert.ok(shared.jobs.rules_tests.steps.some(step => step.run === 'npm run test:firebase-cli'));
  const scripts = JSON.parse(readFileSync(resolve(root, 'package.json'), 'utf8')).scripts;
  assert.equal(scripts.firebase, 'node tools/firebase-cli.mjs');
  assert.equal(scripts['firebase:tools'], 'node tools/firebase-cli.mjs --install');
  assert.equal(scripts['pretest:functions-emulators'], 'npm run firebase -- --version');

  for (const name of ['firebase-hosting-beta', 'firebase-hosting-production', 'test:training-delivery', 'test:disconnect']) {
    assert.match(scripts[name], /^npm run firebase -- /, name);
  }

  assert.equal(scripts['test:rules'], 'node tools/test-rules.mjs');
  assert.deepEqual(rulesTestArgs('demo-config.json'), ['run', 'firebase', '--', 'emulators:exec', '--project', 'demo-test',
    '--config', 'demo-config.json', '--only', 'firestore,storage', 'npx vitest run --config vitest.rules.config.ts']);
  const functionsScripts = JSON.parse(readFileSync(resolve(root, 'functions/package.json'), 'utf8')).scripts;

  for (const name of ['deploy', 'logs']) {
    assert.match(functionsScripts[name], /node \.\.\/tools\/firebase-cli\.mjs /, name);
    assert.doesNotMatch(functionsScripts[name], /\bfirebase /, name);
  }

  for (const name of ['serve', 'shell']) assert.match(functionsScripts[name], /node \.\.\/tools\/local-functions\.mjs /);
  assert.ok(shared.jobs.unit_tests.steps.some(step => step.run === 'npm run test:local-secrets'));
});

test('rules verification stages the configured rules and uses isolated loopback emulator ports', t => {
  const directory = mkdtempSync(resolve(tmpdir(), 'qs-rules-config-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const ports = { firestore: 38081, storage: 39199, hub: 34450, logging: 34550 };
  const staged = JSON.parse(readFileSync(stageRulesConfig(directory, ports), 'utf8'));
  const release = JSON.parse(readFileSync(resolve(root, 'firebase.json'), 'utf8'));

  assert.deepEqual(staged.firestore, release.firestore);
  assert.equal(staged.storage.rules, release.storage.find(site => site.target === 'production').rules);

  for (const file of [staged.firestore.rules, staged.firestore.indexes, staged.storage.rules]) {
    assert.deepEqual(readFileSync(resolve(directory, file)), readFileSync(resolve(root, file)));
  }

  assert.deepEqual(staged.emulators, {
    firestore: { host: '127.0.0.1', port: ports.firestore }, storage: { host: '127.0.0.1', port: ports.storage },
    hub: { host: '127.0.0.1', port: ports.hub }, logging: { host: '127.0.0.1', port: ports.logging },
    ui: { enabled: false }, singleProjectMode: false,
  });
});

test('every check job uses the declared Functions Node runtime', () => {
  const functionsPackage = JSON.parse(readFileSync(resolve(root, 'functions/package.json'), 'utf8'));

  for (const id of requiredJobs) {
    const job = shared.jobs[id];
    const nodeSetup = job.steps.find(step => step.uses === 'actions/setup-node@v4');
    assert.equal(nodeSetup?.with['node-version'], functionsPackage.engines.node);
  }
});

test('Functions CI runs the complete suite serially and keeps runner errors fatal', () => {
  const steps = shared.jobs.functions_tests.steps;
  const functionsStep = steps.find(step => step.name === 'Install and test functions');
  const commands = functionsStep.run.split('\n').map(line => line.trim());
  assert.ok(commands.includes('npm ci'));
  assert.ok(commands.includes('npm run lint'));
  assert.ok(commands.includes('npm run test -- --no-file-parallelism'));
  assert.ok(!commands.includes('npm run build'));
  assert.ok(!commands.includes('npm run entrypoint:check:compiled'));
  assert.ok(!commands.includes('npm run mcp:contract:check:compiled'));
  assert.doesNotMatch(functionsStep.run, /dangerouslyIgnoreUnhandledErrors|passWithNoTests|\|\|\s*true/);
});

test('SDK-backed Web Push monitoring runs after Functions dependencies are installed in the same job', () => {
  const command = 'npm run test:web-push-monitoring';

  const consumers = Object.entries(shared.jobs)
    .filter(([, job]) => job.steps?.some(step => step.run === command))
    .map(([id]) => id);

  assert.deepEqual(consumers, ['functions_tests']);
  const steps = shared.jobs.functions_tests.steps;

  const installIndex = steps.findIndex(step => {
    const commands = (step.run ?? '').split('\n').map(line => line.trim());

    return commands.includes('cd functions') && commands.includes('npm ci');
  });

  const monitoringIndex = steps.findIndex(step => step.run === command);
  assert.ok(installIndex >= 0 && monitoringIndex > installIndex,
    'The real Firebase logger fixture needs Functions dependencies installed before it runs');
  assert.notEqual(steps[monitoringIndex]['continue-on-error'], true);
});

test('MCP push checks retain both complete suites with a non-interactive report and fatal runner errors', () => {
  const scripts = JSON.parse(readFileSync(resolve(root, 'package.json'), 'utf8')).scripts;
  const command = scripts['hooks:mcp:pre-push'];
  assert.ok(command.startsWith('npm --prefix functions run mcp:contract:check && npm --prefix functions test -- '));

  for (const argument of ['src/mcp/tool-output-schemas.spec.ts', 'src/mcp/server.spec.ts',
    '--maxWorkers=1', '--fileParallelism=false', '--testTimeout=15000', '--reporter=json',
    '--outputFile=../tmp/mcp-pre-push-results.json']) {
    assert.ok(command.split(' ').includes(argument), `MCP push check must retain ${argument}`);
  }

  assert.doesNotMatch(command, /dangerouslyIgnoreUnhandledErrors|passWithNoTests|testNamePattern|--retry|\|\|/);
});

test('Functions CI runs both entrypoint shards and keeps the MCP comparison revision', () => {
  const steps = shared.jobs.functions_build.steps;
  const functionsStep = steps.find(step => step.name === 'Build and verify functions');
  const commands = functionsStep.run.split('\n').map(line => line.trim());

  for (const command of ['npm ci', 'npm run build', 'npm run entrypoint:check:compiled -- --shard discovery', 'npm run mcp:contract:check:compiled']) {
    assert.ok(commands.includes(command));
  }

  assert.ok(!commands.includes('npm run test -- --no-file-parallelism'));
  const comparison = '${{ github.event.pull_request.base.sha || github.event.before }}';
  assert.equal(functionsStep.env.MCP_CONTRACT_PREVIOUS_REVISION, comparison);
  const fetch = steps.find(step => step.name === 'Fetch MCP contract comparison revision');
  assert.equal(fetch.env.MCP_CONTRACT_PREVIOUS_REVISION, comparison);
  assert.ok(steps.indexOf(fetch) < steps.indexOf(functionsStep));
  const sharedDependencies = steps.find(step => step.run === 'npm ci');
  assert.ok(sharedDependencies, 'Compiled shared sources require root dependencies');
  assert.ok(steps.indexOf(sharedDependencies) < steps.indexOf(functionsStep));
  assert.equal(steps.find(step => step.uses === 'actions/checkout@v4').with['fetch-depth'], 0);
  assert.doesNotMatch(functionsStep.run, /dangerouslyIgnoreUnhandledErrors|passWithNoTests|\|\|\s*true/);

  const isolatedSteps = shared.jobs.functions_entrypoint_isolated.steps;
  const isolated = isolatedSteps.find(step => step.name === 'Verify isolated Functions entrypoints');
  assert.deepEqual(isolated.run.trim().split('\n'), [
    'npm --prefix functions ci',
    'npm --prefix functions run build',
    'npm --prefix functions run entrypoint:check:compiled -- --shard isolated',
  ]);
  const isolatedDependencies = isolatedSteps.find(step => step.run === 'npm ci');
  assert.ok(isolatedDependencies && isolatedSteps.indexOf(isolatedDependencies) < isolatedSteps.indexOf(isolated));

  const entrypointCommands = Object.entries(shared.jobs).flatMap(([id, job]) =>
    (job.steps ?? []).flatMap(step => (step.run ?? '').split('\n')
      .filter(line => line.includes('entrypoint:check:compiled')).map(line => [id, line.trim()])));

  assert.deepEqual(entrypointCommands, [
    ['functions_build', 'npm run entrypoint:check:compiled -- --shard discovery'],
    ['functions_entrypoint_isolated', 'npm --prefix functions run entrypoint:check:compiled -- --shard isolated'],
  ]);
});

test('app CI checks discovery and runs two complete, independently isolated frontend shards', () => {
  const job = shared.jobs.frontend_tests;
  assert.equal(job.needs, 'frontend_plan');
  assert.equal(job.strategy['fail-fast'], false);
  assert.deepEqual(job.strategy.matrix, { shard: [1, 2] });
  const steps = shared.jobs.frontend_tests.steps;
  const discovery = steps.find(step => step.run === 'npm run test:frontend-config');
  assert.ok(discovery);
  const app = steps.find(step => step.name === 'Run app tests');
  assert.ok(steps.indexOf(discovery) < steps.indexOf(app));
  assert.equal(app.run, 'npm run test -- --run --shard=${{ matrix.shard }}/2 --reporter=default --reporter=json --reporter=./tools/frontend-test-timing-reporter.mjs --outputFile=tmp/frontend-shards/report/report.json');
  assert.equal(app.env.NODE_OPTIONS, '--max-old-space-size=3072');
  assert.equal(app.env.QS_FRONTEND_SHARD_PLAN, 'tmp/frontend-shards/plan.json');
  assert.equal(app.env.QS_FRONTEND_TIMING_REPORT, 'tmp/frontend-shards/report/timing.json');
  const plan = steps.find(step => step.uses === 'actions/download-artifact@v4');
  assert.equal(plan.with.name, 'frontend-shard-plan');
  assert.equal(plan.with.path, 'tmp/frontend-shards');
  assert.ok(steps.indexOf(plan) < steps.indexOf(app));
  const upload = steps.find(step => step.uses === 'actions/upload-artifact@v4');
  assert.equal(upload.with.name, 'frontend-report-${{ matrix.shard }}');
  assert.equal(upload.with['if-no-files-found'], 'error');
});

test('all frontend runners share one discovered plan and only a fully verified gate saves timings', () => {
  const plan = shared.jobs.frontend_plan.steps;
  assert.ok(plan.some(step => step.run === 'npm run test:frontend-config'));
  assert.ok(plan.some(step => step.run === 'npm run test:frontend-shards'));
  assert.ok(plan.some(step => step.run === 'node tools/frontend-test-shard-cli.mjs plan tmp/frontend-timings/history.json tmp/frontend-shards/plan.json'));
  const upload = plan.find(step => step.uses === 'actions/upload-artifact@v4');
  assert.equal(upload.with.name, 'frontend-shard-plan');
  assert.equal(upload.with['if-no-files-found'], 'error');
  const restore = plan.find(step => step.uses === 'actions/cache/restore@v4');
  const gate = shared.jobs.run_tests.steps;
  const merge = gate.find(step => step.name === 'Require complete frontend shard reports');
  const save = gate.find(step => step.uses === 'actions/cache/save@v4');
  assert.equal(merge.run, 'node tools/frontend-test-shard-cli.mjs merge tmp/frontend-shards/plan.json tmp/frontend-shards/reports tmp/frontend-timings/history.json');
  assert.ok(gate.indexOf(merge) < gate.indexOf(save));
  assert.equal(save.with.key, restore.with.key);
  assert.equal(save.with.path, restore.with.path);
  assert.ok(restore.with['restore-keys'].endsWith('-\n'));
  const reports = gate.find(step => step.with?.pattern === 'frontend-report-*');
  assert.equal(reports.with['merge-multiple'], undefined, 'Keep reports separate to reject missing/duplicate files');
  assert.ok(!gate.some(step => step.run === 'npm ci'), 'Report validation must use Node built-ins');
});

test('frontend policy is mandatory before planning and compares the complete feature branch', () => {
  const steps = shared.jobs.frontend_plan.steps;
  assert.equal(steps.find(step => step.uses === 'actions/checkout@v4').with['fetch-depth'], 0);
  const guards = steps.find(step => step.run === 'npm run test:frontend-policy-guards');
  const policy = steps.find(step => step.run === 'npm run test:frontend-policy');
  const plan = steps.find(step => step.name === 'Plan balanced frontend shards');
  assert(guards && policy && plan);
  assert(steps.indexOf(guards) < steps.indexOf(policy));
  assert(steps.indexOf(policy) < steps.indexOf(plan));
  assert.equal(policy.env.QS_FRONTEND_TEST_POLICY_BASE,
    "${{ github.event.pull_request.base.sha || ((github.ref == 'refs/heads/develop' || github.ref == 'refs/heads/main') && github.event.before) || 'origin/develop' }}");
  assert.equal(policy['continue-on-error'], undefined);
  assert.equal(policy.if, undefined);
  const expression = policy.env.QS_FRONTEND_TEST_POLICY_BASE;
  assert.equal(evaluate(expression, { event: { pull_request: { base: { sha: 'pr-base' } } } }), 'pr-base');
  const noPR = { pull_request: { base: { sha: '' } } };
  assert.equal(evaluate(expression, { event: { ...noPR, before: 'last-push' }, ref: 'refs/heads/codex/example' }), 'origin/develop');

  for (const branch of ['develop', 'main']) {
    assert.equal(evaluate(expression, { event: { ...noPR, before: 'last-push' }, ref: `refs/heads/${branch}` }), 'last-push');
  }

  assert.equal(evaluate(expression, { event: noPR, ref: 'refs/heads/develop' }), 'origin/develop');
});

test('delivery runners share one plan, isolated emulators and strict reports before either timing cache is saved', () => {
  const planner = shared.jobs.delivery_plan;
  assert.equal(planner.needs, undefined);
  assert.ok(!planner.steps.some(step => /npm ci|firebase emulators/.test(step.run || '')));
  assert.ok(planner.steps.some(step => step.run === 'npm run test:delivery-shards'));
  assert.ok(planner.steps.some(step => step.run === 'node tools/delivery-test-shard-cli.mjs plan tmp/delivery-timings/history.json tmp/delivery-shards/plan.json'));
  const uploadPlan = planner.steps.find(step => step.uses === 'actions/upload-artifact@v4');
  assert.equal(uploadPlan.with.name, 'delivery-shard-plan');
  assert.equal(uploadPlan.with['if-no-files-found'], 'error');
  const restore = planner.steps.find(step => step.uses === 'actions/cache/restore@v4');

  for (const file of ['functions/vitest.emulators.config.ts', 'tools/functions-emulator-suites.mjs']) {
    assert.ok(restore.with.key.includes(`'${file}'`), `Delivery timings must track ${file}`);
  }

  assert.ok(restore.with['restore-keys'].endsWith('-\n'));
  const job = shared.jobs.delivery_emulators;
  assert.equal(job.needs, 'delivery_plan');
  assert.equal(job.strategy['fail-fast'], false);
  assert.deepEqual(job.strategy.matrix, { shard: [1, 2] });
  assert.equal(job['timeout-minutes'], 25);
  assert.ok(job.steps.some(step => step.uses === 'actions/setup-java@v4' && step.with['java-version'] === '21'));
  const download = job.steps.find(step => step.uses === 'actions/download-artifact@v4');
  assert.equal(download.with.name, 'delivery-shard-plan');
  assert.equal(download.with.path, 'tmp/delivery-shards');
  const run = job.steps.find(step => step.name === 'Run isolated delivery emulator tests');
  assert.equal(run.run, 'npm run test:functions-emulators -- delivery --plan tmp/delivery-shards/plan.json --shard ${{ matrix.shard }} --output tmp/delivery-shards/report');
  assert.ok(job.steps.indexOf(download) < job.steps.indexOf(run));
  const upload = job.steps.find(step => step.uses === 'actions/upload-artifact@v4');
  assert.equal(upload.with.name, 'delivery-report-${{ matrix.shard }}');
  assert.equal(upload.with.path, 'tmp/delivery-shards/report');
  assert.equal(upload.with['if-no-files-found'], 'error');
  assert.deepEqual(shared.jobs.functions_emulators.strategy.matrix.group, ['lifecycle', 'completion', 'mcp-data']);
  const gate = shared.jobs.run_tests.steps;
  const merge = gate.find(step => step.name === 'Require complete delivery shard reports');
  assert.equal(merge.run, 'node tools/delivery-test-shard-cli.mjs merge tmp/delivery-shards/plan.json tmp/delivery-shards/reports tmp/delivery-timings/history.json');
  const reportDownload = gate.find(step => step.with?.pattern === 'delivery-report-*');
  assert.equal(reportDownload.with['merge-multiple'], undefined);
  assert.ok(gate.indexOf(reportDownload) < gate.indexOf(merge));

  for (const save of gate.filter(step => step.uses === 'actions/cache/save@v4')) {
    assert.ok(gate.indexOf(merge) < gate.indexOf(save), 'All required reports must pass before publishing timings');
  }

  const save = gate.find(step => step.name === 'Save successful delivery timings');
  assert.equal(save.with.key, restore.with.key);
  assert.equal(save.with.path, restore.with.path);
});

test('independent jobs retain every validation and Rules check without weakening failures', () => {
  assert.deepEqual(Object.keys(shared.jobs).sort(), [...requiredJobs, 'run_tests'].sort());

  for (const id of requiredJobs) {
    const job = shared.jobs[id];
    assert.equal(job.needs, { frontend_tests: 'frontend_plan', delivery_emulators: 'delivery_plan' }[id], `${id} has unexpected dependencies`);
    assert.equal(job.if, undefined, `${id} must run for every test invocation`);
    assert.equal(job['continue-on-error'] ?? false, false);
    assert.ok(job.steps.every(step => !step.if && !step['continue-on-error']));

    if (id !== 'delivery_plan') assert.ok(job.steps.some(step => step.run?.split('\n').includes('npm ci')));
  }

  const validationCommands = ['credentials:test', 'test:emulator-coverage', 'test:delivery-shards', 'test:workflows', 'test:agent-docs',
    'test:training-monitoring', 'test:import-monitoring', 'test:health-sleep-monitoring',
    'test:activity-delivery-monitoring', 'test:route-monitoring', 'plugin:tools', 'plugin:validate', 'lint', 'lint:anti-slop'];

  const runs = shared.jobs.unit_tests.steps.flatMap(step => step.run?.split('\n').map(line => line.trim()) ?? []);

  for (const command of validationCommands) assert.ok(runs.includes(`npm run ${command}`), command);
  assert.doesNotMatch(JSON.stringify(shared), /workflow-evaluation\.yml|WORKFLOW_EVAL_CODEX_API_KEY/);
  assert.ok(runs.includes('npm --prefix tools/quantified-self-plugin test'));
  assert.ok(runs.includes('git diff --exit-code'));
  const credentials = shared.jobs.unit_tests.steps.find(step => step.uses?.startsWith('gitleaks/gitleaks-action@'));
  assert.ok(credentials);
  assert.equal(credentials.env.GITLEAKS_ENABLE_COMMENTS, 'false');
  assert.equal(credentials.env.GITLEAKS_ENABLE_UPLOAD_ARTIFACT, 'false');
  assert.equal(shared.jobs.unit_tests.steps.find(step => step.uses === 'actions/checkout@v4').with['fetch-depth'], 0);
  const rules = shared.jobs.rules_tests.steps;
  assert.ok(rules.some(step => step.uses === 'actions/setup-java@v4' && step.with['java-version'] === '21'));
  assert.ok(rules.some(step => step.run === 'npm run firebase:tools'));
  assert.ok(rules.some(step => step.run === 'npm run test:rules'));

  for (const command of ['npm run test:rules', 'npm run lint']) {
    const owners = requiredJobs.filter(id => shared.jobs[id].steps.some(step => step.run === command));
    assert.equal(owners.length, 1, `${command} must run exactly once`);
  }
});

test('required Testing runs offline guidance coverage without a live evaluation or receipt', () => {
  const steps = shared.jobs.unit_tests.steps;
  const coverage = steps.filter(step => step.run?.includes('tools/workflow-eval/'));
  assert.equal(coverage.length, 1);
  assert.equal(coverage[0].run, 'node tools/workflow-eval/gate.mjs ci');
  assert.deepEqual(coverage[0].env, { GH_TOKEN: '${{ secrets.GITHUB_TOKEN }}' });
  assert.equal(shared.jobs.unit_tests.environment, undefined);
  assert.ok(steps.findIndex(step => step.uses === 'actions/setup-node@v4') < steps.indexOf(coverage[0]));
  assert.ok(steps.indexOf(coverage[0]) < steps.findIndex(step => step.run === 'npm ci'));
});

// The job expressions use only equality, boolean operators and literals;
// evaluate their actual YAML values rather than a second implementation of them.
function evaluate(expression, github, extraContext = {}) {
  const body = expression.match(/^\$\{\{\s*([\s\S]*?)\s*\}\}$/)?.[1];
  assert.ok(body, 'Explicit GitHub expression required');

  return runInNewContext(body.replaceAll(' == ', ' === ').replaceAll(' != ', ' !== '),
    { github, ...extraContext }, { timeout: 100 });
}

function context(event, fork = false, branch = 'codex/change') {
  const repository = 'owner/project';

  return { event_name: event, repository,
    ...(event === 'pull_request' ? { event: { pull_request: {
      head: { repo: { full_name: fork ? 'contributor/project' : repository }, ref: branch },
    } } } : {}),
  };
}

test('Testing retains push coverage and routes potential version bumps to the PR', () => {
  assert.deepEqual(testing.on.pull_request.types, ['opened', 'synchronize', 'reopened', 'edited']);
  assert.equal(testing.on.pull_request.branches, undefined);
  assert.deepEqual(testing.on.push['branches-ignore'], ['develop', 'main']);
  assert.equal(testing.on.pull_request_target, undefined);
  assert.equal(testing.jobs.classify.uses, './.github/workflows/_classify-version-change.yml');
  assert.equal(testing.jobs['run-tests'].uses, './.github/workflows/_run-tests.yml');
  assert.equal(testing.jobs['validate-version'].uses, './.github/workflows/_validate-version-only.yml');
  assert.deepEqual(Object.keys(testing.jobs), ['classify', 'run-tests', 'validate-version']);
});

test('only the selected test gate can publish the protected check name', () => {
  const jobs = [testing.jobs['run-tests'], testing.jobs['validate-version']];
  const github = context('pull_request');

  function check(route, result, expected) {
    const extra = { always: () => true, needs: { classify: { result, outputs: { route } } } };

    for (const [index, job] of jobs.entries()) {
      assert.deepEqual(job.needs, 'classify');
      assert.equal(evaluate(job.if, github, extra), index === expected);
      assert.equal(evaluate(job.name, github, extra) === 'run-tests', index === expected);
    }
  }

  check('full', 'success', 0);
  check('version', 'success', 1);
  check('covered', 'success', -1);
  check('', 'success', 0);

  for (const result of ['failure', 'cancelled', 'skipped']) check('version', result, 0);
  const validator = workflow('_validate-version-only.yml');
  assert.deepEqual(Object.keys(validator.jobs), ['run_tests']);
  assert.ok(validator.jobs.run_tests.steps.some(step => step.run === 'node tools/version-only-ci.mjs --require-version-only'));
  const credentials = step => step.uses?.startsWith('gitleaks/gitleaks-action@');
  assert.deepEqual(validator.jobs.run_tests.steps.find(credentials), shared.jobs.unit_tests.steps.find(credentials));
  assert.ok(validator.jobs.run_tests.steps.every(step => !step['continue-on-error'] && !step.if));
});

test('the actual Git diff permits only consistent root release versions and routes mixed PRs to full tests', t => {
  const directory = mkdtempSync(resolve(tmpdir(), 'qs-version-only-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const git = (...args) => execFileSync('git', args, { cwd: directory, encoding: 'utf8' }).trim();
  git('init', '-q');
  git('config', 'user.name', 'Synthetic fixture');
  git('config', 'user.email', 'fixture@example.invalid');
  git('config', 'commit.gpgsign', 'false');

  function manifests(version, dependency = '1.0.0', lockVersion = version) {
    writeFileSync(resolve(directory, 'package.json'), JSON.stringify({ name: 'fixture', version, dependencies: { dependency } }, null, 2) + '\n');
    writeFileSync(resolve(directory, 'package-lock.json'), JSON.stringify({ name: 'fixture', version: lockVersion,
      packages: { '': { name: 'fixture', version: lockVersion, dependencies: { dependency } }, 'node_modules/dependency': { version: dependency } } }, null, 2) + '\n');
  }

  function commit(message) {
    git('add', '.');
    git('commit', '-qm', message);

    return git('rev-parse', 'HEAD');
  }

  manifests('10.28.1');
  writeFileSync(resolve(directory, 'code.js'), 'export const value = 1;\n');
  const base = commit('base');

  function candidate(version, dependency, lockVersion, extra) {
    git('checkout', '-q', '--detach', base);
    manifests(version, dependency, lockVersion);
    extra?.();

    return commit('candidate');
  }

  function prResult(head, prBase = base, fork = false, action = 'opened', changes) {
    const merge = git('commit-tree', git('rev-parse', `${head}^{tree}`), '-p', prBase, '-p', head, '-m', 'Synthetic merge ref');

    const event = { action, changes, pull_request: { head: { sha: head, repo: { full_name: fork ? 'fork/project' : 'owner/project' } },
      base: { sha: prBase, repo: { full_name: 'owner/project' } } } };

    return classify(directory, 'pull_request', event, merge);
  }

  const bump = candidate('10.29.0');
  assert.equal(isVersionOnly(directory, base, bump), true);
  assert.deepEqual(classify(directory, 'push', {}, bump), { candidate: true, version_only: false, route: 'covered' });
  const expected = { candidate: true, version_only: true, route: 'version' };
  assert.deepEqual(prResult(bump), expected);
  assert.deepEqual(prResult(bump, base, true), expected);
  assert.deepEqual(prResult(bump, base, false, 'edited', { base: { ref: { from: 'main' } } }), expected);
  assert.deepEqual(prResult(bump, base, false, 'edited', {}), { ...expected, route: 'covered' });
  const dependency = candidate('10.29.0', '2.0.0');
  const mismatch = candidate('10.29.0', undefined, '10.29.1');
  const downgrade = candidate('10.27.0');
  const invalid = candidate('10.029.0');
  const extra = candidate('10.29.0', undefined, undefined, () => writeFileSync(resolve(directory, 'code.js'), 'export const value = 2;\n'));

  const formatting = candidate('10.29.0', undefined, undefined, () => {
    const file = resolve(directory, 'package.json');
    writeFileSync(file, readFileSync(file, 'utf8') + '\n');
  });

  for (const head of [dependency, mismatch, downgrade, invalid, extra, formatting]) {
    assert.equal(isVersionOnly(directory, base, head), false);
    assert.deepEqual(classify(directory, 'push', {}, head), { candidate: false, version_only: false, route: 'full' });
    assert.equal(prResult(head).route, 'covered');
    assert.deepEqual(prResult(head, base, true), { candidate: false, version_only: false, route: 'full' });
  }

  git('checkout', '-q', '--detach', base);
  writeFileSync(resolve(directory, 'code.js'), 'export const value = 3;\n');
  const code = commit('code');
  manifests('10.29.0');
  const mixed = commit('bump after code');
  assert.equal(isVersionOnly(directory, code, mixed), true);
  assert.deepEqual(classify(directory, 'push', {}, mixed), { candidate: true, version_only: false, route: 'covered' });
  assert.deepEqual(prResult(mixed), { candidate: true, version_only: false, route: 'full' });
  const beforeRetarget = prResult(mixed, code);
  assert.deepEqual(beforeRetarget, expected);
  const changes = { base: { ref: { from: 'main' } } };
  const afterRetarget = prResult(mixed, base, false, 'edited', changes);
  assert.deepEqual(afterRetarget, { candidate: true, version_only: false, route: 'full' });

  for (const [file, ids] of [['hosting-build-check.yml', ['build']], ['android-demo-apk.yml', ['apk', 'firebase-smoke']]]) {
    const config = workflow(file);
    const priorGithub = context('pull_request');
    const editedGithub = context('pull_request');
    editedGithub.event.action = 'edited';
    editedGithub.event.changes = changes;
    assert.ok(config.on.pull_request.types.includes('edited'));
    assert.ok(evaluate(config.jobs.classify.if, editedGithub));

    for (const id of ids) {
      const job = config.jobs[id];
      const before = { always: () => true, needs: { classify: { result: 'success', outputs: { version_only: String(beforeRetarget.version_only) } } } };
      const after = { always: () => true, needs: { classify: { result: 'success', outputs: { version_only: String(afterRetarget.version_only) } } } };
      assert.equal(evaluate(job.if, priorGithub, before), false);
      assert.equal(evaluate(job.if, editedGithub, after), true);
    }
  }

  assert.throws(() => isVersionOnly(directory, 'a'.repeat(40), bump));
});

test('ancillary PR workloads only skip after a successful exact diff classification', () => {
  for (const [file, ids] of [['hosting-build-check.yml', ['build']], ['android-demo-apk.yml', ['apk', 'firebase-smoke']]]) {
    const config = workflow(file);
    assert.equal(config.jobs.classify.uses, './.github/workflows/_classify-version-change.yml');
    assert.deepEqual(config.on.pull_request.types, ['opened', 'synchronize', 'reopened', 'edited']);
    const metadata = context('pull_request');
    metadata.event.action = 'edited';
    metadata.event.changes = { title: { from: 'Previous title' } };
    assert.ok(!evaluate(config.jobs.classify.if, metadata));
    const suffix = config.concurrency.group.match(/\$\{\{ github\.event\.action.*?\}\}/)?.[0];
    assert.ok(suffix, 'Metadata edits must use an independent concurrency group');
    assert.equal(evaluate(suffix, metadata), '-metadata');
    assert.equal(evaluate(suffix, context('pull_request')), '');

    for (const id of ids) {
      const job = config.jobs[id];
      assert.equal(job.needs, 'classify');

      for (const [result, versionOnly, run] of [['success', 'true', false], ['success', 'false', true], ['failure', 'true', true], ['cancelled', '', true]]) {
        const extra = { always: () => true, needs: { classify: { result, outputs: { version_only: versionOnly } } } };
        assert.equal(evaluate(job.if, context('pull_request'), extra), run);
        assert.ok(!evaluate(job.if, metadata, extra));
      }
    }
  }
});

test('fork tests are read-only, use the PR merge ref and do not inherit deployment secrets', () => {
  assert.deepEqual(testing.permissions, { contents: 'read', 'pull-requests': 'read' });
  assert.deepEqual(shared.permissions, { contents: 'read', 'pull-requests': 'read' });
  assert.equal(testing.jobs['run-tests'].secrets, undefined);
  assert.equal(testing.jobs['run-tests'].with, undefined);

  for (const id of requiredJobs) {
    const job = shared.jobs[id];
    const checkout = job.steps.find(step => step.uses === 'actions/checkout@v4');
    assert.equal(checkout.with.ref, '${{ inputs.ref || github.sha }}');
    assert.equal(job.permissions, undefined);
    assert.equal(job.environment, undefined);
    assert.ok(job.steps.every(step => !/google-github-actions\/auth|firebase(?: --)? deploy/.test(step.uses || step.run || '')));
  }
});

test('the existing required check aggregates every real test job and rejects skips/cancellation', () => {
  const gate = shared.jobs.run_tests;
  assert.deepEqual(gate.needs, requiredJobs);
  assert.equal(gate.if, '${{ always() }}');
  assert.equal(gate.name, undefined); // The job id keeps the required run_tests name.
  assert.equal(gate['continue-on-error'] ?? false, false);
  assert.ok(gate.steps.every(step => !step.if && !step['continue-on-error']));
  assert.ok(shared.jobs.unit_tests.steps.some(step => step.run === 'npm run test:workflows'));
  const step = gate.steps[0];
  assert.deepEqual(step.env, Object.fromEntries(Object.entries(resultVariables)
    .map(([variable, job]) => [variable, '${{ needs.' + job + '.result }}'])));
  const success = Object.fromEntries(Object.keys(resultVariables).map(variable => [variable, 'success']));

  function status(results) {
    const result = spawnSync('bash', ['-e', '-o', 'pipefail', '-c', step.run], {
      encoding: 'utf8', env: { PATH: process.env.PATH, ...results },
    });

    assert.equal(result.error, undefined);

    return result.status;
  }

  assert.equal(status(success), 0);

  for (const bad of ['failure', 'cancelled', 'skipped', '', 'unknown']) {
    for (const variable of Object.keys(resultVariables)) {
      assert.equal(status({ ...success, [variable]: bad }), 1, `${variable}=${bad}`);
    }

    assert.equal(status(Object.fromEntries(Object.keys(resultVariables).map(variable => [variable, bad]))), 1);
  }

  for (const variable of Object.keys(resultVariables)) {
    const missing = { ...success };
    delete missing[variable];
    assert.equal(status(missing), 1, `${variable} missing`);
  }
});

test('beta and main remain push-only and all deployments depend on the reusable test gate', () => {
  const callers = { 'buildAndDeployBeta.yml': 'run-tests', 'buildAndDeployMain.yml': 'test',
    'deployFunctionsManual.yml': 'test', 'deployDevelopers.yml': 'test' };

  for (const [file, jobId] of Object.entries(callers)) {
    const caller = workflow(file);
    assert.equal(caller.jobs[jobId].uses, './.github/workflows/_run-tests.yml');
    assert.ok([caller.jobs.deploy.needs].flat().includes(jobId));
  }

  assert.deepEqual(workflow('buildAndDeployBeta.yml').on.push.branches, ['develop']);
  assert.deepEqual(workflow('buildAndDeployMain.yml').on.push.branches, ['main']);
  assert.equal(workflow('buildAndDeployBeta.yml').on.pull_request, undefined);
  assert.equal(workflow('buildAndDeployMain.yml').on.pull_request, undefined);
});

test('anti-slop checks the whole feature branch and always includes the portal', () => {
  const steps = shared.jobs.unit_tests.steps;
  const lint = steps.find(step => step.run === 'npm run lint:anti-slop');
  const policy = shared.jobs.frontend_plan.steps.find(step => step.run === 'npm run test:frontend-policy');
  assert.equal(lint.env.QS_ANTI_SLOP_BASE, policy.env.QS_FRONTEND_TEST_POLICY_BASE);
  assert.equal(steps.find(step => step.uses === 'actions/checkout@v4').with['fetch-depth'], 0);

  const selection = spawnSync('npm', ['run', '--silent', 'lint:anti-slop', '--', '--base', 'HEAD', '--debug=files'], {
    cwd: root, encoding: 'utf8',
  });

  assert.equal(selection.status, 0, selection.stderr);
  const files = selection.stdout.trim().split(/\r?\n/).map(file => file.replaceAll('\\', '/'));
  assert.ok(files.includes('developers/playground.js'));
  assert.ok(files.includes('tools/developers.test.mjs'));
  assert.ok(!files.includes('developers/assets/echarts.min.js'));
});

test('developer portal deploys only its static site from a tested main commit', () => {
  const portal = workflow('deployDevelopers.yml');
  assert.deepEqual(Object.keys(portal.on).sort(), ['push', 'workflow_dispatch']);
  assert.deepEqual(portal.on.push, {
    branches: ['main'], paths: ['developers/**', 'firebase.developers.json', 'tools/build-developers.mjs'],
  });
  assert.equal(portal.jobs.test.if, "github.ref == 'refs/heads/main'");
  const deploy = portal.jobs.deploy;
  assert.equal(deploy.environment, 'production-hosting');
  const commands = deploy.steps.flatMap(step => step.run ? [step.run] : []);
  assert.deepEqual(commands, [
    'npm ci --ignore-scripts --no-audit --no-fund',
    'npm run build:developers',
    'npm run firebase:tools',
    'npm run firebase -- deploy --project quantified-self-io --config firebase.developers.json --only hosting:developers',
  ]);

  const config = JSON.parse(readFileSync(resolve(root, 'firebase.developers.json'), 'utf8'));
  const targets = JSON.parse(readFileSync(resolve(root, '.firebaserc'), 'utf8')).targets['quantified-self-io'].hosting;
  assert.deepEqual(Object.keys(config), ['hosting']);
  assert.equal(config.hosting.target, 'developers');
  assert.equal(config.hosting.public, 'dist/developers');
  assert.equal(config.hosting.cleanUrls, true);
  assert.equal(config.hosting.trailingSlash, false);
  assert.equal(config.hosting.rewrites, undefined);
  assert.deepEqual(targets.developers, ['quantified-self-io-developers']);
  assert.ok(![...targets.production, ...targets.beta].includes(targets.developers[0]));
});

test('provider webhooks have a dedicated manual Hosting target and exact current-region rewrites', () => {
  const config = JSON.parse(readFileSync(resolve(root, 'firebase.webhooks.json'), 'utf8'));
  const appConfig = JSON.parse(readFileSync(resolve(root, 'firebase.json'), 'utf8'));
  const targets = JSON.parse(readFileSync(resolve(root, '.firebaserc'), 'utf8')).targets['quantified-self-io'].hosting;

  const protectedGarminFunctions = [
    'insertGarminAPIActivityFileToQueue',
    'receiveGarminAPIHealthData',
    'deauthorizeGarminAPIUsers',
    'receiveGarminAPIUserPermissions',
  ];

  const routes = {
    '/suunto/workouts': 'insertSuuntoAppActivityToQueue',
    '/suunto/routes': 'insertSuuntoAppRouteToQueue',
    '/suunto/health': 'receiveSuunto247Data',
    '/coros/workouts': 'insertCOROSAPIWorkoutDataToQueue',
    '/wahoo/activities': 'wahooAPIWebhook',
    '/google-health/exercise': 'googleHealthAPIWebhook',
  };

  assert.deepEqual(Object.keys(config), ['hosting']);
  assert.equal(config.hosting.target, 'webhooks');
  assert.equal(config.hosting.public, 'webhooks');
  assert.deepEqual(targets.webhooks, ['quantified-self-io-webhooks']);
  assert.equal(appConfig.hosting.some(site => site.target === 'webhooks'), false);
  assert.ok(![...targets.production, ...targets.beta, ...targets.developers].includes(targets.webhooks[0]));
  assert.deepEqual(readdirSync(resolve(root, config.hosting.public)), ['404.html']);
  assert.equal(config.hosting.redirects, undefined);
  assert.deepEqual(config.hosting.rewrites, [
    ...protectedGarminFunctions.map(functionId => ({
      regex: `^/${functionId}/[a-f0-9]{64}/API$`,
      function: { functionId, region: 'europe-west3' },
    })),
    ...Object.entries(routes).map(([source, functionId]) => ({
      source,
      function: { functionId, region: 'europe-west3' },
    })),
  ]);
  assert.deepEqual(config.hosting.headers, [{
    source: '**',
    headers: [
      { key: 'Cache-Control', value: 'no-store' },
      { key: 'X-Robots-Tag', value: 'noindex, nofollow' },
      { key: 'X-Content-Type-Options', value: 'nosniff' },
    ],
  }]);

  for (const file of readdirSync(resolve(root, '.github/workflows')).filter(file => /\.ya?ml$/.test(file))) {
    const source = readFileSync(resolve(root, '.github/workflows', file), 'utf8');

    if (source.includes('hosting:webhooks')) {
      assert.deepEqual(Object.keys(workflow(file).on), ['workflow_dispatch'], `${file} must deploy the webhook site manually`);
    }
  }
});

test('GitHub releases have no automatic workflow trigger', () => {
  for (const file of readdirSync(resolve(root, '.github/workflows')).filter(file => /\.ya?ml$/.test(file))) {
    const triggers = workflow(file).on;

    const events = typeof triggers === 'string' ? [triggers]
      : Array.isArray(triggers) ? triggers : Object.keys(triggers);

    assert.ok(!events.includes('release'), `${file} must not run when a GitHub release is published`);
  }
});

test('CodeQL keeps branch baselines, fork/feature PR coverage and its scheduled scan', () => {
  const codeql = workflow('codeql-analysis.yml');
  assert.deepEqual(codeql.on.push.branches, ['main', 'develop', 'feature/**']);
  assert.deepEqual(codeql.on.pull_request.branches, ['main', 'develop']);
  assert.deepEqual(codeql.on.pull_request.types, ['opened', 'synchronize', 'reopened', 'ready_for_review', 'edited']);
  assert.deepEqual(codeql.on.schedule, [{ cron: '0 23 * * 6' }]);
  assert.equal(codeql.on.pull_request_target, undefined);
  assert.deepEqual(Object.keys(codeql.jobs), ['classify', 'scan_route', 'analyze']);
  assert.equal(codeql.jobs.classify.uses, './.github/workflows/_classify-version-change.yml');
  assert.equal(codeql.jobs.scan_route.needs, 'classify');
  const metadata = context('pull_request');
  metadata.event.action = 'edited';
  metadata.event.changes = { body: { from: 'Previous description' } };
  const retarget = context('pull_request');
  retarget.event.action = 'edited';
  retarget.event.changes = { base: { ref: { from: 'develop' } } };
  const extra = { always: () => true };
  assert.ok(!evaluate(codeql.jobs.classify.if, metadata));
  assert.ok(!evaluate(codeql.jobs.scan_route.if, metadata, extra));
  assert.ok(evaluate(codeql.jobs.classify.if, retarget));
  assert.ok(evaluate(codeql.jobs.scan_route.if, retarget, extra));
  const route = codeql.jobs.scan_route;
  assert.deepEqual(route.permissions, {});
  assert.deepEqual(route.outputs, { scan: '${{ steps.route.outputs.scan }}' });
  assert.equal(route.steps.length, 1);
  assert.equal(route.steps[0].id, 'route');
  assert.deepEqual(route.steps[0].env, {
    EVENT_NAME: '${{ github.event_name }}',
    HEAD_REPOSITORY: '${{ github.event.pull_request.head.repo.full_name }}',
    REPOSITORY: '${{ github.repository }}',
    HEAD_BRANCH: '${{ github.event.pull_request.head.ref }}',
    CLASSIFICATION_RESULT: '${{ needs.classify.result }}',
    VERSION_ONLY: '${{ needs.classify.outputs.version_only }}',
    VERSION_CANDIDATE: '${{ needs.classify.outputs.candidate }}',
  });
  const job = codeql.jobs.analyze;
  assert.equal(job.needs, 'scan_route');
  // Skipped jobs may display expressions literally; keep the title static.
  assert.equal(job.name, 'Analyze');
  assert.deepEqual(job.permissions, { actions: 'read', contents: 'read', 'security-events': 'write' });
  assert.deepEqual(job.strategy.matrix.language, ['javascript']);
  const checkout = job.steps.find(step => step.uses === 'actions/checkout@v4');
  assert.equal(checkout.with?.ref, undefined); // PR-only scans retain the default merge ref.
  assert.ok(job.steps.some(step => step.uses === 'github/codeql-action/analyze@v3'));
});

test('CodeQL skips only PR duplicates whose own repository branch is push-scanned', t => {
  const codeql = workflow('codeql-analysis.yml');
  const job = codeql.jobs.analyze;
  // GitHub uses a regular output file. /dev/stdout cannot reopen Node's
  // spawnSync pipe on Linux, even though the same test succeeds on macOS.
  const outputDirectory = mkdtempSync(resolve(tmpdir(), 'qs-codeql-routing-'));
  t.after(() => rmSync(outputDirectory, { recursive: true, force: true }));
  let outputNumber = 0;

  function decision(event, fork = false, branch, versionOnly = 'false', candidate = 'false', classification = 'success') {
    const github = context(event, fork, branch);
    const head = github.event?.pull_request.head;
    const outputFile = resolve(outputDirectory, `output-${outputNumber++}`);

    const result = spawnSync('bash', ['-e', '-o', 'pipefail', '-c', codeql.jobs.scan_route.steps[0].run], {
      encoding: 'utf8', env: { PATH: process.env.PATH, EVENT_NAME: github.event_name,
        HEAD_REPOSITORY: head?.repo.full_name || '', REPOSITORY: github.repository,
        HEAD_BRANCH: head?.ref || '', GITHUB_OUTPUT: outputFile, CLASSIFICATION_RESULT: classification,
        VERSION_ONLY: versionOnly, VERSION_CANDIDATE: candidate },
    });

    assert.equal(result.status, 0, result.stderr);
    const scan = readFileSync(outputFile, 'utf8').match(/^scan=(true|false)\n$/)?.[1];
    assert.ok(scan, 'The actual routing script must emit one valid scan output');
    const extraContext = { needs: { scan_route: { outputs: { scan } } } };

    return evaluate(job.if, github, extraContext);
  }

  for (const branch of ['main', 'develop', 'feature/change', 'feature/nested/change']) {
    assert.equal(decision('push', false, branch), true);
    assert.equal(decision('pull_request', false, branch), false);
    assert.equal(decision('pull_request', true, branch), true);
  }

  for (const branch of ['codex/change', 'fix/change', 'feature-not-covered/change', 'release/change',
    'Main', 'Develop', 'Feature/change']) {
    for (const fork of [false, true]) {
      assert.equal(decision('pull_request', fork, branch), true);
    }
  }

  assert.equal(decision('schedule'), true);
  assert.equal(decision('push', false, 'feature/bump', 'false', 'true'), false);
  assert.equal(decision('pull_request', false, 'feature/bump', 'false', 'true'), true);
  assert.equal(decision('pull_request', false, 'codex/bump', 'true', 'true'), false);
  assert.equal(decision('pull_request', true, 'codex/bump', 'true', 'true'), false);
  assert.equal(decision('pull_request', false, 'feature/bump', 'true', 'true', 'failure'), true);
});
