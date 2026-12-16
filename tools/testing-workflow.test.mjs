import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, relative, resolve, sep } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { runInNewContext } from 'node:vm';
import { load } from 'js-yaml';
import { androidArtifactDirectory, androidBuildDirectory } from './android/android-device.mjs';
import { hostedAndroidVersionCode } from './android/android-release.mjs';
import { stageBetaApk } from './android/stage-beta-apk.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const workflow = file => load(readFileSync(resolve(root, '.github/workflows', file), 'utf8'));
const testing = workflow('testing.yaml');
const shared = workflow('_run-tests.yml');

test('PR Android artifacts use the demo profile and least-privilege checkout', () => {
  const android = workflow('android-demo-apk.yml');
  assert.deepEqual(Object.keys(android.on), ['pull_request']);
  assert.deepEqual(android.permissions, { contents: 'read' });
  for (const job of Object.values(android.jobs)) {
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

test('hosted Android beta signs only after develop tests, with a separate protected runner', () => {
  const beta = workflow('buildAndDeployBeta.yml');
  const caller = beta.jobs.android;
  assert.deepEqual(beta.on, { push: { branches: ['develop'] } });
  assert.equal(caller.needs, 'run-tests');
  assert.equal(caller.if, "vars.QS_ANDROID_BETA_ENABLED == 'true'");
  assert.equal(caller.uses, './.github/workflows/android-beta-apk.yml');
  const android = workflow('android-beta-apk.yml');
  assert.deepEqual(Object.keys(android.on), ['workflow_call']);
  const { build, 'sign-and-stage': release } = android.jobs;
  const developPush = "github.event_name == 'push' && github.ref == 'refs/heads/develop'";
  assert.equal(build.if, developPush);
  assert.equal(release.if, developPush);
  assert.equal(release.environment, 'android-beta');
  assert.equal(release.needs, 'build');
  assert.deepEqual(android.permissions, { contents: 'read' });
  assert.deepEqual(release.permissions, { contents: 'read', 'id-token': 'write' });
  assert.doesNotMatch(JSON.stringify(build), /id-token|gcloud|secrets\.|google-github-actions/);
  assert.doesNotMatch(JSON.stringify(release), /npm ci|npm install|gradlew|upload-artifact/);
  const upload = build.steps.find(step => step.uses?.startsWith('actions/upload-artifact@'));
  assert.equal(upload.with.path, androidArtifactDirectory + '/distribution-unsigned/quantified-self-distribution-unsigned.apk');
  const download = release.steps.find(step => step.uses?.startsWith('actions/download-artifact@'));
  assert.equal(download.with.name, upload.with.name);
  assert.match(upload.with.name, /github\.run_attempt/);
  const auth = release.steps.find(step => step.uses?.startsWith('google-github-actions/auth@'));
  assert.equal(auth.with['create_credentials_file'], false);
  assert.ok(release.steps.slice(0, release.steps.indexOf(auth)).some(step => step.run?.includes('sha256sum --check')));
  for (const step of [...build.steps, ...release.steps].filter(step => step.uses)) {
    assert.match(step.uses, /@[a-f0-9]{40}$/);
  }
});

test('hosted APK version codes exceed the activation baseline and identify a fresh run or attempt', () => {
  const environment = { QS_ANDROID_BETA_VERSION_BASE: '42', GITHUB_RUN_NUMBER: '1', GITHUB_RUN_ATTEMPT: '1' };
  assert.equal(hostedAndroidVersionCode(environment), 43);
  assert.equal(hostedAndroidVersionCode({ ...environment, GITHUB_RUN_ATTEMPT: '99' }), 141);
  assert.equal(hostedAndroidVersionCode({ ...environment, GITHUB_RUN_NUMBER: '2' }), 143);
  assert.throws(() => hostedAndroidVersionCode({ ...environment, GITHUB_RUN_ATTEMPT: '100' }), /between 1 and 99/);
  assert.throws(() => hostedAndroidVersionCode({ ...environment, QS_ANDROID_BETA_VERSION_BASE: '' }), /version base/);
  assert.throws(() => hostedAndroidVersionCode({ ...environment, QS_ANDROID_BETA_VERSION_BASE: '2100000000' }), /Android limit/);
});

test('App Distribution stages the confirmed APK version without distributing to testers', async () => {
  const appId = '1:242713487388:android:abc123';
  const release = 'projects/242713487388/apps/' + appId + '/releases/release1';
  const operation = { name: release + '/operations/upload1' };
  const settings = { appId, versionCode: '4', commit: 'a'.repeat(40), accessToken: 'fixture' };
  const apk = Buffer.from('synthetic apk');
  const calls = [];
  const request = async (url, options) => {
    calls.push({ url, options });
    const body = calls.length === 1 ? operation : {
      ...operation, done: true, response: { release: { name: release, buildVersion: '4' } },
    };
    return Response.json(body);
  };
  await stageBetaApk(apk, settings, { request, wait: async () => {} });
  assert.deepEqual(calls.map(call => call.options.method ?? 'GET'), ['POST', 'GET', 'PATCH']);
  assert.equal(calls[0].options.body, apk);
  assert.equal(calls[0].options.headers['X-Goog-Upload-Protocol'], 'raw');
  assert.ok(calls[2].url.endsWith('/' + release + '?updateMask=releaseNotes.text'));
  assert.deepEqual(JSON.parse(calls[2].options.body), {
    releaseNotes: { text: 'Quantified Self Android beta • ' + settings.commit },
  });

  calls.length = 0;
  await assert.rejects(stageBetaApk(apk, { ...settings, versionCode: '5' }, { request, wait: async () => {} }),
    /did not confirm the uploaded APK version/);
  assert.equal(calls.length, 2);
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
  for (const name of ['firebase-hosting-beta', 'firebase-hosting-production', 'test:rules', 'test:training-delivery', 'test:disconnect']) {
    assert.match(scripts[name], /^npm run firebase -- /, name);
  }
  const functionsScripts = JSON.parse(readFileSync(resolve(root, 'functions/package.json'), 'utf8')).scripts;
  for (const name of ['deploy', 'logs']) {
    assert.match(functionsScripts[name], /node \.\.\/tools\/firebase-cli\.mjs /, name);
    assert.doesNotMatch(functionsScripts[name], /\bfirebase /, name);
  }
  for (const name of ['serve', 'shell']) assert.match(functionsScripts[name], /node \.\.\/tools\/local-functions\.mjs /);
  assert.ok(shared.jobs.unit_tests.steps.some(step => step.run === 'npm run test:local-secrets'));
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

test('fork PRs have a trigger and internal feature branches retain push coverage', () => {
  assert.deepEqual(testing.on.pull_request.types, ['opened', 'synchronize', 'reopened']);
  assert.equal(testing.on.pull_request.branches, undefined);
  assert.deepEqual(testing.on.push['branches-ignore'], ['develop', 'main']);
  assert.equal(testing.on.pull_request_target, undefined);
  assert.equal(testing.jobs['run-tests'].uses, './.github/workflows/_run-tests.yml');
  assert.deepEqual(Object.keys(testing.jobs), ['run-tests']);
});

test('one actual test run for internal branches and a required test run for forks', () => {
  const job = testing.jobs['run-tests'];
  const push = context('push');
  const internalPR = context('pull_request');
  const forkPR = context('pull_request', true);
  assert.equal(evaluate(job.if, push), true);
  assert.equal(evaluate(job.if, internalPR), false);
  assert.equal(evaluate(job.if, forkPR), true);
  assert.equal(evaluate(job.if, context('workflow_dispatch')), false);
  assert.equal(evaluate(job.name, push), 'run-tests');
  assert.equal(evaluate(job.name, forkPR), 'run-tests');
  assert.notEqual(evaluate(job.name, internalPR), 'run-tests');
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
  assert.deepEqual(codeql.on.pull_request.types, ['opened', 'synchronize', 'reopened', 'ready_for_review']);
  assert.deepEqual(codeql.on.schedule, [{ cron: '0 23 * * 6' }]);
  assert.equal(codeql.on.pull_request_target, undefined);
  assert.deepEqual(Object.keys(codeql.jobs), ['scan_route', 'analyze']);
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
  function decision(event, fork = false, branch) {
    const github = context(event, fork, branch);
    const head = github.event?.pull_request.head;
    const outputFile = resolve(outputDirectory, `output-${outputNumber++}`);
    const result = spawnSync('bash', ['-e', '-o', 'pipefail', '-c', codeql.jobs.scan_route.steps[0].run], {
      encoding: 'utf8', env: { PATH: process.env.PATH, EVENT_NAME: github.event_name,
        HEAD_REPOSITORY: head?.repo.full_name || '', REPOSITORY: github.repository,
        HEAD_BRANCH: head?.ref || '', GITHUB_OUTPUT: outputFile },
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
});
