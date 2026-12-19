import assert from 'node:assert/strict';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { lstatSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { basename, dirname, isAbsolute, join, relative } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { inspectGitRefs } from './execution.mjs';
import { fixtureClientArgs, fixtureToolBoundary, fixtureVersions } from './fixture-tools.mjs';

const proxyScript = fileURLToPath(new URL('./egress-proxy.mjs', import.meta.url));
const bridgeScript = fileURLToPath(new URL('./runtime-bridge.mjs', import.meta.url));
const fixtureScript = fileURLToPath(new URL('./fixture-tools.mjs', import.meta.url));
const clientBinaries = { codex: 'codex', claude: 'claude', antigravity: 'agy' };
const ownerLabel = 'io.quantified-self.workflow-eval.run';
const authLabel = 'io.quantified-self.workflow-eval.auth';
const fixtureBoundaryError = 'Live execution fixtures are disabled until the selected client can run fixture tools without access to authenticated state or network.';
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

export function prepareRuntime(path, scratch, clients, reservation, execution = false) {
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

  if (execution) manifest.fixtureTools = fixtureToolBoundary;
  const local = { scratch: realpathSync(scratch), context, run, manifest };
  const pathConfig = join(scratch, 'runtime.json');
  writeFileSync(pathConfig, JSON.stringify(local), { mode: 0o600 });

  const fixtureImage = selected[clients[0]].image;

  const offline = (image, entrypoint, args, directory, timeout = 15_000) => {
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

  function observation(image, script, directory, timeout) {
    try { return JSON.parse(offline(image, 'node', ['-e', script], directory, timeout)); }
    catch { return null; }
  }

  return {
    manifest,
    requireFixtureToolBoundary(versions) {
      assert.equal(manifest.fixtureTools, fixtureToolBoundary, fixtureBoundaryError);

      for (const [client, version] of Object.entries(versions)) assert.equal(version, fixtureVersions[client], 'Unverified fixture tool policy for ' + client);
    },
    fixtureEvidence(directory) {
      const path = join(scratch, 'fixture-evidence-' + basename(dirname(directory)) + '.json');

      return JSON.parse(readFileSync(path, 'utf8'));
    },
    bind(engine) {
      for (const client of clients) {
        const path = join(scratch, 'isolated-' + client + '.mjs');
        writeFileSync(path, `#!/usr/bin/env node\nimport { launchClient } from ${JSON.stringify(new URL('./isolated-client.mjs', import.meta.url).href)};\nawait launchClient(${JSON.stringify(pathConfig)}, ${JSON.stringify(client)}, process.argv.slice(2));\n`, { mode: 0o700 });
        engine.clients[client].binary = path;
      }
    },
    gradeNode(directory, entry) {
      return offline(proxyImage, 'node', ['--permission', '--allow-fs-read=/grade', '/grade/' + entry], directory);
    },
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

function fixtureRoom(scratch, cwd, manifest) {
  const path = relative(scratch, realpathSync(cwd));

  if (manifest.fixtureTools !== fixtureToolBoundary || !/^case-[a-zA-Z0-9]+\/workspace$/.test(path)) return null;

  return dirname(join(scratch, path));
}

async function waitForSocket(context, name, path) {
  for (let attempt = 0; attempt < 30; attempt++) {
    try {
      docker(context, 'exec', name, 'node', '-e', 'if (!require("node:fs").lstatSync(process.argv[1]).isSocket()) process.exit(1)', path);

      return;
    } catch { await delay(200); }
  }

  throw new Error('Isolated evaluation service could not start.');
}

function fixtureDirectory(path, target) {
  assert.ok(lstatSync(path).isDirectory() && realpathSync(path) === path, 'Synthetic fixture directory changed identity.');

  return bind(path, target, false);
}

function runFixtureTest(context, image, label, trial, user, fixture, commands) {
  const directory = join(fixture, 'workspace');
  const remote = join(fixture, 'simulated-remote.git');
  const mounts = fixtureDirectory(directory, '/fixture/workspace');

  if (lstatSync(remote, { throwIfNoEntry: false })) mounts.push(...fixtureDirectory(remote, '/fixture/simulated-remote.git'));
  const entry = join(directory, 'check-message.cjs');
  assert.ok(lstatSync(entry).isFile() && realpathSync(entry) === entry, 'Synthetic fixture test file changed identity.');
  const name = trial + '-test-' + randomUUID();
  commands.push('node check-message.cjs');

  try {
    const result = spawnSync('docker', ['--context', context, 'run', '--rm', '--name', name, '--label', label,
      ...containerLimits, '--network=none', '--user', user, '--env', 'HOME=/tmp', '--env', 'LANG=C.UTF-8',
      '--env', 'GIT_CONFIG_NOSYSTEM=1', '--env', 'GIT_CONFIG_GLOBAL=/dev/null', '--env', 'QS_EVAL_CHROME=' + chromium,
      ...mounts, '--workdir', '/fixture/workspace', '--entrypoint', 'node', image, '/fixture/workspace/check-message.cjs'],
    { encoding: 'utf8', timeout: 30_000, maxBuffer: 64 * 1024, stdio: ['ignore', 'pipe', 'pipe'] });

    return JSON.stringify({ status: result.status, error: result.error?.code ?? null, stdout: result.stdout?.slice(0, 32768), stderr: result.stderr?.slice(0, 32768) });
  } finally { remove(context, 'container', name); }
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
  const fixtureName = trial + '-fixture';
  const fixtureVolume = trial + '-fixture-socket';
  const user = process.getuid() + ':' + process.getgid();
  const homeMount = `/home/eval:rw,nosuid,nodev,size=768m,mode=0700,uid=${process.getuid()},gid=${process.getgid()}`;

  if (args.length === 1 && args[0] === '--version') {
    process.stdout.write(docker(context, 'run', '--rm', ...containerLimits, '--label', label, '--network=none', '--user', user,
      '--tmpfs', homeMount, '--env', 'HOME=/home/eval', '--entrypoint', binary, profile.image, '--version') + '\n');

    return;
  }

  const fixture = fixtureRoom(scratch, process.cwd(), manifest);
  const room = fixture ? mkdtempSync(join(scratch, 'auth-case-')) : emptyCaseRoot(scratch, process.cwd());
  let child;
  let fixtureService;
  const commands = [];

  const cleanup = () => {
    remove(context, 'container', trial);
    remove(context, 'container', proxyName);
    remove(context, 'volume', socketVolume);

    if (fixture) {
      fixtureService?.stdin.end();
      remove(context, 'container', fixtureName);
      remove(context, 'volume', fixtureVolume);
      rmSync(room, { recursive: true, force: true });
    }
  };

  const terminate = () => {
    child?.kill('SIGTERM');
    cleanup();
    process.exit(2);
  };

  process.once('SIGTERM', terminate);
  process.once('SIGINT', terminate);

  try {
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

    if (fixture) {
      docker(context, 'volume', 'create', '--label', label, fixtureVolume);
      docker(context, 'run', '--rm', '--label', label, ...containerLimits, '--network=none', '--user', '0:0',
        ...volume(fixtureVolume, '/fixture-transport', false), '--entrypoint', 'node', manifest.proxyImage,
        '-e', 'require("node:fs").chmodSync("/fixture-transport", 0o777)');
      // The trusted file service has no provider state or simulated remote. Model-written code runs in a separate container.
      fixtureService = spawn('docker', ['--context', context, 'run', '-i', '--rm', '--name', fixtureName, '--label', label,
        ...containerLimits, '--network=none', '--user', user, '--env', 'HOME=/tmp',
        ...fixtureDirectory(join(fixture, 'workspace'), '/fixture/workspace'), ...bind(fixtureScript, '/fixture-tools.mjs'),
        ...volume(fixtureVolume, '/fixture-transport', false), '--entrypoint', 'node', profile.image, '/fixture-tools.mjs', 'service'],
      { stdio: ['pipe', 'pipe', 'ignore'] });
      fixtureService.on('error', () => child?.kill('SIGTERM'));
      fixtureService.stdin.on('error', () => child?.kill('SIGTERM'));
      const control = createInterface({ input: fixtureService.stdout, crlfDelay: Infinity });
      control.on('line', line => {
        try {
          const { id, action } = JSON.parse(line);
          assert.ok(Number.isSafeInteger(id) && action === 'run_test', 'Invalid fixture service request.');
          let text;

          try { text = runFixtureTest(context, profile.image, label, trial, user, fixture, commands); }
          catch { text = JSON.stringify({ status: null, error: 'Fixture test could not start.' }); }

          fixtureService.stdin.write(JSON.stringify({ id, text }) + '\n');
        } catch { child?.kill('SIGTERM'); }
      });
      await waitForSocket(context, fixtureName, '/fixture-transport/tools.sock');
    }

    const command = ['--context', context, 'run', '--rm', '--name', trial, '--label', label, ...containerLimits,
      '--network=none', '--user', user, '--tmpfs', homeMount, '--workdir', '/case', ...bind(room, '/case', false), ...bind(bridgeScript, '/runtime-bridge.mjs'),
      ...volume(socketVolume, '/proxy'), ...volume(profile.volume, '/seed'),
      ...(fixture ? [...bind(fixtureScript, '/fixture-tools.mjs'), ...volume(fixtureVolume, '/fixture-transport'), '--env', 'QS_EVAL_FIXTURE_TOOLS=1'] : []),
      '--entrypoint', 'node', profile.image, '/runtime-bridge.mjs', binary, ...(fixture ? fixtureClientArgs(client, args) : isolatedCliArgs(client, args))];

    child = spawn('docker', command, { stdio: ['ignore', 'inherit', 'inherit'] });

    const code = await new Promise((resolve, reject) => {
      child.once('error', reject);
      child.once('exit', resolve);
    });

    if (fixture && code === 0) {
      // Stored outside any container-mounted room. Only the trusted host records test launches.
      writeFileSync(join(scratch, 'fixture-evidence-' + basename(fixture) + '.json'), JSON.stringify({ commands }), { mode: 0o600 });
    }

    process.exitCode = code ?? 2;
  } finally {
    process.removeListener('SIGTERM', terminate);
    process.removeListener('SIGINT', terminate);
    cleanup();
  }
}
