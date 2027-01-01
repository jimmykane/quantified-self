import { createHash, randomUUID } from 'node:crypto';
import { lstatSync, mkdirSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const receiptKey = 'QS_ENTRYPOINT_RECEIPT';
const maxAge = 15 * 60 * 1000;

function privateDirectory() {
  const directory = join(tmpdir(), `qs-entrypoints-${process.getuid()}`);
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  const stat = lstatSync(directory);

  if (!stat.isDirectory() || stat.uid !== process.getuid() || (stat.mode & 0o077)) {
    throw new Error('Unsafe verification directory');
  }

  return directory;
}

// Only the pinned launcher can publish a successful dry run. Claim it atomically
// before the next matching live invocation, even if that invocation later fails.
export async function runDeploy(args, launch) {
  const env = { ...process.env };
  delete env[receiptKey];
  const only = args.indexOf('--only');

  if (env.CI || only < 0 || !args[only + 1]?.split(',').some(t => t === 'functions' || t.startsWith('functions:'))
    || !args.includes('--project') || args.some(arg => arg.startsWith('--config') || arg === '-c')) {
    return launch(env);
  }

  const dry = args.includes('--dry-run');
  const id = randomUUID();
  let attempt;
  let current;
  let ready;

  try {
    const directory = privateDirectory();
    const scope = JSON.stringify([root, args.filter(arg => arg !== '--dry-run')]);
    current = join(directory, createHash('sha256').update(scope).digest('hex') + '.current');
    attempt = join(directory, id);
    const previous = lstatSync(current, { throwIfNoEntry: false }) ? readFileSync(current, 'utf8') : '';

    if (previous && !/^[0-9a-f-]{36}$/.test(previous)) throw new Error('Invalid entrypoint owner.');

    // Each dry run atomically supersedes its predecessor before launching.
    // Qualify the result by owner as well: a late rename can never replace a
    // newer result, even if ownership changed just after the publication check.
    if (dry) {
      writeFileSync(attempt, id, { mode: 0o600, flag: 'wx' });
      renameSync(attempt, current);
      ready = attempt + '.ready';

      if (previous) rmSync(join(directory, previous + '.ready'), { force: true });
      env[receiptKey] = `record:${id}`;
    } else if (previous) {
      renameSync(join(directory, previous + '.ready'), attempt);

      if (readFileSync(current, 'utf8') === previous) env[receiptKey] = `compare:${id}`;
    }
  } catch {
    // Includes first-use cache misses. Never skip validation on an I/O failure.
    return launch(env);
  }

  try {
    const passed = await launch(env);

    if (passed && dry) {
      try {
        if (readFileSync(current, 'utf8') === id) renameSync(attempt, ready);
      } catch {
        console.warn('No reusable entrypoint result. The next deploy will run all probes.');
      }
    }

    return passed;
  } finally {
    rmSync(attempt, { force: true });
  }
}

function fingerprint(directory, env) {
  const hash = createHash('sha256');
  const context = Object.entries(env).filter(([key]) => key !== receiptKey).sort();
  hash.update(JSON.stringify([directory, process.execPath, process.version, context]));

  function add(path, installed = false) {
    const stat = lstatSync(path, { bigint: true });
    hash.update(JSON.stringify([path, Number(stat.mode)]));

    if (stat.isDirectory()) {
      for (const name of readdirSync(path).sort()) {
        if (name === '.bin' && path.endsWith('/node_modules')) continue;

        add(join(path, name), installed);
      }
    } else if (stat.isFile() && installed) {
      // Reinstalls, writes (even with restored mtimes) and replacements invalidate
      // the result without rereading both entire dependency trees on each pass.
      hash.update([stat.dev, stat.ino, stat.size, stat.ctimeNs, stat.mtimeNs].join(':'));
    } else if (stat.isFile()) {
      hash.update(String(stat.size) + ':');
      hash.update(readFileSync(path));
    } else {
      throw new Error('Unsupported entrypoint input');
    }
  }

  for (const path of ['firebase.json', '.firebase-tools-version', 'tools/firebase-cli.mjs', 'tools/functions-predeploy.mjs', 'tools/entrypoint-receipt.mjs',
    'package.json', 'package-lock.json', 'shared', 'functions/package.json', 'functions/package-lock.json',
    'functions/tsconfig.json', 'functions/src', 'functions/templates', 'functions/lib']) {
    add(join(directory, path));
  }

  for (const path of ['functions/node_modules', 'node_modules']) {
    add(realpathSync(join(directory, path)), true);
  }

  return hash.digest('hex');
}

export function verifyEntrypoints(directory, env, verify) {
  const match = /^(record|compare):([0-9a-f-]{36})$/.exec(env[receiptKey] ?? '');

  if (!match || env.CI) return verify();

  const [, mode, id] = match;
  let path;
  let before;

  try {
    path = join(privateDirectory(), id);
    before = fingerprint(directory, env);

    if (mode === 'compare') {
      const age = Date.now() - lstatSync(path).mtimeMs;

      if (age >= 0 && age < maxAge && readFileSync(path, 'utf8') === before) {
        console.log('Reusing the successful dry-run entrypoint checks for this identical build.');

        return;
      }
    }
  } catch {
    return verify();
  }

  verify();

  if (mode !== 'record') return;

  try {
    if (before === fingerprint(directory, env)) writeFileSync(path, before, { mode: 0o600, flag: 'wx' });
  } catch {
    // Successful validation still counts for this invocation. Do not publish a receipt.
  }
}
