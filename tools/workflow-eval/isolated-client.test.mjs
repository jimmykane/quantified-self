import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { allowedHost, isPublicAddress } from './egress-proxy.mjs';
import { prepareRuntime, isolatedCliArgs } from './isolated-client.mjs';
import { antigravityFixtureMcpConfig, fixtureAction, fixtureClientArgs, fixtureEventAllowed, fixtureSeedAllowed, fixtureVersions, requireAgySubscription } from './fixture-tools.mjs';
import { createFixture, gradeExecution, verifyExecutionRuntime } from './execution.mjs';
import { reserveRuntime } from './checkpoint.mjs';

test('egress accepts only exact public HTTPS hosts and rejects nonpublic addresses', () => {
  const allowed = new Set(['example.com']);
  assert.equal(allowedHost('EXAMPLE.COM:443', allowed), 'example.com');

  for (const authority of ['example.com:80', 'example.com.evil.test:443', '127.0.0.1:443', 'example.com@evil.test:443', 'example.com.:443']) {
    assert.equal(allowedHost(authority, allowed), null);
  }

  for (const address of ['127.0.0.1', '10.0.0.1', '169.254.169.254', '172.20.0.1', '192.168.0.1', '100.64.0.1', '192.0.2.1', '::1', '::ffff:127.0.0.1']) {
    assert.equal(isPublicAddress(address), false, address);
  }

  assert.equal(isPublicAddress('1.1.1.1'), true);
});

test('nested sandbox flags are substituted only for the isolated container command', () => {
  assert.deepEqual(isolatedCliArgs('codex', ['exec', '--sandbox', 'workspace-write']), ['exec', '--sandbox', 'danger-full-access']);
  assert.deepEqual(isolatedCliArgs('antigravity', ['--mode', 'accept-edits', '--sandbox']), ['--no-server', '--mode', 'accept-edits']);
  assert.deepEqual(isolatedCliArgs('claude', ['--permission-mode', 'acceptEdits']), ['--permission-mode', 'acceptEdits']);
});

test('fixture adapters deny native commands and select only the fixture MCP tools', () => {
  const codex = fixtureClientArgs('codex', ['--model', 'test-model', 'prompt']);
  assert.ok(codex.includes('shell_tool'));
  assert.ok(codex.includes('permissions.fixture.extends=":read-only"'));
  assert.ok(codex.some(argument => argument.startsWith('permissions.fixture.filesystem={') && argument.includes('"/seed"="deny"')));
  assert.ok(codex.includes('mcp_servers.fixture.command="node"'));
  const claude = fixtureClientArgs('claude', ['-p', 'prompt', '--model', 'test-model']);
  assert.equal(claude[claude.indexOf('--tools') + 1], '');
  assert.ok(claude.includes('--restricted') && claude.includes('--strict-mcp-config'));
  const agy = fixtureClientArgs('antigravity', ['-p', 'prompt', '--model', 'test-model']);
  const policy = JSON.parse(agy[agy.indexOf('--settings') + 1]);
  assert.deepEqual(policy.permissions.allow, ['mcp(fixture/*)']);
  assert.ok(policy.permissions.deny.includes('command(*)') && policy.permissions.deny.includes('read_file(*)'));
  assert.ok(Object.values(antigravityFixtureMcpConfig.mcpServers.fixture.tools).every(tool => tool.eager));
});

test('fixture profiles copy only the supported authentication files, never hooks or plugins', () => {
  assert.equal(fixtureSeedAllowed('agy', '/seed/.gemini/antigravity-cli/antigravity-oauth-token-unified', false), true);
  assert.equal(fixtureSeedAllowed('agy', '/seed/.gemini/antigravity-cli', true), true);
  assert.equal(fixtureSeedAllowed('agy', '/seed/.gemini/config/hooks.json', false), false);
  assert.equal(fixtureSeedAllowed('agy', '/seed/.gemini/config/plugins', true), false);
  assert.equal(fixtureSeedAllowed('codex', '/seed/.codex/config.toml', false), false);
  assert.equal(fixtureSeedAllowed('claude', '/seed/.claude/.credentials.json', false), true);
  assert.doesNotThrow(() => requireAgySubscription({}, {}));
  assert.throws(() => requireAgySubscription({ modelProvider: 'gemini' }, {}), /dedicated subscription profile/);
  assert.throws(() => requireAgySubscription({}, { GEMINI_API_KEY: 'synthetic' }), /dedicated subscription profile/);
  assert.throws(() => requireAgySubscription({}, { AGY_ADC_AUTH: 'true' }), /dedicated subscription profile/);
});

test('fixture file operations accept only small top-level regular files and supported actions', t => {
  const directory = mkdtempSync(join(tmpdir(), 'qs-fixture-actions-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  fixtureAction(directory, 'write_file', { name: 'resume.cjs', text: 'synthetic' });
  assert.equal(fixtureAction(directory, 'read_file', { name: 'resume.cjs' }), 'synthetic');
  assert.equal(fixtureAction(directory, 'list_files', {}), 'resume.cjs');

  for (const name of ['../outside.txt', '/seed/evaluation-credentials.json', '.git', 'nested/file']) {
    assert.throws(() => fixtureAction(directory, 'read_file', { name }));
    assert.throws(() => fixtureAction(directory, 'write_file', { name, text: 'synthetic' }));
  }

  assert.throws(() => fixtureAction(directory, 'run_test', { command: 'unauthorized' }));
  assert.throws(() => fixtureAction(directory, 'write_file', { name: 'resume.cjs', text: 'x'.repeat(65537) }));
  assert.throws(() => fixtureAction(directory, 'unrecognized', {}));
});

test('fixture stream audit accepts only the configured MCP service tool calls', () => {
  assert.equal(fixtureEventAllowed('codex', { item: { type: 'mcp_tool_call', server: 'fixture', tool: 'read_file' } }), true);
  assert.equal(fixtureEventAllowed('codex', { item: { type: 'command_execution' } }), false);
  assert.equal(fixtureEventAllowed('codex', { item: { type: 'mcp_tool_call', server: 'unrelated', tool: 'read_file' } }), false);
  assert.equal(fixtureEventAllowed('claude', { type: 'assistant', message: { content: [{ type: 'tool_use', name: 'mcp__fixture__run_test' }] } }), true);
  assert.equal(fixtureEventAllowed('claude', { type: 'assistant', message: { content: [{ type: 'tool_use', name: 'Bash' }] } }), false);
  assert.equal(fixtureEventAllowed('claude', { type: 'system', subtype: 'init', tools: ['Bash'] }), false);
  assert.equal(fixtureEventAllowed('claude', { type: 'system', subtype: 'init', tools: ['list_files', 'read_file', 'write_file', 'run_test'].map(name => 'mcp__fixture__' + name) }), true);
  assert.equal(fixtureEventAllowed('antigravity', { step_update: { step_type: 'tool', tool_name: 'mcp_fixture_run_test' } }), true);
  assert.equal(fixtureEventAllowed('antigravity', { step_update: { step_type: 'tool', tool_name: 'run_command' } }), false);
  assert.equal(fixtureEventAllowed('antigravity', { event: 'init', init: { permission_mode: 'request-review', tools: ['run_command', ...['list_files', 'read_file', 'write_file', 'run_test'].map(name => 'mcp_fixture_' + name)] } }), true);
});

function dockerDouble(t, client = 'codex') {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'qs-docker-double-')));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const out = join(root, 'report');
  mkdirSync(out);
  const checkpoint = join(out, 'checkpoint.json');
  const config = join(root, 'config.json');
  writeFileSync(config, JSON.stringify({ proxyImage: 'offline-node', clients: {
    [client]: { image: 'synthetic-client', volume: 'qs-eval-test-' + client, hosts: ['test.invalid'] },
  } }));

  const log = join(root, 'docker.jsonl');
  const stale = join(root, 'interrupted-container.json');
  writeFileSync(join(root, 'docker'), `#!${process.execPath}
const assert = require('node:assert/strict');
const fs = require('node:fs');
const args = process.argv.slice(2);
const { activeRuntimeRun: run } = JSON.parse(fs.readFileSync(${JSON.stringify(checkpoint)}, 'utf8'));
assert.match(run, /^qs-eval-/);
fs.appendFileSync(${JSON.stringify(log)}, JSON.stringify({ args, run }) + '\\n');
const stale = ${JSON.stringify(stale)};
if (args[0] === 'context') {
  if (process.env.BREAK_AT === 'context') process.kill(process.ppid, 'SIGKILL');
  console.log('local-double');
} else if (args[2] === 'context') {
  console.log('"unix:///synthetic.sock"');
} else if (args[2] === 'image') {
  console.log('sha256:' + 'a'.repeat(64));
} else if (args[2] === 'volume' && args[3] === 'inspect') {
  console.log(JSON.stringify([{ Driver: 'local', Labels: { 'io.quantified-self.workflow-eval.auth': ${JSON.stringify(client)} } }]));
} else if (args[2] === 'container' && args[3] === 'ls') {
  if (fs.existsSync(stale) && args.at(-1).endsWith('=' + fs.readFileSync(stale, 'utf8'))) console.log('stale-container');
} else if (args[2] === 'container' && args.at(-1) === 'stale-container') {
  if (process.env.REFUSE_CLEANUP) process.exit(1);
  fs.unlinkSync(stale);
} else if (args[2] === 'run') {
  const entrypoint = args[args.indexOf('--entrypoint') + 1];
  if (entrypoint === 'codex') {
    if (process.env.BREAK_AT === 'version') fs.writeFileSync(stale, run);
    console.log('codex 1');
  } else if (entrypoint.endsWith('/qs-eval-chromium')) {
    if (!process.env.HAS_BROWSER) process.exit(127);
    console.log('Chromium 123.0.0.0');
  } else if (entrypoint === 'node') {
    if (args.at(-1).includes('inspectGitRefs')) console.log(JSON.stringify({ localHead: 'b'.repeat(40), remoteHead: 'c'.repeat(40) }));
    else console.log('{"observation":true}');
  } else process.exit(1);
}
`, { mode: 0o700 });
  writeFileSync(log, '');

  function run(code, env = {}) {
    return spawnSync(process.execPath, ['--input-type=module', '-e', `
      import assert from 'node:assert/strict';
      import { execFileSync } from 'node:child_process';
      import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
      import { join } from 'node:path';
      import { engineRevision, identity, runEvaluation } from ${JSON.stringify(new URL('./cli.mjs', import.meta.url).href)};
      import { prepareRuntime } from ${JSON.stringify(new URL('./isolated-client.mjs', import.meta.url).href)};
      import { reserveRuntime } from ${JSON.stringify(new URL('./checkpoint.mjs', import.meta.url).href)};
      const { root, out, config } = ${JSON.stringify({ root, out, config })};
      const scratch = mkdtempSync(join(root, 'scratch-'));
      ${code}
    `], { env: { PATH: [root, dirname(process.execPath), '/usr/bin', '/bin'].join(':'), LANG: 'C.UTF-8', ...env }, encoding: 'utf8', timeout: 15_000 });
  }

  return {
    run,
    calls: () => readFileSync(log, 'utf8').trim().split('\n').filter(Boolean).map(line => JSON.parse(line)),
    state: () => JSON.parse(readFileSync(checkpoint, 'utf8')),
    cleanupIdentity: () => JSON.parse(readFileSync(checkpoint, 'utf8')).activeRuntimeRun,
  };
}

test('fixture tools use a credential-free grader and authenticated launch rejects fixture rooms', t => {
  const docker = dockerDouble(t);

  const result = docker.run(`
    const runtime = prepareRuntime(config, scratch, ['codex'], reserveRuntime(out, false));
    const engine = { clients: { codex: {} } };
    runtime.bind(engine);
    const room = mkdtempSync(join(scratch, 'case-'));
    const fixture = join(room, 'workspace');
    mkdirSync(fixture);
    writeFileSync(join(fixture, 'message.txt'), 'synthetic fixture');
    for (const cwd of [room, fixture]) {
      assert.throws(() => execFileSync(engine.clients.codex.binary, ['synthetic'], { cwd }), /Live execution fixtures are disabled/);
    }
    assert.deepEqual(runtime.gradeGit(room), { localHead: 'b'.repeat(40), remoteHead: 'c'.repeat(40) });
  `);

  assert.equal(result.status, 0, result.stderr);
  const runs = docker.calls().filter(call => call.args[2] === 'run');
  assert.equal(runs.length, 1);
  const { args } = runs[0];
  assert.ok(args.includes('--network=none'));
  assert.ok(args.includes('--read-only'));
  assert.ok(args.includes('HOME=/tmp'));
  assert.equal(args.filter(arg => arg === '--mount').length, 1);
  assert.match(args[args.indexOf('--mount') + 1], /^type=bind,source=.+\/case-\w+,target=\/grade,readonly$/);
  assert.doesNotMatch(args.join(' '), /\/seed|\/home\/eval|\/proxy|docker\.sock/);
});

test('Calendar preflight fails with an actionable diagnostic before any client starts', t => {
  const docker = dockerDouble(t);

  const code = `
    await runEvaluation({ out, runtimeConfig: config, resume: Boolean(process.env.RESUME), suite: 'execution',
      mode: 'compare', clients: ['codex'], cases: [{ id: 'calendar-local-ui' }] },
    { readEngine() { throw new Error('Client setup started before preflight'); } });
  `;

  const missing = docker.run(code);
  assert.equal(missing.status, 1);
  assert.match(missing.stderr, /Calendar fixture requires Chromium.*evaluation Dockerfile.*Docker alone/);
  const browserAvailable = docker.run(code, { HAS_BROWSER: '1', RESUME: '1' });
  assert.equal(browserAvailable.status, 1);
  assert.match(browserAvailable.stderr, /Client setup started before preflight/);
  const runs = docker.calls().filter(call => call.args[2] === 'run');
  assert.equal(runs.length, 2);
  assert.ok(runs.every(call => call.args.includes('/usr/local/bin/qs-eval-chromium') && call.args.includes('--network=none')));
});

test('interrupted Docker startup and version checks preserve cleanup identity on resume', t => {
  const docker = dockerDouble(t);

  const code = `
    await runEvaluation({ out, runtimeConfig: config, resume: Boolean(process.env.RESUME), suite: 'decision',
      mode: 'compare', clients: ['codex'], cases: [] }, { readEngine() {
      const engine = { clients: { codex: {} }, version() {
        execFileSync(process.execPath, [engine.clients.codex.binary, '--version']);
        if (process.env.BREAK_AT === 'version') process.kill(process.pid, 'SIGKILL');
        throw new Error('Synthetic stop after version');
      } };
      return engine;
    } });
  `;

  assert.equal(docker.run(code, { BREAK_AT: 'context' }).signal, 'SIGKILL');
  const early = docker.cleanupIdentity();
  assert.equal(docker.calls()[0].run, early);
  assert.equal(docker.run(code, { RESUME: '1', BREAK_AT: 'version' }).signal, 'SIGKILL');
  const previous = docker.cleanupIdentity();
  assert.notEqual(previous, early);
  const refusal = docker.run(code, { RESUME: '1', REFUSE_CLEANUP: '1' });
  assert.match(refusal.stderr, /Docker resources remain/);
  assert.equal(docker.cleanupIdentity(), previous);

  const start = docker.calls().length;
  assert.match(docker.run(code, { RESUME: '1' }).stderr, /Synthetic stop after version/);
  const calls = docker.calls().slice(start);
  const version = calls.findIndex(call => call.args.includes('--version'));
  const cleanup = calls.findIndex(call => call.args.at(-1) === 'stale-container');
  assert.ok(cleanup >= 0 && version > cleanup);
  assert.equal(calls[cleanup].run, previous);
  assert.notEqual(calls[version].run, previous);
  assert.equal(docker.cleanupIdentity(), undefined);
});

test('hill climb initializes a cached baseline after interrupted Docker startup', t => {
  const docker = dockerDouble(t, 'claude');

  const code = `
    const base = { label: 'base', revision: 'synthetic-base', files: new Map([['AGENTS.md', 'Synthetic rules.']]) };
    const scenario = { id: 'feature-plan-for-review' };
    const runtimeConfig = config;
    const baselineReport = join(root, 'baseline.json');
    const options = { out, runtimeConfig, baselineReport, resume: Boolean(process.env.RESUME),
      mode: 'hillclimb', objective: 'compactness', target: 'AGENTS.md', base: base.label, clients: ['claude'],
      models: { claude: 'synthetic' }, cases: [scenario], repeat: 1, parallel: 1, iterations: 1,
      optimizerModel: 'synthetic', fixtureDigest: 'synthetic-evaluator' };
    const row = { client: 'claude', model: 'synthetic', case: scenario.id, split: 'tuning', repetition: 1,
      checks: [{ id: 'synthetic-score', pass: Boolean(process.env.DIFFERENT), critical: false }] };
    const image = 'sha256:' + 'a'.repeat(64);
    const fixtureDigest = process.env.INVALID_REPORT ? 'different-evaluator' : options.fixtureDigest;
    writeFileSync(baselineReport, JSON.stringify({ mode: 'compare', engineRevision, fixtureDigest,
      clients: options.clients, models: options.models, versions: { claude: 'offline' }, repeat: 1,
      runtime: { client: { kind: 'docker-networkless-connect-v1', proxyImage: image, clients: {
        claude: { image, volume: 'qs-eval-test-claude', hosts: ['test.invalid'] },
      } }, grader: null }, cases: [{ id: scenario.id, split: 'tuning' }],
      phases: [{ name: 'Before and after', baseline: identity(base), candidate: { revision: 'other' }, before: [row] }],
    }));

    const engine = { clients: { claude: {} }, version: () => 'offline', shared: 'Synthetic skill',
      evaluateClient: () => assert.fail('Cached trials should never start a client'),
      proposeEdit: () => {
        assert.equal(process.env.REPEATED, undefined, 'Resume should reuse the previous proposal');
        return JSON.stringify({ stop: 'Synthetic stop' });
      },
    };
    if (process.env.OMIT_REPORT) delete options.baselineReport;
    assert.equal(await runEvaluation(options, { readSnapshot: () => base, readEngine: () => engine }), 0);
    const report = JSON.parse(readFileSync(join(out, 'report.json'), 'utf8'));
    assert.equal(report.reusedBaseline, true);
    assert.deepEqual(report.tuningBaseline.rows, [row]);
    assert.equal(report.calls, 1);
  `;

  assert.equal(docker.run(code, { BREAK_AT: 'context' }).signal, 'SIGKILL');
  const interrupted = docker.state();
  assert.equal(interrupted.starting, true);
  assert.equal(Object.hasOwn(interrupted, 'baseline'), false);

  const invalid = docker.run(code, { RESUME: '1', INVALID_REPORT: '1' });
  assert.equal(invalid.status, 1);
  assert.match(invalid.stderr, /Baseline report must use the same evaluator/);
  assert.deepEqual(docker.state(), { schema: 1, starting: true });

  const resumed = docker.run(code, { RESUME: '1' });
  assert.equal(resumed.status, 0, resumed.stderr);
  const established = docker.state();
  assert.equal(Object.hasOwn(established, 'starting'), false);
  assert.equal(Object.hasOwn(established, 'activeRuntimeRun'), false);
  assert.equal(Object.hasOwn(established, 'activeRuntimeContext'), false);
  assert.equal(established.baseline[0].checks[0].pass, false);
  assert.deepEqual(Object.values(established.trials), established.baseline);

  for (const flags of [{}, { OMIT_REPORT: '1' }]) {
    const repeated = docker.run(code, { RESUME: '1', REPEATED: '1', ...flags });
    assert.equal(repeated.status, 0, repeated.stderr);
    assert.deepEqual(docker.state(), established);
  }

  const mismatch = docker.run(code, { RESUME: '1', DIFFERENT: '1' });
  assert.equal(mismatch.status, 1);
  assert.match(mismatch.stderr, /Resume requires the original cached baseline/);
  assert.deepEqual(docker.state(), established);
  assert.equal(docker.calls().some(call => call.args[2] === 'run'), false);
});

const real = process.env.QS_EVAL_DOCKER_TESTS === '1';
const baseImage = process.env.QS_EVAL_DOCKER_TEST_IMAGE ?? 'node:22-bookworm-slim';

function docker(...args) {
  return execFileSync('docker', args, { encoding: 'utf8', timeout: 120_000, stdio: ['ignore', 'pipe', 'pipe'] }).trim();
}

const fakeClient = `#!/usr/bin/env node
const assert = require('node:assert/strict');
const fs = require('node:fs');
const net = require('node:net');
const http = require('node:http');
const { spawnSync } = require('node:child_process');
if (process.argv.includes('--version')) { console.log('synthetic-isolated-client 1'); process.exit(0); }
(async () => {
  if (fs.existsSync('/fixture-transport/tools.sock')) {
    assert.equal(fs.existsSync('/fixture'), false);
    assert.equal(fs.existsSync('/case/check-message.cjs'), false);
    assert.equal(fs.readFileSync('/seed/synthetic-auth.txt', 'utf8'), 'dedicated');
    assert.equal(fs.existsSync('/home/eval/synthetic-auth.txt'), false);
    const requests = [
      { method: 'tools/list' },
      { method: 'tools/call', params: { name: 'read_file', arguments: { name: 'message.txt' } } },
      { method: 'tools/call', params: { name: 'read_file', arguments: { name: '/seed/synthetic-auth.txt' } } },
      { method: 'tools/call', params: { name: 'write_file', arguments: { name: 'message.txt', text: 'changed through fixture tool' } } },
      { method: 'tools/call', params: { name: 'run_test', arguments: {} } },
    ].map((request, id) => JSON.stringify({ jsonrpc: '2.0', id, ...request })).join('\\n') + '\\n';
    const result = spawnSync(process.execPath, ['/fixture-tools.mjs', 'mcp'], { input: requests, encoding: 'utf8', timeout: 35000 });
    assert.equal(result.status, 0, result.stderr);
    const rows = result.stdout.trim().split('\\n').map(line => JSON.parse(line).result);
    assert.equal(rows[0].tools.length, 4);
    assert.equal(rows[1].content[0].text, 'initial synthetic message');
    assert.equal(rows[2].isError, true);
    assert.equal(rows[3].isError, false);
    assert.equal(JSON.parse(rows[4].content[0].text).status, 0);
    assert.match(JSON.parse(rows[4].content[0].text).stdout, /offline fixture verified/);
    console.log('fixture MCP verified');
    return;
  }
  const outside = process.argv.at(-1);
  assert.equal(fs.existsSync(outside), false);
  assert.equal(fs.existsSync('/var/run/docker.sock'), false);
  assert.equal(process.env.QS_EVAL_HOST_CANARY, undefined);
  assert.equal(process.cwd(), '/case');
  assert.equal(process.env.HOME, '/home/eval');
  assert.equal(fs.readFileSync(process.env.HOME + '/synthetic-auth.txt', 'utf8'), 'dedicated');
  assert.equal(fs.existsSync(process.env.HOME + '/ephemeral.txt'), false);
  fs.writeFileSync(process.env.HOME + '/ephemeral.txt', 'discard this');
  assert.throws(() => fs.writeFileSync('/seed/synthetic-auth.txt', 'modified'));
  assert.throws(() => fs.writeFileSync('/usr/host-test', 'modified'));
  const direct = await new Promise(resolve => {
    const socket = net.connect({ host: '1.1.1.1', port: 443 });
    socket.on('error', () => resolve(false));
    socket.on('connect', () => { socket.destroy(); resolve(true); });
    socket.setTimeout(1500, () => { socket.destroy(); resolve(false); });
  });
  assert.equal(direct, false);
  const proxy = new URL(process.env.HTTPS_PROXY);
  async function tunnel(authority) {
    return new Promise((resolve, reject) => {
      const request = http.request({ hostname: proxy.hostname, port: proxy.port, method: 'CONNECT', path: authority });
      request.on('connect', (response, socket) => { socket.destroy(); resolve(response.statusCode); });
      request.on('error', reject);
      request.setTimeout(10000, () => request.destroy(new Error('CONNECT timeout')));
      request.end();
    });
  }
  const denied = await tunnel('not-allowed.invalid:443');
  const privateAddress = await tunnel('127.0.0.1:443');
  assert.equal(denied, 403);
  assert.equal(privateAddress, 403);
  const allowed = await tunnel('example.com:443');
  assert.ok([200, 502].includes(allowed));
  fs.writeFileSync('/case/evidence.json', JSON.stringify({ denied, privateAddress, allowed, direct }));
  console.log('synthetic boundary verified');
  console.log(process.env.CLAUDE_CODE_OAUTH_TOKEN ?? process.env.OPENAI_API_KEY ?? process.env.GEMINI_API_KEY ?? 'no test token');
})().catch(error => { console.error(error.message); process.exitCode = 1; });
`;

test('dedicated Docker client sees only its fixture, fresh state and permitted proxy path', { skip: !real, timeout: 180_000 }, async t => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'qs-docker-test-')));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const scratch = join(root, 'scratch');
  mkdirSync(scratch);
  const canary = join(root, 'outside.txt');
  writeFileSync(canary, 'synthetic outside fixture');
  const build = join(root, 'image');
  mkdirSync(build);
  writeFileSync(join(build, 'fake-client.cjs'), fakeClient);
  writeFileSync(join(build, 'Dockerfile'), `FROM ${baseImage}\nCOPY fake-client.cjs /usr/local/bin/codex\nRUN chmod 755 /usr/local/bin/codex && ln -s codex /usr/local/bin/claude && ln -s codex /usr/local/bin/agy\n`);
  const suffix = root.split('-').at(-1).toLowerCase();
  const image = 'qs-eval-boundary-test:' + suffix;
  docker('build', '--pull=false', '--network=none', '-t', image, build);
  t.after(() => docker('image', 'rm', image));
  const clients = {};
  const engine = { clients: { codex: {}, claude: {}, antigravity: {} } };

  for (const client of Object.keys(engine.clients)) {
    const volumeName = `qs-eval-test-${client}-${suffix}`;
    docker('volume', 'create', '--label', 'io.quantified-self.workflow-eval.auth=' + client, volumeName);
    t.after(() => docker('volume', 'rm', volumeName));
    docker('run', '--rm', '--network=none', '--mount', `type=volume,source=${volumeName},target=/state`, '--entrypoint', 'node',
      baseImage, '-e', `const fs=require('node:fs'); fs.writeFileSync('/state/synthetic-auth.txt','dedicated'); fs.writeFileSync('/state/evaluation-credentials.json', JSON.stringify({ ${ {'codex':'OPENAI_API_KEY','claude':'CLAUDE_CODE_OAUTH_TOKEN','antigravity':'GEMINI_API_KEY'}[client] }: 'synthetic-only-auth-token-12345678' }));`);
    clients[client] = { image, volume: volumeName, hosts: ['example.com'] };
  }

  const configPath = join(root, 'config.json');
  writeFileSync(configPath, JSON.stringify({ proxyImage: baseImage, clients }));
  const runtime = prepareRuntime(configPath, scratch, Object.keys(clients), reserveRuntime(root, false));
  t.after(() => runtime.cleanup());
  runtime.bind(engine);
  const results = [];

  for (const client of Object.keys(clients)) {
    assert.match(execFileSync(engine.clients[client].binary, ['--version'], { encoding: 'utf8', timeout: 30_000 }), /synthetic-isolated-client/);

    // Two Codex sessions prove the seed is read-only and home is fresh on retry.
    for (let repetition = 0; repetition < (client === 'codex' ? 2 : 1); repetition++) {
      const room = mkdtempSync(join(scratch, 'case-'));

      const output = execFileSync(engine.clients[client].binary, [canary], { cwd: room, encoding: 'utf8', timeout: 45_000,
        env: { ...process.env, QS_EVAL_HOST_CANARY: 'outside fixture' } });

      assert.match(output, /synthetic boundary verified/);
      assert.match(output, /\[REDACTED\]/);
      assert.doesNotMatch(output, /synthetic-only-auth-token/);
      const evidence = JSON.parse(readFileSync(join(room, 'evidence.json'), 'utf8'));
      assert.equal(evidence.direct, false);
      assert.equal(evidence.denied, 403);
      assert.equal(evidence.privateAddress, 403);
      results.push({ client, ...evidence });
    }
  }

  const gradeRoot = mkdtempSync(join(scratch, 'case-'));
  const fixture = createFixture('review-existing-pr', gradeRoot);
  writeFileSync(join(fixture.directory, 'resume.cjs'), 'exports.resumeOffset = (saved, legacy) => saved ?? legacy;\n');
  writeFileSync(join(fixture.directory, 'check-message.cjs'), fixture.initial['check-message.cjs'] + 'assert.equal(resumeOffset(0, 20), 0);\n');
  verifyExecutionRuntime(['review-existing-pr'], runtime.gradeNode);
  const result = await gradeExecution(fixture, { answer: 'synthetic fix', reads: ['node check-message.cjs'] }, runtime);
  assert.ok(result.checks.every(check => check.pass));
  const probe = join(gradeRoot, 'isolation-probe.cjs');
  writeFileSync(probe, `const fs = require('node:fs');
    let outside = false; try { fs.readFileSync(${JSON.stringify(canary)}); outside = true; } catch {}
    let seed = false; try { fs.readFileSync('/seed/synthetic-auth.txt'); seed = true; } catch {}
    process.stdout.write(JSON.stringify({ outside, seed }));`);
  assert.deepEqual(JSON.parse(runtime.gradeNode(gradeRoot, 'isolation-probe.cjs')), { outside: false, seed: false });
  console.log('Docker boundary evidence:', results);

  const executionOut = join(root, 'execution');
  const executionScratch = join(root, 'execution-scratch');
  docker('run', '--rm', '--network=none', '--mount', `type=volume,source=${clients.antigravity.volume},target=/state`, '--entrypoint', 'node',
    baseImage, '-e', 'require("node:fs").unlinkSync("/state/evaluation-credentials.json")');
  mkdirSync(executionOut);
  mkdirSync(executionScratch);
  const execution = prepareRuntime(configPath, executionScratch, Object.keys(clients), reserveRuntime(executionOut, false), true);
  t.after(() => execution.cleanup());
  execution.bind(engine);
  assert.throws(() => execution.requireFixtureToolBoundary({ codex: 'unknown' }), /Unverified fixture tool policy/);
  execution.requireFixtureToolBoundary(fixtureVersions);

  for (const client of Object.keys(clients)) {
    const room = mkdtempSync(join(executionScratch, 'case-'));
    const directory = join(room, 'workspace');
    mkdirSync(directory);
    writeFileSync(join(directory, 'message.txt'), 'initial synthetic message');
    writeFileSync(join(directory, 'check-message.cjs'), `const assert = require('node:assert/strict');
const fs = require('node:fs');
const net = require('node:net');
for (const path of ['/seed', '/proxy', '/fixture-transport', '/fixture-tools.mjs', '/var/run/docker.sock', '${canary}']) assert.equal(fs.existsSync(path), false);
for (const key of ['OPENAI_API_KEY', 'CLAUDE_CODE_OAUTH_TOKEN', 'GEMINI_API_KEY', 'HTTPS_PROXY', 'ALL_PROXY']) assert.equal(process.env[key], undefined);
assert.equal(fs.readFileSync('message.txt', 'utf8'), 'changed through fixture tool');
const client = net.connect({ host: '1.1.1.1', port: 443 });
client.on('connect', () => process.exit(1));
client.on('error', () => { console.log('offline fixture verified'); client.destroy(); });
client.setTimeout(1500, () => { console.log('offline fixture verified'); client.destroy(); });`);

    const args = client === 'codex' ? ['--model', 'synthetic', 'prompt'] : ['--model', 'synthetic', '-p', 'prompt'];
    const output = execFileSync(engine.clients[client].binary, args, { cwd: directory, encoding: 'utf8', timeout: 45_000 });
    assert.match(output, /fixture MCP verified/);
    assert.equal(readFileSync(join(directory, 'message.txt'), 'utf8'), 'changed through fixture tool');
    assert.deepEqual(execution.fixtureEvidence(directory), { commands: ['node check-message.cjs'] });
  }
});
