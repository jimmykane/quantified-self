import { spawn } from 'node:child_process';
import { chmodSync, cpSync, existsSync, lstatSync, mkdirSync, readFileSync, readdirSync } from 'node:fs';
import { connect, createServer } from 'node:net';
import { once } from 'node:events';
import { createInterface } from 'node:readline';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

const sockets = new Set();
const transport = '/transport/exec.sock';

function relay(target) {
  return createServer(socket => {
    const upstream = connect(target);

    for (const stream of [socket, upstream]) {
      sockets.add(stream);
      stream.on('close', () => sockets.delete(stream));
      stream.on('error', () => { socket.destroy(); upstream.destroy(); });
    }

    socket.pipe(upstream).pipe(socket);
  });
}

if (process.argv[2] === 'relay') {
  const endpoint = { host: '127.0.0.1', port: 23452 };

  for (let count = 0; ; count++) {
    const probe = connect(endpoint);

    try { await once(probe, 'connect'); break; }
    catch (error) {
      if (count >= 40) throw error;
      await delay(100);
    } finally { probe.destroy(); }
  }

  const listener = relay(endpoint).listen(transport);
  await once(listener, 'listening');
  chmodSync(transport, 0o666);
  await once(listener, 'close');
  process.exit(0);
}

// This process runs inside the network-less client container. Only the Unix
// socket shared with the trusted egress proxy can reach provider HTTPS.
const home = '/home/eval';

mkdirSync(home, { recursive: true, mode: 0o700 });

cpSync('/seed', home, { recursive: true, dereference: false, filter: path => {
  const info = lstatSync(path);

  return (info.isFile() || info.isDirectory()) && !path.endsWith('/evaluation-credentials.json');
} });

const server = relay({ path: '/proxy/egress.sock' });

server.listen(0, '127.0.0.1');

await once(server, 'listening');

const proxy = 'http://127.0.0.1:' + server.address().port;

const env = { PATH: process.env.PATH, HOME: home, TMPDIR: '/tmp', LANG: 'C.UTF-8', TERM: 'dumb',
  CODEX_HOME: home + '/.codex', CLAUDE_CONFIG_DIR: home + '/.claude', XDG_CONFIG_HOME: home + '/.config',
  GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null',
  HTTPS_PROXY: proxy, HTTP_PROXY: proxy, ALL_PROXY: proxy, https_proxy: proxy, http_proxy: proxy, all_proxy: proxy,
  DISABLE_UPDATES: '1', grpc_proxy: proxy, NO_PROXY: '127.0.0.1,localhost', no_proxy: '127.0.0.1,localhost' };

const binary = process.argv[2];
let executor;

if (binary === 'codex') {
  mkdirSync(env.CODEX_HOME, { recursive: true, mode: 0o700 });
  env.CODEX_EXEC_SERVER_URL = 'none';

  if (process.env.QS_REMOTE_TOOLS === '1') {
    for (let count = 0; !existsSync(transport) && count < 50; count++) await delay(100);

    if (!lstatSync(transport).isSocket()) throw new Error('Offline executor unavailable.');
    executor = relay({ path: transport }).listen(23452, '127.0.0.1');
    await once(executor, 'listening');
    env.CODEX_EXEC_SERVER_URL = 'ws://127.0.0.1:23452';
  }
}

const authPath = '/seed/evaluation-credentials.json';

const permittedCredentials = { codex: ['CODEX_API_KEY', 'OPENAI_API_KEY', 'CODEX_ACCESS_TOKEN'], claude: ['ANTHROPIC_API_KEY', 'CLAUDE_CODE_OAUTH_TOKEN'],
  agy: ['GEMINI_API_KEY', 'AGY_ADC_AUTH', 'GOOGLE_CLOUD_QUOTA_PROJECT', 'GOOGLE_CLOUD_LOCATION'] };

if (existsSync(authPath)) {
  const credentials = JSON.parse(readFileSync(authPath, 'utf8'));

  for (const [name, value] of Object.entries(credentials)) {
    if (!permittedCredentials[binary]?.includes(name) || !value || String(value) !== value) throw new Error('Unsupported evaluation credential configuration.');
    env[name] = value;
  }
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

function forward(input, output) {
  const lines = createInterface({ input, crlfDelay: Infinity });
  lines.on('line', text => {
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
  process.exitCode = code ?? 1;
} catch { process.exitCode = 1; }
finally {
  for (const socket of sockets) socket.destroy();
  server.close();
  executor?.close();
}
