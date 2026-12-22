import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { lstatSync, mkdirSync, mkdtempSync, readFileSync, readlinkSync, realpathSync, renameSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { EMULATOR_SUITES } from './functions-emulator-suites.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const rulesSpecs = ['src/firestore.rules.spec.ts', 'src/storage.rules.spec.ts'];

const emulatorGroups = new Map(Object.entries(EMULATOR_SUITES).flatMap(([group, files]) =>
  files.map(file => [`functions/${file}`, group])));

const sourceExtension = /\.(?:[cm]?[jt]sx?|html|scss|css)$/;
const specExtension = /\.(?:spec\.ts|test\.mjs)$/;
const maxBlocks = 3;
const comparisonRef = 'refs/remotes/origin/develop';

class MissingComparisonRefError extends Error {}

function stem(file) {
  return file.replace(/\.(?:(?:emulator|integration)\.)?spec\.ts$|\.test\.mjs$|\.[^.]+$/, '');
}

function siblingSpecs(file, specs) {
  return specs.filter(spec => stem(spec) === stem(file));
}

// Prefer an exact spec, then the narrowest directory with existing specs.
function nearbySpecs(file, specs) {
  const siblings = siblingSpecs(file, specs);

  if (siblings.length) return siblings;

  let directory = dirname(file);

  while (directory !== '.') {
    const nearby = specs.filter(spec => spec.startsWith(`${directory}/`));

    if (nearby.length) return nearby;

    directory = dirname(directory);
  }

  return [];
}

export function selectChecks(changed, files) {
  const frontend = files.filter(file => file.endsWith('.spec.ts') && !file.startsWith('functions/') && !rulesSpecs.includes(file));

  const functions = files.filter(file => file.startsWith('functions/') && file.endsWith('.spec.ts') && !emulatorGroups.has(file)
    && !/\.(?:emulator|integration)\.spec\.ts$/.test(file));

  const tools = files.filter(file => file.startsWith('tools/') && file.endsWith('.test.mjs'));
  const frontendSpecs = new Set();
  const functionsSpecs = new Set();
  const toolSpecs = new Set();
  const groups = new Set();
  const sharedSources = new Set();
  const checks = new Map();
  const npm = (script, ...args) => checks.set(script, ['npm', 'run', script, ...args]);
  let frontendAll = false;
  let functionsAll = false;
  let frontendTypes = false;
  let functionsTypes = false;

  for (const file of changed) {
    if (/\.[cm]?[jt]sx?$/.test(file) || file === 'oxlint.anti-slop.json') npm('lint:anti-slop');

    if (rulesSpecs.includes(file) || /^(?:firestore|storage).*\.rules$/.test(file) || file === 'vitest.rules.config.ts') {
      npm('test:rules');
    } else if (file === 'firestore.indexes.json') {
      npm('test:stats-indexes');
      frontendSpecs.add('src/firestore-indexes.config.spec.ts');
    } else if (file === 'firebase.functions-test.json' || file === 'functions/vitest.emulators.config.ts' || file === 'tools/test-functions-emulators.mjs' || file === 'tools/functions-emulator-suites.mjs') {
      npm('test:emulator-coverage');
      npm('test:delivery-shards');
    } else if (file === 'package.json') {
      npm('test:workflows');
      npm('test:agent-docs');
    } else if (file === 'package-lock.json' || file === 'tsconfig.base.json') {
      npm('test:workflows');
      npm('test:public-snapshots');
      frontendAll = functionsAll = frontendTypes = functionsTypes = true;
    } else if (/^(?:angular\.json|vitest\.config\.ts|tsconfig\.json|src\/(?:tsconfig[^/]*\.json|test-setup\.ts))$/.test(file)) {
      npm('test:frontend-config');
      frontendAll = frontendTypes = true;
    } else if (/^functions\/(?:package(?:-lock)?\.json|tsconfig\.json|vitest\.config\.ts|src\/test-setup\.ts)$/.test(file)) {
      functionsAll = functionsTypes = true;
    } else if (/^tools\/frontend-test-environment(?:s|-reasons)\.json$/.test(file)) {
      npm('test:frontend-config');
      npm('test:frontend-policy');
    } else if (file === 'firebase.json' || file.startsWith('.github/') || file === 'lefthook.yml') {
      npm('test:workflows');
    } else if (file.endsWith('AGENTS.md') || file.startsWith('.agent/') || file.startsWith('.agents/') || file.startsWith('docs/')) {
      npm('test:agent-docs');
    } else if (file.startsWith('.codex/') || file.startsWith('.claude/')) {
      toolSpecs.add('tools/agent-stop-check.test.mjs');
    } else if ((file.startsWith('src/') || file.startsWith('scripts/')) && sourceExtension.test(file)) {
      for (const spec of nearbySpecs(file, frontend)) frontendSpecs.add(spec);

      if (specExtension.test(file)) npm('test:frontend-policy');
      else frontendTypes = true;
    } else if (file.startsWith('functions/src/')) {
      if (file.startsWith('functions/src/mcp/') || file === 'functions/src/scripts/mcp-contract.ts') npm('hooks:mcp:pre-push');

      for (const [spec, group] of emulatorGroups) {
        if (spec === file || (!specExtension.test(file) && stem(spec) === stem(file))) groups.add(group);
      }

      if (emulatorGroups.has(file) || /\.(?:emulator|integration)\.spec\.ts$/.test(file)) {
        npm('test:emulator-coverage');
      } else {
        for (const spec of nearbySpecs(file, functions)) functionsSpecs.add(spec);

        if (!specExtension.test(file)) functionsTypes = true;
      }
    } else if (file.startsWith('shared/') && sourceExtension.test(file)) {
      sharedSources.add(file);
      frontendTypes = functionsTypes = true;
    } else if (file.startsWith('tools/')) {
      const direct = file === 'tools/agent-stop-hook.mjs' ? ['tools/agent-stop-check.test.mjs'] : siblingSpecs(file, tools);
      const candidates = direct.length || dirname(file) === 'tools' ? direct : nearbySpecs(file, tools);

      for (const spec of candidates) toolSpecs.add(spec);
    } else if (file.startsWith('developers/')) {
      toolSpecs.add('tools/developers.test.mjs');
    } else if (file.startsWith('android/')) {
      for (const spec of tools.filter(path => path.startsWith('tools/android/'))) toolSpecs.add(spec);
    }
  }

  if (checks.has('test:agent-docs')) toolSpecs.delete('tools/agent-stop-check.test.mjs');

  if (checks.has('hooks:mcp:pre-push')) {
    functionsSpecs.delete('functions/src/mcp/tool-output-schemas.spec.ts');
    functionsSpecs.delete('functions/src/mcp/server.spec.ts');
    functionsTypes = false;

    if (functionsAll) {
      checks.delete('hooks:mcp:pre-push');
      checks.set('MCP contract', ['npm', '--prefix', 'functions', 'run', 'mcp:contract:check']);
    }
  }

  if (toolSpecs.size) checks.set('tool tests', ['node', '--test', ...[...toolSpecs].sort()]);

  if (frontendTypes) checks.set('frontend types', ['node', 'node_modules/typescript/bin/tsc', '--noEmit', '-p', 'src/tsconfig.app.json']);

  if (functionsTypes) checks.set('Functions types', ['node', 'functions/node_modules/typescript/bin/tsc', '--noEmit', '-p', 'functions/tsconfig.json']);

  if (frontendAll || frontendSpecs.size) checks.set('frontend tests', ['node', 'node_modules/vitest/vitest.mjs', 'run', ...(frontendAll ? [] : [...frontendSpecs].sort())]);

  if (functionsAll || functionsSpecs.size) checks.set('Functions tests', ['npm', '--prefix', 'functions', 'test', '--', ...(functionsAll ? [] : [...functionsSpecs].sort().map(file => file.slice('functions/'.length)))]);

  if (sharedSources.size && !frontendAll) checks.set('shared frontend tests', ['node', 'node_modules/vitest/vitest.mjs', 'related', '--run', ...sharedSources]);

  if (sharedSources.size && !functionsAll) checks.set('shared Functions tests', ['node', 'functions/node_modules/vitest/vitest.mjs', 'related', '--run', '--config', 'functions/vitest.config.ts', ...[...sharedSources].map(file => `../${file}`)]);

  for (const group of groups) checks.set(`emulators: ${group}`, ['npm', 'run', 'test:functions-emulators', '--', group]);

  return [...checks.values()];
}

function git(...args) {
  return execFileSync('git', args, { cwd: root, encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 });
}

function paths(...args) {
  return git(...args).split('\0').filter(Boolean);
}

function verifyStagedPaths() {
  const status = paths('status', '--porcelain=v1', '-z', '--no-renames', '--untracked-files=no');
  const divergent = [];

  for (const entry of status) {
    if (entry[0] === ' ') continue;

    const file = entry.slice(3);

    // A staged deletion can leave a working copy that Git now treats as untracked.
    if (entry[1] !== ' ' || (entry[0] === 'D' && lstatSync(join(root, file), { throwIfNoEntry: false }))) {
      divergent.push(JSON.stringify(file));
    }
  }

  if (divergent.length) {
    throw new Error(`Staged changes differ from the working tree for:\n${divergent.join('\n')}\nMake the working files match the index, or stage the working files you intend to verify, then retry.`);
  }
}

function snapshot() {
  const refs = git('for-each-ref', '--format=%(refname)', comparisonRef).trim().split('\n');

  if (!refs.includes(comparisonRef)) {
    throw new MissingComparisonRefError(`QS verification requires origin/develop. Run git fetch origin develop:${comparisonRef} in this checkout, then retry.`);
  }

  verifyStagedPaths();

  const base = git('merge-base', 'HEAD', comparisonRef).trim();
  const head = git('rev-parse', 'HEAD').trim();

  const changed = [...new Set([
    ...paths('diff', '--name-only', '--no-renames', '-z', base, '--'),
    ...paths('diff', '--cached', '--name-only', '--no-renames', '-z', base, '--'),
    ...paths('ls-files', '--others', '--exclude-standard', '-z'),
  ])].sort();

  const files = paths('ls-files', '--cached', '--others', '--exclude-standard', '-z')
    .filter(file => {
      if (!specExtension.test(file)) return false;

      const path = join(root, file);

      return lstatSync(path, { throwIfNoEntry: false })?.isFile() && realpathSync(path) === path;
    });

  const checks = selectChecks(changed, files);
  const hash = createHash('sha256').update(JSON.stringify([base, head, process.version, checks]));

  for (const file of changed) {
    const path = join(root, file);
    const stat = lstatSync(path, { throwIfNoEntry: false });
    hash.update(JSON.stringify([file, stat?.mode]));

    if (stat?.isFile() && realpathSync(path) === path) hash.update(readFileSync(path));

    if (stat?.isSymbolicLink() && realpathSync(dirname(path)) === dirname(path)) hash.update(readlinkSync(path));
  }

  return { checks, fingerprint: hash.digest('hex') };
}

function runChecks(checks) {
  const deadline = Date.now() + 19 * 60 * 1000;

  for (const [command, ...args] of checks) {
    const result = spawnSync(command === 'node' ? process.execPath : command, args, {
      cwd: root, env: { ...process.env, CI: 'true' }, encoding: 'utf8', timeout: Math.max(1, deadline - Date.now()),
      maxBuffer: 32 * 1024 * 1024,
    });

    if (result.status !== 0) {
      const output = (result.stdout ?? '') + (result.stderr ?? '');
      const log = join(mkdtempSync(join(tmpdir(), 'qs-stop-check-')), 'failure.log');
      writeFileSync(log, output, { mode: 0o600 });

      return `${[command, ...args].join(' ')} failed (${result.error?.message ?? result.signal ?? result.status}). Full output: ${log}\n${output.slice(-6000)}`;
    }
  }

  return null;
}

function readState(file) {
  try {
    return JSON.parse(readFileSync(file, 'utf8')) ?? {};
  } catch {
    // The cache is optional. Recheck instead of trusting an unreadable record.
    return {};
  }
}

function saveState(file, state) {
  try {
    const temporary = `${file}.${process.pid}.tmp`;
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(temporary, JSON.stringify(state));
    renameSync(temporary, file);

    return true;
  } catch {
    return false;
  }
}

function main(input) {
  const session = createHash('sha256').update(input.session_id ?? 'unknown-session').digest('hex');
  const directory = join(root, 'tmp', 'agent-stop-check');
  const stateFile = join(directory, `${session}.json`);
  const previous = readState(stateFile);
  let error;

  try {
    const { checks, fingerprint } = snapshot();

    if (!checks.length || previous.passed === fingerprint) return {};

    error = process.versions.node.split('.')[0] !== '22' ? 'Select the repository Node 22 runtime and retry.' : runChecks(checks);

    if (!error && snapshot().fingerprint !== fingerprint) {
      error = 'The checked inputs changed during verification. Run the checks on the latest changes.';
    }

    if (!error) {
      const cached = saveState(stateFile, { passed: fingerprint });
      const summary = checks.map(check => check.join(' ')).join('\n').slice(0, 2500);

      return { systemMessage: `QS verification passed:\n${summary}${cached ? '' : '\nResult cache unavailable; the next Stop will recheck.'}` };
    }
  } catch (failure) {
    error = failure.message;

    if (failure instanceof MissingComparisonRefError) {
      return { continue: false, stopReason: error, systemMessage: error };
    }
  }

  const previousBlocks = Number.isInteger(previous.blocks) ? previous.blocks : 0;
  const blocks = input.stop_hook_active ? previousBlocks + 1 : 1;
  const saved = saveState(stateFile, { blocks });

  if (blocks <= maxBlocks && (saved || !input.stop_hook_active)) {
    const finalAttempt = blocks === maxBlocks ? '\nThis is the last correction attempt. If a blocker remains, report the unresolved verification failure in your final response.' : '';
    console.error(`QS verification failed. Fix the cause and rerun the affected checks before stopping. Attempt ${blocks}/${maxBlocks}.${finalAttempt}\n${error}`);
    process.exitCode = 2;

    return;
  }

  const reason = saved ? `${maxBlocks} correction attempts` : 'the retry state became unavailable';

  const message = `QS verification is still failing after ${reason}. ${error}`;

  return { continue: false, stopReason: message, systemMessage: message };
}

function dispatchLegacyStop(input) {
  const dispatcher = join(root, 'tools/agent-stop-hook.mjs');

  const result = spawnSync(process.execPath, [dispatcher], {
    cwd: root, input: JSON.stringify(input), encoding: 'utf8', timeout: 1_190_000, maxBuffer: 8 * 1024 * 1024,
  });

  if (result.error || result.status === null) {
    const message = 'QS verification is unresolved: the registered worktree dispatcher could not complete.';

    return { continue: false, stopReason: message, systemMessage: message };
  }

  process.stdout.write(result.stdout ?? '');
  process.stderr.write(result.stderr ?? '');
  process.exitCode = result.status;
}

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const input = JSON.parse(readFileSync(0, 'utf8'));
    const legacy = input.hook_event_name === 'Stop' && process.argv[2] !== '--registered-worktree';
    const result = legacy ? dispatchLegacyStop(input) : main(input);

    if (result) console.log(JSON.stringify(result));
    else if (!legacy && !process.exitCode) console.log('{}');
  } catch (error) {
    console.error(`QS verification could not run: ${error.message}`);
    process.exitCode = 2;
  }
}
