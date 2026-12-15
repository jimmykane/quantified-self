import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const cli = fileURLToPath(new URL('./check.mjs', import.meta.url));
const root = resolve(dirname(cli), '../..');
const clean = 'export const limit = 5;\n';
const violation = 'export const params = enabled => ({ ...(enabled ? { limit: 5 } : {}) });\n';

function checkout(t) {
  const cwd = mkdtempSync(join(tmpdir(), 'qs-lint-'));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));

  const git = (...args) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();

  function write(file, source) {
    mkdirSync(dirname(join(cwd, file)), { recursive: true });
    writeFileSync(join(cwd, file), source);
  }

  function commit() {
    git('add', '.');
    git('commit', '--no-gpg-sign', '-qm', 'lint fixture');

    return git('rev-parse', 'HEAD');
  }

  function lint(base) {
    return spawnSync(process.execPath, [cli, '--base', base], { cwd, encoding: 'utf8' });
  }

  git('init', '-q');
  git('config', 'user.email', 'tests@example.invalid');
  git('config', 'user.name', 'Lint test');
  const config = JSON.parse(readFileSync(join(root, 'oxlint.anti-slop.json'), 'utf8'));

  for (const plugin of config.jsPlugins) plugin.specifier = resolve(root, plugin.specifier);
  write('oxlint.anti-slop.json', JSON.stringify(config));
  write('developers/playground.js', clean);
  write('tools/developers.test.mjs', clean);

  return { git, write, commit, lint };
}

test('existing findings stay outside the gate until their lines change, including across renames', t => {
  const { git, write, commit, lint } = checkout(t);
  const old = 'src/old name.ts';
  const file = 'src/new name.ts';
  write(old, violation + clean);
  write('scripts/deleted.js', violation);
  const base = commit();
  git('mv', old, file);
  git('rm', 'scripts/deleted.js');
  write(file, violation + clean.replace('5', '7'));
  const unrelated = lint(base);
  assert.equal(unrelated.status, 0, unrelated.stderr);
  write(file, violation.replace('5', '6') + clean);
  const changed = lint(base);
  assert.equal(changed.status, 1);
  assert.match(changed.stderr, /src\/new name.ts:1:.*anti-slop\(no-conditional-empty-object-spread\)/);
});

test('the entire branch, staged and untracked scripts are checked without linting vendor or agent code', t => {
  const { git, write, commit, lint } = checkout(t);
  const base = commit();
  write('functions/src/new.ts', violation);
  commit();
  write('shared/new.ts', violation);
  git('add', 'shared/new.ts');
  write('tools/check.mjs', violation);
  write('scripts/new.js', violation);
  write('vitest.config.ts', violation);
  write('developers/assets/echarts.min.js', violation);
  write('.agent/skills/example.ts', violation);
  write('tools/oxlint/anti-slop/example.ts', violation);
  const result = lint(base);
  assert.equal(result.status, 1, result.stderr);

  for (const path of ['functions/src/new.ts', 'shared/new.ts', 'tools/check.mjs', 'scripts/new.js', 'vitest.config.ts']) {
    assert.ok(result.stderr.includes(path + ':1:'), result.stderr);
  }

  assert.doesNotMatch(result.stderr, /echarts|example\.ts/);
  assert.match(lint('missing-ref').stderr, /Cannot compare anti-slop changes/);
});

test('a change inside a multiline finding counts, and unchanged portal code remains covered', t => {
  const { write, commit, lint } = checkout(t);
  const multiline = violation.replace('limit: 5', '\n  limit: 5,\n');
  write('src/component.ts', multiline);
  write('developers/playground.js', violation);
  const base = commit();
  write('src/component.ts', multiline.replace('5', '7'));
  const result = lint(base);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /src\/component.ts:1:/);
  assert.match(result.stderr, /developers\/playground.js:1:/);
});
