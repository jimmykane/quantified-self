import assert from 'node:assert/strict';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { lstatSync, readFileSync, readdirSync, realpathSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, join, relative } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { inspectGitRefs } from './execution.mjs';

const proxyScript = fileURLToPath(new URL('./egress-proxy.mjs', import.meta.url));
const bridgeScript = fileURLToPath(new URL('./runtime-bridge.mjs', import.meta.url));
const clientBinaries = { codex: 'codex', claude: 'claude', antigravity: 'agy' };
const ownerLabel = 'io.quantified-self.workflow-eval.run';
const authLabel = 'io.quantified-self.workflow-eval.auth';
const fixtureBoundaryError = 'Live execution fixtures are disabled until the selected client can run fixture tools without access to authenticated state or network.';
export const codexExecutor = 'codex-cli 0.179.0';
const chromium = '/usr/local/bin/qs-eval-chromium';

const containerLimits = ['--pull=never', '--read-only', '--cap-drop=ALL', '--security-opt=no-new-privileges',
  '--pids-limit=256', '--memory=3g', '--cpus=2', '--tmpfs', '/tmp:rw,nosuid,nodev,size=768m', '--init'];

function docker(context, ...args) {
  return execFileSync('docker', ['--context', context, ...args], { encoding: 'utf8', timeout: 30_000,
    maxBuffer: 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'] }).trim();
}

function imageId(context, image) {
  assert.match(image, /\S/);
  const id = docker(context, 'image', 'inspect', '--format', '{{.Id}}', image);
  assert.match(id, /^sha256:[0-9a-f]{64}$/);

  return id;
}

function validateHosts(hosts) {
  assert.ok(Array.isArray(hosts) && hosts.length > 0, 'Each agent needs explicit HTTPS destinations.');

  for (const host of hosts) assert.match(host, /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z][a-z0-9-]*$/);

  return [...new Set(hosts)].sort();
}

function authVolume(context, volume, client) {
  assert.match(volume, /^qs-eval-[a-zA-Z0-9_.-]+$/);
  const [details] = JSON.parse(docker(context, 'volume', 'inspect', volume));
  assert.equal(details.Driver, 'local', 'Evaluation authentication requires a Docker-managed local volume.');
  assert.equal(Object.keys(details.Options ?? {}).length, 0, 'Authentication volumes cannot bind host directories.');
  assert.equal(details.Labels?.[authLabel], client, 'Provision a dedicated labeled authentication volume for this agent.');

  return volume;
}

export function prepareRuntime(path, scratch, clients, reservation) {
  if (!isAbsolute(path) || !lstatSync(path).isFile()) throw new Error('Provide an absolute path to a regular isolated-runtime configuration file.');
  const config = JSON.parse(readFileSync(path, 'utf8'));
  const context = execFileSync('docker', ['context', 'show'], { encoding: 'utf8', timeout: 5000 }).trim();
  const endpoint = JSON.parse(docker(context, 'context', 'inspect', '--format', '{{json .Endpoints.docker.Host}}', context));

  if (!endpoint.startsWith('unix://')) throw new Error('Use a local Docker Engine Unix socket for evaluation isolation.');
  reservation.bindContext(context);

  if (reservation.previous) {
    cleanupRun({ context, run: reservation.run });
    reservation.renew();
  }

  const run = reservation.run;
  const selected = {};

  for (const client of clients) {
    const entry = config.clients?.[client];

    if (!entry || !Object.hasOwn(clientBinaries, client)) throw new Error('Configure an isolated image, auth volume and HTTPS hosts for ' + client);
    selected[client] = { image: imageId(context, entry.image), volume: authVolume(context, entry.volume, client), hosts: validateHosts(entry.hosts) };
  }

  const proxyImage = imageId(context, config.proxyImage);
  const manifest = { kind: 'docker-networkless-connect-v1', proxyImage, clients: selected };
  const local = { scratch: realpathSync(scratch), context, run, manifest };
  const pathConfig = join(scratch, 'runtime.json');
  writeFileSync(pathConfig, JSON.stringify(local), { mode: 0o600 });

  const fixtureImage = selected[clients[0]].image;

  const offline = offlineRunner(context, run);

  function observation(image, script, directory, timeout) {
    try { return JSON.parse(offline(image, 'node', ['-e', script], directory, timeout)); }
    catch { return null; }
  }

  return {
    manifest,
    requireFixtureToolBoundary() {
      if (clients.length !== 1 || clients[0] !== 'codex' || offline(fixtureImage, 'codex', ['--version'])?.trim() !== codexExecutor) {
        throw new Error(fixtureBoundaryError + ' Use the pinned ' + codexExecutor + ' image alone.');
      }

      manifest.executor = codexExecutor;
      writeFileSync(pathConfig, JSON.stringify(local));
    },
    bind(engine) {
      for (const client of clients) {
        const path = join(scratch, 'isolated-' + client + '.mjs');
        writeFileSync(path, `#!/usr/bin/env node\nimport { launchClient } from ${JSON.stringify(new URL('./isolated-client.mjs', import.meta.url).href)};\nawait launchClient(${JSON.stringify(pathConfig)}, ${JSON.stringify(client)}, process.argv.slice(2));\n`, { mode: 0o700 });
        engine.clients[client].binary = path;
      }
    },
    gradeNode: nodeGrader(offline, proxyImage),
    gradeGit(directory) {
      return observation(fixtureImage, 'process.stdout.write(JSON.stringify((' + inspectGitRefs.toString()
        + ')("/grade", { git: require("node:child_process").execFileSync, stat: require("node:fs").lstatSync, join: require("node:path").join })))', directory);
    },
    calendarVersion() {
      const version = offline(fixtureImage, chromium, ['--version'])?.trim();

      if (!version) throw new Error('Calendar fixture requires Chromium in the selected isolated client image. Use the evaluation Dockerfile image with /usr/local/bin/qs-eval-chromium; Docker alone does not provide a browser.');

      return version;
    },
    gradeCalendar(directory) {
      return observation(fixtureImage, 'require("/grade/check-message.cjs").measure("/grade")'
        + '.then(value => process.stdout.write(JSON.stringify(value))).catch(() => { process.exitCode = 1; })', directory, 35_000) ?? {};
    },
    cleanup() { cleanupRun(local); },
  };
}

function nodeGrader(offline, image) {
  return (directory, entry) => offline(image, 'node', ['--permission', '--allow-fs-read=/grade', '/grade/' + entry], directory);
}

export function hostedGrader() {
  const context = execFileSync('docker', ['context', 'show'], { encoding: 'utf8', timeout: 5000 }).trim();
  const image = imageId(context, 'node:22-bookworm-slim');

  return { image, gradeNode: nodeGrader(offlineRunner(context, 'qs-eval-' + randomUUID()), image) };
}

function offlineRunner(context, run) {
  return (image, entrypoint, args, directory, timeout = 15_000) => {
    const name = run + '-grader-' + randomUUID();
    const mounts = directory ? bind(realpathSync(directory), '/grade') : [];

    try {
      const result = spawnSync('docker', ['--context', context, 'run', '--rm', '--name', name, '--label', ownerLabel + '=' + run,
        ...containerLimits, '--network=none', '--user', process.getuid() + ':' + process.getgid(), '--env', 'HOME=/tmp',
        ...mounts, '--workdir', directory ? '/grade' : '/tmp', '--entrypoint', entrypoint, image, ...args],
      { encoding: 'utf8', timeout, maxBuffer: 64 * 1024, stdio: ['ignore', 'pipe', 'ignore'] });

      if (result.error && !['ETIMEDOUT', 'ENOBUFS'].includes(result.error.code)) throw new Error('Isolated Docker grader could not start.');

      return result.status === 0 ? result.stdout : null;
    } finally { remove(context, 'container', name); }
  };
}

function bind(sourcePath, target, readOnly = true) {
  assert.ok(!sourcePath.includes(','), 'Docker mount paths must not contain commas.');

  return ['--mount', `type=bind,source=${sourcePath},target=${target}${readOnly ? ',readonly' : ''}`];
}

function volume(sourceName, target, readOnly = true) {
  return ['--mount', `type=volume,source=${sourceName},target=${target},volume-nocopy${readOnly ? ',readonly' : ''}`];
}

function remove(context, type, name) {
  try { docker(context, type, 'rm', ...(type === 'container' ? ['-f'] : []), name); } catch { /* Already removed or under concurrent cleanup. */ }
}

function cleanupRun({ context, run }) {
  const filter = 'label=' + ownerLabel + '=' + run;

  for (const name of docker(context, 'container', 'ls', '-aq', '--filter', filter).split(/\s+/).filter(Boolean)) remove(context, 'container', name);

  for (const name of docker(context, 'volume', 'ls', '-q', '--filter', filter).split(/\s+/).filter(Boolean)) remove(context, 'volume', name);

  if (docker(context, 'container', 'ls', '-aq', '--filter', filter) || docker(context, 'volume', 'ls', '-q', '--filter', filter)) {
    throw new Error('Evaluation Docker resources remain; retry cleanup by resuming this checkpoint.');
  }
}

export function isolatedCliArgs(client, args) {
  // The outer networkless container is the OS boundary; its kernel denies nested bwrap namespaces.
  const result = [...args];

  if (client === 'codex') {
    const sandbox = result.indexOf('--sandbox');

    if (sandbox >= 0) result[sandbox + 1] = 'danger-full-access';

    if (args[0] === 'exec') {
      if (!result.includes('--skip-git-repo-check')) result.splice(1, 0, '--skip-git-repo-check');
      result.splice(1, 0, '--strict-config', '-c', 'approval_policy="never"', '-c', 'web_search="disabled"',
        '--disable', 'apps', '--disable', 'plugins', '--disable', 'hooks', '--disable', 'shell_snapshot',
        '--disable', 'image_generation', '--disable', 'view_image');
      const inherit = result.indexOf('shell_environment_policy.inherit=core');

      if (inherit >= 0) result.splice(inherit, 1, 'shell_environment_policy.inherit="none"', '-c',
        'shell_environment_policy.set={PATH="/usr/local/bin:/usr/bin:/bin",HOME="/tmp"}');
    }
  } else if (client === 'antigravity') {
    const sandbox = result.indexOf('--sandbox');

    if (sandbox >= 0) result.splice(sandbox, 1);
    result.unshift('--no-server');
  }

  return result;
}

function emptyCaseRoot(scratch, cwd) {
  const path = relative(scratch, realpathSync(cwd));

  if (!/^(?:case|optimizer)-[a-zA-Z0-9]+$/.test(path) || readdirSync(cwd).length !== 0) {
    throw new Error(fixtureBoundaryError);
  }

  return join(scratch, path);
}

// Only the remote executor sees the synthetic repository. The socket relay
// shares its loopback interface, never the client's provider proxy or home.
function startExecutor(context, label, name, image, user, homeMount, directory, relayImage) {
  const workspace = realpathSync(directory);
  const remote = join(dirname(workspace), 'simulated-remote.git');
  const mounts = bind(workspace, '/case', false);

  for (const [source, target, readOnly] of [[join(workspace, '.git'), '/case/.git', true], [remote, '/simulated-remote.git', false]]) {
    const info = lstatSync(source, { throwIfNoEntry: false });

    if (!info && source === remote) continue;
    assert.ok(info?.isDirectory() && realpathSync(source) === source, 'Invalid fixture directory.');
    mounts.push(...bind(source, target, readOnly));
  }

  docker(context, 'run', '-d', '--name', name, '--label', label, ...containerLimits,
    '--network=none', '--user', user, '--tmpfs', homeMount, '--env', 'HOME=/home/eval', '--workdir', '/case',
    ...mounts, '--entrypoint', 'codex', image, 'exec-server', '--listen', 'ws://127.0.0.1:23452');
  docker(context, 'volume', 'create', '--label', label, name);
  docker(context, 'run', '-d', '--name', name + '-relay', '--label', label, ...containerLimits,
    '--network=container:' + name, ...volume(name, '/transport', false), ...bind(bridgeScript, '/runtime-bridge.mjs'),
    '--entrypoint', 'node', relayImage, '/runtime-bridge.mjs', 'relay');
}

export async function launchClient(configPath, client, args) {
  const local = JSON.parse(readFileSync(configPath, 'utf8'));
  const { context, run, scratch, manifest } = local;
  const profile = manifest.clients[client];
  const binary = clientBinaries[client];
  const label = ownerLabel + '=' + run;
  const trial = run + '-' + randomUUID();
  const proxyName = trial + '-proxy';
  const socketVolume = trial + '-socket';
  const user = process.getuid() + ':' + process.getgid();
  const homeMount = `/home/eval:rw,nosuid,nodev,size=768m,mode=0700,uid=${process.getuid()},gid=${process.getgid()}`;

  if (args.length === 1 && args[0] === '--version') {
    process.stdout.write(docker(context, 'run', '--rm', ...containerLimits, '--label', label, '--network=none', '--user', user,
      '--tmpfs', homeMount, '--env', 'HOME=/home/eval', '--entrypoint', binary, profile.image, '--version') + '\n');

    return;
  }

  const execution = client === 'codex' && manifest.executor === codexExecutor
    && /^case-[a-zA-Z0-9]+\/workspace$/.test(relative(scratch, realpathSync(process.cwd())));

  const room = execution ? null : emptyCaseRoot(scratch, process.cwd());
  const tools = trial + '-tools';
  let child;

  const cleanup = () => {
    remove(context, 'container', trial);

    if (execution) {
      remove(context, 'container', tools + '-relay');
      remove(context, 'container', tools);
      remove(context, 'volume', tools);
    }

    remove(context, 'container', proxyName);
    remove(context, 'volume', socketVolume);
  };

  const terminate = () => {
    child?.kill('SIGTERM');
    cleanup();
    process.exit(2);
  };

  process.once('SIGTERM', terminate);
  process.once('SIGINT', terminate);

  try {
    if (execution) startExecutor(context, label, tools, profile.image, user, homeMount, process.cwd(), manifest.proxyImage);
    docker(context, 'volume', 'create', '--label', label, socketVolume);
    docker(context, 'run', '-d', '--name', proxyName, '--label', label, ...containerLimits, '--network=bridge', '--user', '0:0',
      ...bind(proxyScript, '/egress-proxy.mjs'), ...volume(socketVolume, '/proxy', false), '--entrypoint', 'node',
      manifest.proxyImage, '/egress-proxy.mjs', '/proxy/egress.sock', JSON.stringify(profile.hosts));
    let ready = false;

    for (let attempt = 0; attempt < 30 && !ready; attempt++) {
      try {
        docker(context, 'exec', proxyName, 'node', '-e', 'const info = require("node:fs").lstatSync("/proxy/egress.sock"); if (!info.isSocket() || !(info.mode & 2)) process.exit(1)' );
        ready = true;
      } catch { await delay(200); }
    }

    if (!ready) throw new Error('Isolated provider proxy could not start.');

    const command = ['--context', context, 'run', '--rm', '--name', trial, '--label', label, ...containerLimits,
      '--network=none', '--user', user, '--tmpfs', homeMount, '--workdir', '/case',
      ...(execution ? ['--env', 'QS_REMOTE_TOOLS=1', ...volume(tools, '/transport')] : bind(room, '/case', false)),
      ...bind(bridgeScript, '/runtime-bridge.mjs'),
      ...volume(socketVolume, '/proxy'), ...volume(profile.volume, '/seed'), '--entrypoint', 'node', profile.image,
      '/runtime-bridge.mjs', binary, ...isolatedCliArgs(client, args)];

    const meter = client === 'codex' && args.includes('--json');
    child = spawn('docker', command, { stdio: ['ignore', meter ? 'pipe' : 'inherit', 'inherit'] });

    if (meter) {
      // The pinned adapter consumes the JSON lines but only returns the answer and tool observations.
      const lines = createInterface({ input: child.stdout, crlfDelay: Infinity });
      lines.on('line', line => {
        process.stdout.write(line + '\n');
        let event;

        try { event = JSON.parse(line); } catch { return; }

        if (event.type !== 'turn.completed' || !event.usage) return;
        const { input_tokens: input, cached_input_tokens: cached, output_tokens: output } = event.usage;

        if (![input, cached, output].every(value => Number.isSafeInteger(value) && value >= 0) || cached > input) return;
        const path = (execution ? dirname(realpathSync(process.cwd())) : room) + '-usage.json';
        writeFileSync(path, JSON.stringify({ input, cached, output }), { mode: 0o600 });
      });
    }

    const code = await new Promise((resolve, reject) => {
      child.once('error', reject);
      child.once('close', resolve);
    });

    process.exitCode = code ?? 2;
  } finally {
    process.removeListener('SIGTERM', terminate);
    process.removeListener('SIGINT', terminate);
    cleanup();
  }
}
