import { spawn } from 'node:child_process';
import { cpSync, existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { connect, createServer } from 'node:net';
import { once } from 'node:events';
import { createInterface } from 'node:readline';
import { join } from 'node:path';

// This process runs inside the network-less client container. Only the Unix
// socket shared with the trusted egress proxy can reach provider HTTPS.
const home = '/home/eval';
const binary = process.argv[2];
const fixture = process.env.QS_EVAL_FIXTURE_TOOLS === '1' ? await import('./fixture-tools.mjs') : null;

mkdirSync(home, { recursive: true, mode: 0o700 });

cpSync('/seed', home, { recursive: true, dereference: false, filter: path => {
  const info = lstatSync(path);

  if (fixture && !fixture.fixtureSeedAllowed(binary, path, info.isDirectory())) return false;

  return (info.isFile() || info.isDirectory()) && !path.endsWith('/evaluation-credentials.json');
} });

const sockets = new Set();

const server = createServer(socket => {
  const upstream = connect({ path: '/proxy/egress.sock' });
  sockets.add(socket);
  sockets.add(upstream);
  socket.on('close', () => { sockets.delete(socket); upstream.destroy(); });
  upstream.on('close', () => { sockets.delete(upstream); socket.destroy(); });
  socket.on('error', () => socket.destroy());
  upstream.on('error', () => socket.destroy());
  socket.pipe(upstream);
  upstream.pipe(socket);
});

server.listen(0, '127.0.0.1');

await once(server, 'listening');

const proxy = 'http://127.0.0.1:' + server.address().port;

const env = { PATH: process.env.PATH, HOME: home, TMPDIR: '/tmp', LANG: 'C.UTF-8', TERM: 'dumb',
  CODEX_HOME: home + '/.codex', CLAUDE_CONFIG_DIR: home + '/.claude', XDG_CONFIG_HOME: home + '/.config',
  GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null',
  HTTPS_PROXY: proxy, HTTP_PROXY: proxy, ALL_PROXY: proxy, https_proxy: proxy, http_proxy: proxy, all_proxy: proxy,
  DISABLE_UPDATES: '1', grpc_proxy: proxy, NO_PROXY: '127.0.0.1,localhost', no_proxy: '127.0.0.1,localhost' };

const authPath = '/seed/evaluation-credentials.json';

if (fixture && binary === 'agy') {
  const directory = join(home, '.gemini', 'config');
  mkdirSync(directory, { recursive: true });
  rmSync(join(directory, 'plugins'), { recursive: true, force: true });
  writeFileSync(join(directory, 'mcp_config.json'), JSON.stringify(fixture.antigravityFixtureMcpConfig), { mode: 0o600 });
}

const permittedCredentials = { codex: ['OPENAI_API_KEY', 'CODEX_ACCESS_TOKEN'], claude: ['ANTHROPIC_API_KEY', 'CLAUDE_CODE_OAUTH_TOKEN'],
  agy: ['GEMINI_API_KEY', 'AGY_ADC_AUTH', 'GOOGLE_CLOUD_QUOTA_PROJECT', 'GOOGLE_CLOUD_LOCATION'] };

const credentials = existsSync(authPath) ? JSON.parse(readFileSync(authPath, 'utf8')) : {};

if (fixture && binary === 'agy') {
  const settingsPath = '/seed/.gemini/antigravity-cli/settings.json';
  const info = lstatSync(settingsPath, { throwIfNoEntry: false });

  if (info && (!info.isFile() || info.size > 1024 * 1024)) throw new Error('Unsupported Antigravity profile settings.');
  fixture.requireAgySubscription(info ? JSON.parse(readFileSync(settingsPath, 'utf8')) : {}, credentials);
}

for (const [name, value] of Object.entries(credentials)) {
  if (!permittedCredentials[binary]?.includes(name) || !value || String(value) !== value) throw new Error('Unsupported evaluation credential configuration.');
  env[name] = value;
}

// Keep recognizable credential values out of the model stream before it reaches reports or the optimizer.
// This defense is limited to plaintext configuration fields; use only dedicated evaluation profiles.
const secrets = new Set();

function collect(value, key = '') {
  if (value !== null && Object(value) === value) {
    for (const [name, entry] of Object.entries(value)) collect(entry, name);
  } else if (String(value) === value && value.length >= 8 && /token|password|secret|api.?key|authorization/i.test(key)) {
    secrets.add(value);
    secrets.add(JSON.stringify(value).slice(1, -1));
  }
}

function scan(directory, depth = 0) {
  if (depth > 8) return;

  for (const name of readdirSync(directory)) {
    const path = join(directory, name);
    const info = lstatSync(path);

    if (info.isDirectory()) scan(path, depth + 1);
    else if (info.isFile() && info.size <= 1024 * 1024 && /(?:auth|credential|token|key|settings|config).*\.json$/i.test(name)) {
      try { collect(JSON.parse(readFileSync(path, 'utf8'))); } catch { /* Non-JSON client state. */ }
    }
  }
}

scan('/seed');

if (existsSync(authPath)) collect(JSON.parse(readFileSync(authPath, 'utf8')));

const child = spawn(binary, process.argv.slice(3), { env, stdio: ['inherit', 'pipe', 'pipe'] });
let boundaryViolation = false;

function forward(input, output) {
  const lines = createInterface({ input, crlfDelay: Infinity });
  lines.on('line', text => {
    if (fixture && input === child.stdout && text.startsWith('{')) {
      try {
        if (!fixture.fixtureEventAllowed(binary === 'agy' ? 'antigravity' : binary, JSON.parse(text))) {
          boundaryViolation = true;
          child.kill('SIGTERM');

          return;
        }
      } catch { /* The shared parser rejects malformed client output. */ }
    }

    let safe = text;

    for (const secret of secrets) safe = safe.replaceAll(secret, '[REDACTED]');
    output.write(safe + '\n');
  });

  return once(lines, 'close');
}

const forwarded = [forward(child.stdout, process.stdout), forward(child.stderr, process.stderr)];

for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => child.kill(signal));

try {
  const [code] = await once(child, 'exit');
  await Promise.all(forwarded);
  process.exitCode = boundaryViolation ? 78 : code ?? 1;
} catch { process.exitCode = 1; }
finally {
  for (const socket of sockets) socket.destroy();
  server.close();
}
