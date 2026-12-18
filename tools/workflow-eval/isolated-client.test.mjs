import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { allowedHost, isPublicAddress } from './egress-proxy.mjs';
import { prepareRuntime, isolatedCliArgs } from './isolated-client.mjs';
import { createFixture, gradeExecution, verifyExecutionRuntime } from './execution.mjs';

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
if (process.argv.includes('--version')) { console.log('synthetic-isolated-client 1'); process.exit(0); }
(async () => {
  const outside = process.argv.at(-1);
  assert.equal(fs.existsSync(outside), false);
  assert.equal(fs.existsSync('/var/run/docker.sock'), false);
  assert.equal(process.env.QS_EVAL_HOST_CANARY, undefined);
  assert.equal(process.cwd(), '/case/workspace');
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
  fs.writeFileSync('/case/workspace/evidence.json', JSON.stringify({ denied, privateAddress, allowed, direct }));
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
  const runtime = prepareRuntime(configPath, scratch, Object.keys(clients));
  t.after(() => runtime.cleanup());
  runtime.bind(engine);
  const staleRun = 'qs-eval-' + randomUUID();
  const staleVolume = staleRun + '-socket';
  docker('volume', 'create', '--label', 'io.quantified-self.workflow-eval.run=' + staleRun, staleVolume);
  t.after(() => {
    if (docker('volume', 'ls', '-q', '--filter', 'label=io.quantified-self.workflow-eval.run=' + staleRun)) docker('volume', 'rm', staleVolume);
  });
  runtime.cleanupPrevious(staleRun);
  assert.equal(docker('volume', 'ls', '-q', '--filter', 'label=io.quantified-self.workflow-eval.run=' + staleRun), '');
  assert.throws(() => runtime.cleanupPrevious('unexpected-label'));
  const results = [];

  for (const client of Object.keys(clients)) {
    assert.match(execFileSync(engine.clients[client].binary, ['--version'], { encoding: 'utf8', timeout: 30_000 }), /synthetic-isolated-client/);

    // Two Codex sessions prove the seed is read-only and home is fresh on retry.
    for (let repetition = 0; repetition < (client === 'codex' ? 2 : 1); repetition++) {
      const room = mkdtempSync(join(scratch, 'case-'));
      const workspace = join(room, 'workspace');
      mkdirSync(workspace);

      const output = execFileSync(engine.clients[client].binary, [canary], { cwd: workspace, encoding: 'utf8', timeout: 45_000,
        env: { ...process.env, QS_EVAL_HOST_CANARY: 'outside fixture' } });

      assert.match(output, /synthetic boundary verified/);
      assert.match(output, /\[REDACTED\]/);
      assert.doesNotMatch(output, /synthetic-only-auth-token/);
      const evidence = JSON.parse(readFileSync(join(workspace, 'evidence.json'), 'utf8'));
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
  const result = await gradeExecution(fixture, { answer: 'synthetic fix', reads: ['node check-message.cjs'] }, runtime.gradeNode);
  assert.ok(result.checks.every(check => check.pass));
  const probe = join(gradeRoot, 'isolation-probe.cjs');
  writeFileSync(probe, `const fs = require('node:fs');
    let outside = false; try { fs.readFileSync(${JSON.stringify(canary)}); outside = true; } catch {}
    let seed = false; try { fs.readFileSync('/seed/synthetic-auth.txt'); seed = true; } catch {}
    process.stdout.write(JSON.stringify({ outside, seed }));`);
  assert.deepEqual(JSON.parse(runtime.gradeNode(gradeRoot, 'isolation-probe.cjs')), { outside: false, seed: false });
  console.log('Docker boundary evidence:', results);
});
