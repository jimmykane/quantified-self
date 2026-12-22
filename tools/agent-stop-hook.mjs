import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { linkSync, lstatSync, mkdirSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { isAbsolute, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

const sourceRoot = fileURLToPath(new URL('../', import.meta.url));
const verifier = 'tools/agent-stop-check.mjs';

function git(directory, ...args) {
  return execFileSync('git', ['-C', directory, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
}

function identity(directory) {
  const root = realpathSync(git(directory, 'rev-parse', '--show-toplevel'));
  const common = realpathSync(git(root, 'rev-parse', '--path-format=absolute', '--git-common-dir'));
  const gitDir = realpathSync(git(root, 'rev-parse', '--absolute-git-dir'));
  const branch = spawnSync('git', ['-C', root, 'symbolic-ref', '--quiet', 'HEAD'], { encoding: 'utf8' });

  if (branch.error || ![0, 1].includes(branch.status)) throw new Error('Could not establish the checkout reference.');

  const ref = branch.status === 0 ? branch.stdout.trim() : `detached:${git(root, 'rev-parse', 'HEAD')}`;

  return { root, common, gitDir, ref };
}

// The repository's common Git directory identifies all its linked worktrees.
// Share session bindings across these worktrees without writing to Git metadata.
function bindingPath(common, sessionId) {
  assert.match(sessionId, /\S/, 'A hook session ID is required.');

  const uid = process.getuid?.();
  const directory = join(tmpdir(), `qs-agent-stop-worktrees-${uid ?? 'local'}`);
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  const stat = lstatSync(directory);

  if (!stat.isDirectory() || (uid !== undefined && (stat.uid !== uid || (stat.mode & 0o077)))) {
    throw new Error('The local verification binding directory must be private and owner-controlled.');
  }

  const key = createHash('sha256').update(JSON.stringify([common, sessionId])).digest('hex');

  return join(directory, `${key}.json`);
}

function readBinding(path) {
  const stat = lstatSync(path, { throwIfNoEntry: false });

  if (!stat) return null;

  if (!stat.isFile() || stat.size > 64 * 1024) throw new Error('The worktree binding is invalid.');

  const binding = JSON.parse(readFileSync(path, 'utf8'));

  assert.ok(binding && Object.getPrototypeOf(binding) === Object.prototype, 'The worktree binding is invalid.');

  for (const key of ['root', 'common', 'gitDir', 'ref']) {
    assert.match(binding[key], /\S/, `The registered ${key} is missing or invalid.`);
  }

  return binding;
}

function writeBinding(path, binding, replace = false) {
  const temporary = `${path}.${process.pid}.tmp`;
  writeFileSync(temporary, JSON.stringify(binding), { mode: 0o600, flag: 'wx' });

  try {
    if (replace) renameSync(temporary, path);
    else linkSync(temporary, path);
  } catch (error) {
    if (replace || error.code !== 'EEXIST') throw error;
  } finally {
    rmSync(temporary, { force: true });
  }
}

function sameWorktree(left, right) {
  return left.root === right.root && left.common === right.common && left.gitDir === right.gitDir;
}

function sameCheckout(left, right) {
  return sameWorktree(left, right) && left.ref === right.ref;
}

function matchesRegistration(registered, current) {
  if (sameCheckout(registered, current)) return true;

  // A managed detached worktree can advance by creating commits. Keep its
  // registered ancestry, but do not follow a checkout to unrelated history.
  const detached = 'detached:';

  if (!sameWorktree(registered, current) || !registered.ref.startsWith(detached) || !current.ref.startsWith(detached)) return false;

  const ancestry = spawnSync('git', ['-C', current.root, 'merge-base', '--is-ancestor',
    registered.ref.slice(detached.length), current.ref.slice(detached.length)], { encoding: 'utf8' });

  if (ancestry.error || ![0, 1].includes(ancestry.status)) throw new Error('Could not verify the registered detached checkout ancestry.');

  return ancestry.status === 0;
}

function bindInstructions(sessionId) {
  return `To register an intentional checkout change before editing, run node tools/agent-stop-hook.mjs --bind-worktree <absolute-worktree-path> --session-id ${JSON.stringify(sessionId)} from a QS checkout containing this hook. Select only the checkout assigned to this conversation.`;
}

function unresolved(message, sessionId) {
  const detail = `QS verification is unresolved: ${message} ${bindInstructions(sessionId)}`;

  return { continue: false, stopReason: detail, systemMessage: detail };
}

function bindingFor(path, common) {
  const binding = readBinding(path);

  if (!binding) throw new Error('No worktree has been registered for this session.');

  if (binding.common !== common) throw new Error('The registered worktree belongs to another repository.');

  const current = identity(binding.root);

  if (!matchesRegistration(binding, current)) {
    throw new Error(`The registered checkout changed from ${binding.ref} at ${binding.root} to ${current.ref} at ${current.root}. No checks ran against the changed checkout.`);
  }

  return current;
}

function startSession(input, source, path) {
  const existing = readBinding(path);
  const candidate = existing ?? identity(input.cwd ?? source.root);

  if (candidate.common !== source.common) throw new Error('The session workspace belongs to another repository.');

  if (!existing) writeBinding(path, candidate);

  const selected = readBinding(path);
  assert.ok(selected && selected.common === source.common, 'The session workspace belongs to another repository.');

  return { hookSpecificOutput: {
    hookEventName: 'SessionStart',
    additionalContext: `QS Stop verification is registered to ${selected.ref} at ${selected.root}. ${bindInstructions(input.session_id)}`,
  } };
}

function stopSession(input, source, path) {
  const selected = bindingFor(path, source.common);
  const script = join(selected.root, verifier);

  if (!lstatSync(script, { throwIfNoEntry: false })?.isFile() || realpathSync(script) !== script) {
    throw new Error(`The registered worktree has no regular ${verifier}.`);
  }

  const result = spawnSync(process.execPath, [script, '--registered-worktree'], {
    cwd: selected.root, input: JSON.stringify({ ...input, cwd: selected.root }), encoding: 'utf8',
    timeout: 1_180_000, maxBuffer: 8 * 1024 * 1024,
  });

  if (result.error) throw result.error;

  if (result.status === null) throw new Error(`The registered verifier ended without a status (${result.signal}).`);

  if (!sameCheckout(selected, bindingFor(path, source.common))) throw new Error('The session binding changed during verification.');

  process.stdout.write(result.stdout ?? '');
  process.stderr.write(result.stderr ?? '');
  process.exitCode = result.status;
}

function runHook() {
  const input = JSON.parse(readFileSync(0, 'utf8'));

  try {
    const source = identity(sourceRoot);
    const path = bindingPath(source.common, input.session_id);

    if (input.hook_event_name === 'SessionStart') return startSession(input, source, path);

    if (input.hook_event_name === 'Stop') return stopSession(input, source, path);

    throw new Error(`Unsupported hook event: ${input.hook_event_name}`);
  } catch (error) {
    if (input.hook_event_name === 'SessionStart') {
      return { hookSpecificOutput: { hookEventName: 'SessionStart', additionalContext: `QS verification registration failed: ${error.message} ${bindInstructions(input.session_id)}` } };
    }

    return unresolved(error.message, input.session_id);
  }
}

function bindWorktree(args) {
  const { values } = parseArgs({ args, options: { 'bind-worktree': { type: 'string' }, 'session-id': { type: 'string' } } });
  const target = values['bind-worktree'];
  const sessionId = values['session-id'] ?? process.env.CODEX_SESSION_ID;

  if (!target || !isAbsolute(target)) throw new Error('Provide --bind-worktree with the absolute path of the intended checkout.');

  const source = identity(sourceRoot);
  const selected = identity(target);

  if (selected.common !== source.common) throw new Error('Cannot bind verification to a different repository.');

  writeBinding(bindingPath(source.common, sessionId), selected, true);
  console.log(`QS verification registered to ${selected.ref} at ${selected.root}.`);
}

try {
  if (process.argv.length > 2) bindWorktree(process.argv.slice(2));
  else {
    const result = runHook();

    if (result) console.log(JSON.stringify(result));
  }
} catch (error) {
  console.error(`QS verification could not run: ${error.message}`);
  process.exitCode = 2;
}
