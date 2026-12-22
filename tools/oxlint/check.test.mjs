import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, dirname, join, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const cli = fileURLToPath(new URL('./check.mjs', import.meta.url));
const root = resolve(dirname(cli), '../..');
const clean = 'export const limit = 5;\n';
const violation = 'export const params = enabled => ({ ...(enabled ? { limit: 5 } : {}) });\n';

test('the repository adoption baseline stays pinned to the first shared lint gate', () => {
  const adoption = readFileSync(join(root, 'tools/oxlint/adoption-revision'), 'utf8').trim();

  const introduction = execFileSync('git', ['log', '--diff-filter=A', '--reverse', '--format=%H', '--',
    'tools/oxlint/check.mjs'], { cwd: root, encoding: 'utf8' }).trim().split('\n')[0];

  assert.equal(adoption, introduction);
});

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

  function lint(base, env) {
    const args = base === undefined ? [] : ['--base', base];

    return spawnSync(process.execPath, [cli, ...args], { cwd, encoding: 'utf8', env });
  }

  function stagedLint() {
    return spawnSync(process.execPath, [cli, '--staged'], { cwd, encoding: 'utf8' });
  }

  function audit(launcher = cli, env) {
    const result = spawnSync(process.execPath, [launcher, '--full-audit'], { cwd, encoding: 'utf8', env });

    assert.ok(result.stdout, result.stderr);

    return { status: result.status, report: JSON.parse(result.stdout) };
  }

  function adopt() {
    write('adoption.txt', 'The lint gate starts here.\n');
    const revision = commit();
    write('tools/oxlint/adoption-revision', revision + '\n');
    commit();

    return revision;
  }

  git('init', '-q');
  git('config', 'user.email', 'tests@example.invalid');
  git('config', 'user.name', 'Lint test');
  const config = JSON.parse(readFileSync(join(root, 'oxlint.anti-slop.json'), 'utf8'));

  for (const plugin of config.jsPlugins) plugin.specifier = resolve(root, plugin.specifier);
  write('oxlint.anti-slop.json', JSON.stringify(config));
  write('developers/playground.js', clean);
  write('tools/developers.test.mjs', clean);

  return { cwd, git, write, commit, lint, stagedLint, audit, adopt };
}

function gitWithPathOutput(cwd, option, output) {
  const bin = join(cwd, '.git', 'test-bin');
  const path = process.env.PATH;
  mkdirSync(bin, { recursive: true });

  // Inject raw Git stdout without relying on the filesystem accepting non-UTF-8 names.
  writeFileSync(join(bin, 'git'), `#!/usr/bin/env node
const { execFileSync } = require('node:child_process');
const args = process.argv.slice(2);

if (args.includes('-z') && args.includes(${JSON.stringify(option)})) {
  process.stdout.write(Buffer.from(${JSON.stringify([...output])}));
} else {
  const env = { ...process.env, PATH: ${JSON.stringify(path)} };
  process.stdout.write(execFileSync('git', args, { env }));
}
`, { mode: 0o755 });

  return { ...process.env, PATH: [bin, path].join(delimiter) };
}

test('changed-line lint rejects invalid UTF-8 in changed and untracked Git paths', t => {
  const { cwd, git, write, commit, lint } = checkout(t);
  const file = 'src/renamed.ts';
  write(file, clean);
  const base = commit();
  git('update-ref', 'refs/remotes/origin/develop', base);

  const renamed = Buffer.concat([Buffer.from('R100\0src/old-'), Buffer.from([0xff]), Buffer.from(`.ts\0${file}\0`)]);
  const untracked = Buffer.concat([Buffer.from('src/new-'), Buffer.from([0xe2, 0x82]), Buffer.from('.ts\0')]);

  const cases = [
    ['--name-status', renamed, 'diff'],
    ['--others', untracked, 'ls-files'],
  ];

  for (const [option, paths, command] of cases) {
    const env = gitWithPathOutput(cwd, option, paths);
    delete env.QS_ANTI_SLOP_BASE;

    const result = lint(undefined, env);

    assert.equal(result.status, 1, result.stderr);
    assert.ok(result.stderr.includes(`Git ${command} returned a pathname with invalid UTF-8.`), result.stderr);
    assert.equal(result.stdout, '');
  }
});

test('full audit reports invalid UTF-8 as a discovery error', t => {
  const { cwd, commit, audit } = checkout(t);
  const head = commit();
  const paths = Buffer.concat([Buffer.from('src/ok.ts\0src/new-'), Buffer.from([0xff]), Buffer.from('.ts\0')]);
  const env = gitWithPathOutput(cwd, '--others', paths);
  const { status, report } = audit(cli, env);

  assert.equal(status, 2, JSON.stringify(report));
  assert.equal(report.head, head);
  assert.equal(report.selectedFiles, 0);
  assert.equal(report.checkedFiles, 0);
  assert.equal(report.lintedFiles, 0);
  assert.equal(report.lintFindings, 0);
  assert.deepEqual(report.parserErrors, []);
  assert.deepEqual(report.toolErrors, [
    { message: 'Git ls-files returned a pathname with invalid UTF-8. Anti-slop requires UTF-8 pathnames.' },
  ]);
});

test('both lint modes preserve valid UTF-8 and NUL-delimited paths', t => {
  const { write, commit, lint, audit } = checkout(t);
  const tracked = 'src/雪 trail \uFFFD.ts';
  const untracked = '\uFEFFnew\tfile\nwith a newline.mjs';
  write(tracked, clean);
  const base = commit();
  write(tracked, violation);
  write(untracked, violation);

  const changed = lint(base);

  assert.equal(changed.status, 1, changed.stderr);
  assert.ok(changed.stderr.includes(tracked + ':1:'), changed.stderr);
  assert.ok(changed.stderr.includes(untracked + ':1:'), changed.stderr);

  const { status, report } = audit();

  assert.equal(status, 1, JSON.stringify(report));
  assert.equal(report.selectedFiles, 4);
  assert.equal(report.checkedFiles, 4);
  assert.equal(report.lintedFiles, 4);
  assert.equal(report.lintFindings, 2);
  assert.deepEqual(report.parserErrors, []);
  assert.deepEqual(report.toolErrors, []);
});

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
  write('.agent/skills/install-anti-slop/assets/anti-slop/example.ts', violation);
  const result = lint(base);
  assert.equal(result.status, 1, result.stderr);

  for (const path of ['functions/src/new.ts', 'shared/new.ts', 'tools/check.mjs', 'scripts/new.js', 'vitest.config.ts']) {
    assert.ok(result.stderr.includes(path + ':1:'), result.stderr);
  }

  assert.doesNotMatch(result.stderr, /echarts|example\.ts/);
  assert.match(lint('missing-ref').stderr, /Cannot compare anti-slop changes/);
});

test('staged lint reads the index even when the working file and lint configuration differ', t => {
  const { cwd, git, write, commit, stagedLint } = checkout(t);
  const file = 'src/partially staged.ts';
  write(file, clean);
  commit();
  write(file, clean.replace('5', '7'));
  git('add', file);
  write(file, clean.replace('5', '7') + '\n' + violation);
  write('untracked.ts', violation);
  write('oxlint.anti-slop.json', 'unfinished config');

  const before = git('write-tree');
  const passed = stagedLint();
  assert.equal(passed.status, 0, passed.stderr);
  assert.match(passed.stdout, /checked 1 staged files/);
  assert.equal(git('write-tree'), before);
  assert.equal(readFileSync(join(cwd, file), 'utf8'), clean.replace('5', '7') + '\n' + violation);

  git('add', file);
  write(file, clean);
  const rejected = stagedLint();
  assert.equal(rejected.status, 1, rejected.stderr);
  assert.match(rejected.stderr, /src\/partially staged\.ts:.*no-conditional-empty-object-spread/);
  assert.equal(readFileSync(join(cwd, file), 'utf8'), clean);
  assert.match(git('show', ':' + file), /enabled \?/);
});

test('staged lint checks new and renamed files and retains changed-line filtering', t => {
  const { git, write, commit, stagedLint } = checkout(t);
  const original = 'src/legacy.ts';
  const renamed = 'src/renamed.ts';
  write(original, violation + '\n' + clean);
  write('developers/playground.js', violation);
  commit();
  git('mv', original, renamed);
  write(renamed, violation + '\n' + clean.replace('5', '7'));
  git('add', renamed);
  const passed = stagedLint();
  assert.equal(passed.status, 0, passed.stderr);

  write('src/new.ts', violation);
  git('add', 'src/new.ts');
  write('src/new.ts', clean);
  const rejected = stagedLint();
  assert.equal(rejected.status, 1, rejected.stderr);
  assert.match(rejected.stderr, /src\/new.ts:1:.*no-conditional-empty-object-spread/);
  assert.doesNotMatch(rejected.stderr, /renamed|developers/);
});

test('staged lint skips unrelated and excluded files and checks staged spacing boundaries', t => {
  const { git, write, commit, stagedLint } = checkout(t);
  const file = 'src/spacing.mjs';
  const source = 'export function run(enabled) {\n  if (enabled) {\n    prepare();\n  }\n\n  record();\n}\n';
  write(file, source);
  commit();
  write('notes.md', 'Documentation-only change');
  git('add', 'notes.md');
  write(file, source.replace('\n\n  record()', '\n  record()'));
  assert.equal(stagedLint().status, 0);

  write('.agent/example.ts', violation);
  git('add', '.agent/example.ts');
  const ignored = stagedLint();
  assert.equal(ignored.status, 0, ignored.stderr);

  git('add', file);
  write(file, source);
  const rejected = stagedLint();
  assert.equal(rejected.status, 1, rejected.stderr);
  assert.match(rejected.stderr, /src\/spacing.mjs:5:.*require-readable-spacing/);
});

test('the installed pre-commit hook checks ESLint fixes and preserves partial commits', t => {
  const { cwd, git, write, commit } = checkout(t);
  const file = 'src/partial.ts';
  const source = clean + '\n' + Array.from({ length: 10 }, (_, index) => `export const item${index} = ${index};\n`).join('');
  const fixed = source.replace('limit = 5', 'limit = 8');
  const pending = '\n' + violation;
  write(file, source);
  write('lefthook.yml', readFileSync(join(root, 'lefthook.yml'), 'utf8'));
  write('package.json', JSON.stringify({ scripts: {
    'credentials:check-staged-files': 'node -e ""',
    'lint:anti-slop': `node ${JSON.stringify(cli)}`,
  } }));
  const baseline = commit();
  const bin = join(cwd, '.git', 'test-bin');
  mkdirSync(bin);
  writeFileSync(join(bin, 'gitleaks'), '#!/bin/sh\nexit 0\n', { mode: 0o755 });
  writeFileSync(join(bin, 'npx'), `#!/usr/bin/env node
const fs = require('node:fs');
for (const file of process.argv.slice(3, -1)) {
  const data = fs.readFileSync(file, 'utf8');
  fs.writeFileSync(file, data.replace('limit = 7', 'limit = 8'));
}
`, { mode: 0o755 });
  const env = { ...process.env, PATH: [bin, process.env.PATH].join(delimiter) };
  execFileSync(join(root, 'node_modules/.bin/lefthook'), ['install'], { cwd, env });

  write(file, source.replace('limit = 5', 'limit = 7'));
  git('add', file);
  write(file, source.replace('limit = 5', 'limit = 7') + pending);
  const accepted = spawnSync('git', ['commit', '--no-gpg-sign', '-m', 'staged fix'], { cwd, env, encoding: 'utf8' });
  assert.equal(accepted.status, 0, accepted.stdout + accepted.stderr);
  assert.match(accepted.stdout + accepted.stderr, /Anti-slop checked 1 staged files/);
  assert.notEqual(git('rev-parse', 'HEAD'), baseline);
  assert.equal(git('show', 'HEAD:' + file), fixed.trimEnd());
  assert.equal(readFileSync(join(cwd, file), 'utf8'), fixed + pending);

  const head = git('rev-parse', 'HEAD');
  git('add', file);
  write(file, fixed);
  const rejected = spawnSync('git', ['commit', '--no-gpg-sign', '-m', 'staged violation'], { cwd, env, encoding: 'utf8' });
  assert.equal(rejected.status, 1, rejected.stdout + rejected.stderr);
  assert.match(rejected.stdout + rejected.stderr, /no-conditional-empty-object-spread/);
  assert.equal(git('rev-parse', 'HEAD'), head);
  assert.equal(git('show', ':' + file), (fixed + pending).trimEnd());
  assert.equal(readFileSync(join(cwd, file), 'utf8'), fixed);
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

test('spacing checks the unchanged statement after an inserted block', t => {
  const { write, commit, lint } = checkout(t);
  const file = 'src/spacing.mjs';
  write(file, 'export function run(enabled) {\n  record();\n}\n');
  const base = commit();
  const block = '  if (enabled) {\n    prepare();\n  }\n';
  write(file, 'export function run(enabled) {\n' + block + '  record();\n}\n');
  const result = lint(base);
  assert.equal(result.status, 1, result.stderr);
  assert.match(result.stderr, /src\/spacing.mjs:5:.*require-readable-spacing/);
  write(file, 'export function run(enabled) {\n' + block + '\n  record();\n}\n');
  assert.equal(lint(base).status, 0);
});

test('spacing checks a boundary where a required blank line was deleted', t => {
  const { write, commit, lint } = checkout(t);
  const file = 'src/spacing.mjs';
  const source = 'export function run(enabled) {\n  if (enabled) {\n    prepare();\n  }\n\n  record();\n}\n';
  write(file, source);
  const base = commit();
  write(file, source.replace('\n\n  record()', '\n  record()'));
  const result = lint(base);
  assert.equal(result.status, 1, result.stderr);
  assert.match(result.stderr, /src\/spacing.mjs:5:.*require-readable-spacing/);
});

test('spacing ignores an existing declaration finding when only its body changes', t => {
  const { write, commit, lint } = checkout(t);
  const file = 'src/legacy.mjs';
  const source = 'export const limit = 5;\nexport function calculate() {\n  return 5;\n}\n';
  const initial = commit();
  write(file, source);
  assert.match(lint(initial).stderr, /src\/legacy.mjs:2:.*require-readable-spacing/);
  const base = commit();
  write(file, source.replace('return 5', 'return 7'));
  const result = lint(base);
  assert.equal(result.status, 0, result.stderr);
});

test('a deletion boundary does not expose unchanged non-spacing findings', t => {
  const { write, commit, lint } = checkout(t);
  const file = 'src/legacy.mjs';
  const initial = commit();
  write(file, 'export const removed = 1;\n' + violation);
  assert.match(lint(initial).stderr, /no-conditional-empty-object-spread/);
  const base = commit();
  write(file, violation);
  const result = lint(base);
  assert.equal(result.status, 0, result.stderr);
});

test('release promotion checks post-adoption work without reclassifying legacy code as new', t => {
  const { write, commit, lint, adopt } = checkout(t);
  write('src/legacy.ts', violation);
  const release = commit();
  adopt();
  const legacy = lint(release);
  assert.equal(legacy.status, 0, legacy.stderr);

  write('src/feature.ts', violation);
  commit();
  const feature = lint(release);
  assert.equal(feature.status, 1, feature.stderr);
  assert.match(feature.stderr, /src\/feature.ts:1:/);
  assert.doesNotMatch(feature.stderr, /src\/legacy.ts:/);

  write('src/legacy.ts', violation.replace('5', '6'));
  const changed = lint(release);
  assert.equal(changed.status, 1, changed.stderr);
  assert.match(changed.stderr, /src\/legacy.ts:1:/);
});

test('post-adoption comparison bases retain the complete branch diff', t => {
  const { git, write, commit, lint, adopt } = checkout(t);
  commit();
  adopt();
  const base = git('rev-parse', 'HEAD');
  write('src/feature.ts', violation);
  commit();
  write('notes.txt', 'A later commit does not hide the earlier finding.\n');
  commit();
  const result = lint(base);
  assert.equal(result.status, 1, result.stderr);
  assert.match(result.stderr, /src\/feature.ts:1:/);
  assert.ok(result.stdout.includes('against ' + base.slice(0, 10)), result.stdout);
});

test('the portal remains fully checked even when it predates adoption', t => {
  const { write, commit, lint, adopt } = checkout(t);
  write('src/legacy.ts', violation);
  write('developers/playground.js', violation);
  const base = commit();
  adopt();
  const result = lint(base);
  assert.equal(result.status, 1, result.stderr);
  assert.match(result.stderr, /developers\/playground.js:1:/);
  assert.doesNotMatch(result.stderr, /src\/legacy.ts:/);
});

test('invalid, missing and divergent adoption history fails closed', t => {
  const { git, write, commit, lint, adopt } = checkout(t);
  const base = commit();
  adopt();
  write('tools/oxlint/adoption-revision', 'not-a-commit\n');
  assert.match(lint(base).stderr, /adoption revision must be a full Git commit SHA/);
  write('tools/oxlint/adoption-revision', 'a'.repeat(40) + '\n');
  assert.match(lint(base).stderr, /Cannot compare anti-slop changes/);

  git('checkout', '--', 'tools/oxlint/adoption-revision');
  const branch = git('branch', '--show-current');
  git('checkout', '-qb', 'side', base);
  write('side.txt', 'An unrelated branch is not an adoption baseline.\n');
  const side = commit();
  git('checkout', '-q', branch);
  write('tools/oxlint/adoption-revision', side + '\n');
  assert.match(lint(base).stderr, /adoption revision must be an ancestor of HEAD/);
  assert.match(lint('missing-ref').stderr, /Cannot compare anti-slop changes/);
});

test('full audit covers tracked, staged and untracked source once and respects existing exclusions', t => {
  const { cwd, git, write, commit, audit } = checkout(t);

  write('.gitignore', '/.worktrees/\n/dist/\n');
  write('src/legacy.ts', violation);
  write('scripts/deleted.js', violation);
  write('shared/deleted.ts', violation);
  write('developers/assets/echarts.min.js', 'export const = ;');

  const head = commit();

  git('worktree', 'add', '--detach', '.worktrees/other', head);
  write('.worktrees/other/extra.ts', 'export const = ;');
  write('dist/deleted.js', 'export const = ;');
  write('.agent/example.ts', 'export const = ;');
  rmSync(join(cwd, 'shared/deleted.ts'));
  rmSync(join(cwd, 'scripts'), { recursive: true });
  symlinkSync('dist', join(cwd, 'scripts'));
  symlinkSync('src/legacy.ts', join(cwd, 'link.ts'));
  write('shared/staged.ts', violation);
  git('add', 'shared/staged.ts');
  write('new file\nwith a newline.mjs', violation);

  const { status, report } = audit();

  assert.equal(status, 1, JSON.stringify(report));
  assert.equal(report.head, head);
  assert.equal(report.selectedFiles, 5);
  assert.equal(report.checkedFiles, 5);
  assert.equal(report.lintedFiles, 5);
  assert.equal(report.filesWithFindings, 3);
  assert.equal(report.lintFindings, 3);
  assert.deepEqual(report.findingsByRule, { 'anti-slop(no-conditional-empty-object-spread)': 3 });
  assert.equal(report.byArea.src.lintFindings, 1);
  assert.equal(report.byArea.shared.lintFindings, 1);
  assert.equal(report.byArea['(root)'].lintFindings, 1);
  assert.deepEqual(report.parserErrors, []);
  assert.deepEqual(report.toolErrors, []);
});

test('full audit separates a parser failure from rule findings and incomplete linting', t => {
  const { write, commit, audit } = checkout(t);

  write('src/bad.ts', "import * as logger from 'mock';\nimport * as logger from 'mock';\n");
  write('src/legacy.ts', violation);
  commit();

  const { status, report } = audit();

  assert.equal(status, 2, JSON.stringify(report));
  assert.equal(report.selectedFiles, 4);
  assert.equal(report.checkedFiles, 4);
  assert.equal(report.lintedFiles, 3);
  assert.equal(report.lintFindings, 1);
  assert.equal(report.parserErrors.length, 1);
  assert.equal(report.parserErrors[0].filename, 'src/bad.ts');
  assert.match(report.parserErrors[0].message, /already been declared/);
  assert.deepEqual(report.toolErrors, []);
});

test('full audit fails when discovery selects no source', t => {
  const { cwd, commit, audit } = checkout(t);

  rmSync(join(cwd, 'developers/playground.js'));
  rmSync(join(cwd, 'tools/developers.test.mjs'));
  commit();

  const { status, report } = audit();

  assert.equal(status, 2, JSON.stringify(report));
  assert.equal(report.selectedFiles, 0);
  assert.match(report.toolErrors[0].message, /No repository-owned JavaScript or TypeScript files selected/);
});

test('full audit fails closed on runner failures, malformed diagnostics and incomplete coverage', t => {
  const { cwd, write, commit, audit } = checkout(t);
  const fakeBin = 'node_modules/oxlint/bin/oxlint';
  const runner = join(cwd, 'tools/oxlint/check.mjs');

  const cases = [
    ["console.error('runner crashed'); process.exitCode = 4;", /status 4.*runner crashed/s],
    ["console.log('not JSON');", /JSON/],
    [
      'console.log(JSON.stringify({ number_of_files: 3, diagnostics: [{}] })); process.exitCode = 1;',
      /Malformed Oxlint diagnostics/,
    ],
    [
      'console.log(JSON.stringify({ number_of_files: 3, diagnostics: [] })); process.exitCode = 1;',
      /inconsistent exit status/,
    ],
    ['console.log(JSON.stringify({ number_of_files: 2, diagnostics: [] }));', /checked 2 of 3 files/],
  ];

  write('.gitignore', '/node_modules/\n');
  write('tools/oxlint/check.mjs', readFileSync(cli, 'utf8'));
  write('node_modules/oxlint/package.json', '{"name":"oxlint"}');
  commit();

  for (const [source, message] of cases) {
    write(fakeBin, source);

    const { status, report } = audit(runner);

    assert.equal(status, 2, JSON.stringify(report));
    assert.equal(report.selectedFiles, 3);
    assert.equal(report.checkedFiles, 0);
    assert.equal(report.lintFindings, 0);
    assert.deepEqual(report.parserErrors, []);
    assert.equal(report.toolErrors.length, 1);
    assert.match(report.toolErrors[0].message, message);
  }
});
