import { createHash, randomUUID } from 'node:crypto';
import { existsSync, lstatSync, readFileSync, renameSync, writeFileSync, mkdirSync, rmdirSync, rmSync } from 'node:fs';
import { hostname } from 'node:os';
import { join } from 'node:path';

export function fingerprint(value) {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex');
}

export function atomicWrite(path, text) {
  const temporary = path + '.' + randomUUID() + '.tmp';
  writeFileSync(temporary, text, { mode: 0o600, flag: 'wx' });
  renameSync(temporary, path);
}

function readOwner(path) {
  const file = join(path, 'owner.json');

  if (!lstatSync(path).isDirectory() || !existsSync(file) || !lstatSync(file).isFile()) {
    throw new Error('Evaluation directory has a lock without a verifiable owner.');
  }

  const owner = JSON.parse(readFileSync(file, 'utf8'));

  if (!owner || !Number.isInteger(owner.pid) || owner.pid < 1 || owner.pid > 0x7fffffff) {
    throw new Error('Evaluation directory has a lock without a verifiable owner.');
  }

  return owner;
}

function reclaim(path) {
  const previous = readOwner(path);

  if (previous.host !== hostname()) throw new Error('Evaluation directory is locked on another host.');

  try {
    process.kill(previous.pid, 0);
    throw new Error('Evaluation directory is already in use.');
  } catch (failure) {
    if (failure.code !== 'ESRCH') throw failure;
  }

  rmSync(path, { recursive: true });
}

// Serialize owner inspection and replacement. A process killed during a claim leaves an ambiguous guard.
export function lockDirectory(directory) {
  const path = join(directory, '.lock');
  const claim = join(directory, '.lock-claim');
  const token = randomUUID();

  try {
    mkdirSync(claim, { mode: 0o700 });
  } catch (error) {
    if (error.code !== 'EEXIST') throw error;
    throw new Error('Evaluation directory is being claimed or has an interrupted claim.');
  }

  try {
    // A symlink or partial lock must fail closed even when its destination is missing.
    if (lstatSync(path, { throwIfNoEntry: false })) reclaim(path);
    mkdirSync(path, { mode: 0o700 });
    writeFileSync(join(path, 'owner.json'), JSON.stringify({ host: hostname(), pid: process.pid, token }), { mode: 0o600, flag: 'wx' });
  } finally {
    rmdirSync(claim);
  }

  return () => {
    if (existsSync(path) && readOwner(path).token === token) rmSync(path, { recursive: true });
  };
}

export function openCheckpoint(directory, manifest, resume, budget) {
  const path = join(directory, 'checkpoint.json');
  const digest = fingerprint(manifest);

  if (resume && !lstatSync(path).isFile()) throw new Error('Checkpoint must be a regular file.');

  const state = resume ? JSON.parse(readFileSync(path, 'utf8'))
    : { schema: 1, manifest, digest, trials: {}, proposals: {}, calls: 0 };

  if (state.schema !== 1 || state.digest !== digest || fingerprint(state.manifest) !== digest) {
    throw new Error('Checkpoint does not match the selected revisions, models, clients, evaluator, cases or optimizer.');
  }

  if (!resume && existsSync(path)) throw new Error('Use --resume for an existing checkpoint.');
  let calls = 0;
  const save = () => atomicWrite(path, JSON.stringify(state, null, 2) + '\n');
  save();

  return {
    state,
    save,
    reserve() {
      if (calls >= budget) return false;
      calls++;
      state.calls++;
      save();

      return true;
    },
    async trial(key, label, work) {
      const previous = state.trials[key];

      if (previous && !previous.error) return previous;

      if (!this.reserve()) return { ...label, error: 'Session budget exhausted; resume to continue' };
      const row = await work();
      state.trials[key] = row;
      save();

      return row;
    },
    async proposal(key, work) {
      if (Object.hasOwn(state.proposals, key)) return state.proposals[key];

      if (!this.reserve()) throw new Error('Session budget exhausted; resume to continue');
      const proposal = await work();
      state.proposals[key] = proposal;
      save();

      return proposal;
    },
  };
}
