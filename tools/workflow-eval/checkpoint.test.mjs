import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { hostname, tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { lockDirectory, openCheckpoint, reserveRuntime } from './checkpoint.mjs';

function scratch(t) {
  const directory = mkdtempSync(join(tmpdir(), 'qs-lock-test-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));

  return directory;
}

test('simultaneous recovery of one stale owner admits exactly one writer', { timeout: 10_000 }, async t => {
  const directory = scratch(t);
  const owner = spawnSync(process.execPath, ['-e', '']).pid;
  mkdirSync(join(directory, '.lock'));
  writeFileSync(join(directory, '.lock', 'owner.json'), JSON.stringify({ host: hostname(), pid: owner }));

  const program = `
    import { readSync } from 'node:fs';
    import { lockDirectory } from ${JSON.stringify(new URL('./checkpoint.mjs', import.meta.url).href)};
    const pause = () => readSync(0, Buffer.alloc(1));
    const probe = process.kill.bind(process);
    process.kill = (pid, signal) => {
      try { return probe(pid, signal); }
      catch (error) {
        if (error.code === 'ESRCH') { process.send('observed stale'); pause(); }
        throw error;
      }
    };
    try {
      const release = lockDirectory(process.argv[1]);
      process.send('acquired');
      pause();
      release();
    } catch { process.send('refused'); }
    process.disconnect();`;

  function contender() {
    const child = spawn(process.execPath, ['--input-type=module', '-e', program, directory], { stdio: ['pipe', 'ignore', 'inherit', 'ipc'] });
    t.after(() => child.kill());

    return child;
  }

  const first = contender();
  assert.equal((await once(first, 'message'))[0], 'observed stale');
  const second = contender();
  const [secondState] = await once(second, 'message');
  const firstResult = once(first, 'message');
  first.stdin.write('x');
  assert.equal((await firstResult)[0], 'acquired');

  if (secondState === 'observed stale') {
    const secondResult = once(second, 'message');
    second.stdin.write('x');
    assert.equal((await secondResult)[0], 'refused');
  } else {
    assert.equal(secondState, 'refused');
  }

  assert.throws(() => lockDirectory(directory), /already in use/);
  const released = once(first, 'exit');
  first.stdin.write('x');
  assert.deepEqual(await released, [0, null]);
  lockDirectory(directory)();
});

test('release cannot remove a new claim and ambiguous ownership stays locked', t => {
  const directory = scratch(t);
  const release = lockDirectory(directory);
  release();
  const current = lockDirectory(directory);
  release();
  assert.throws(() => lockDirectory(directory), /already in use/);
  current();

  mkdirSync(join(directory, '.lock', 'owner.json'), { recursive: true });
  assert.throws(() => lockDirectory(directory), /without a verifiable owner/);
  mkdirSync(join(directory, '.lock-claim'));
  assert.throws(() => lockDirectory(directory), /interrupted claim/);
});

test('a startup reservation preserves completed rows and rejects incompatible scores', async t => {
  const directory = scratch(t);
  const manifest = { evaluator: 'synthetic-current' };
  const reservation = reserveRuntime(directory, false);
  const checkpoint = openCheckpoint(directory, manifest, false, 4, true);
  const row = { checks: [{ pass: false, critical: true }] };
  await checkpoint.trial('synthetic', {}, () => row);

  const resumed = reserveRuntime(directory, true);
  assert.equal(resumed.run, reservation.run);
  assert.throws(() => openCheckpoint(directory, { evaluator: 'different' }, true, 4, true), /Checkpoint does not match/);
  const restored = openCheckpoint(directory, manifest, true, 4, true);
  assert.deepEqual(await restored.trial('synthetic', {}, () => assert.fail('Retrial of completed row')), row);
  assert.equal(restored.state.calls, 1);
});

test('legacy checkpoints can initialize their baseline only before the first call', async t => {
  const manifest = { mode: 'hillclimb' };
  const row = { checks: [{ pass: false }] };
  const interrupted = scratch(t);
  openCheckpoint(interrupted, manifest, false, 4);
  const initialized = openCheckpoint(interrupted, manifest, true, 4, false, [row]);
  assert.deepEqual(initialized.state.baseline, [row]);

  const underway = scratch(t);
  const checkpoint = openCheckpoint(underway, manifest, false, 4);
  await checkpoint.trial('synthetic', {}, () => row);
  const path = join(underway, 'checkpoint.json');
  const before = readFileSync(path, 'utf8');
  assert.throws(() => openCheckpoint(underway, manifest, true, 4, false, [row]), /original cached baseline/);
  assert.equal(readFileSync(path, 'utf8'), before);

  const resumed = openCheckpoint(underway, manifest, true, 4, false, null);
  assert.equal(resumed.state.baseline, null);
  assert.equal(resumed.state.calls, 1);
  assert.deepEqual(await resumed.trial('synthetic', {}, () => assert.fail('Retrial of completed row')), row);
});

test('an explicit empty baseline stays fixed even before the first call', t => {
  const manifest = { mode: 'hillclimb' };

  for (const baseline of [null, []]) {
    const directory = scratch(t);
    const checkpoint = openCheckpoint(directory, manifest, false, 4, false, baseline);
    assert.deepEqual(checkpoint.state.baseline, baseline);
    assert.equal(checkpoint.state.calls, 0);
    assert.throws(() => openCheckpoint(directory, manifest, true, 4, false, [{ checks: [] }]), /original cached baseline/);
    const resumed = openCheckpoint(directory, manifest, true, 4, false, baseline);
    assert.deepEqual(resumed.state.baseline, baseline);
  }
});
