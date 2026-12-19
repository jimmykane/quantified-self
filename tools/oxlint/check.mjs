import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, lstatSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

const oxlint = fileURLToPath(new URL('bin/oxlint', import.meta.resolve('oxlint/package.json')));
const config = 'oxlint.anti-slop.json';
const maxBuffer = 64 * 1024 * 1024;
const script = /\.(?:[cm]?[jt]s|[jt]sx)$/i;

function git(...args) {
  return execFileSync('git', ['--literal-pathspecs', ...args], { encoding: 'utf8', maxBuffer });
}

function comparisonBase(ref) {
  try {
    const commit = git('rev-parse', '--verify', '--end-of-options', ref + '^{commit}').trim();

    return git('merge-base', 'HEAD', commit).trim();
  } catch {
    throw new Error(`Cannot compare anti-slop changes with ${ref}. Fetch the history or pass --base <revision>.`);
  }
}

function adoptionBase(base) {
  const file = 'tools/oxlint/adoption-revision';

  if (!existsSync(file)) return base;

  const revision = readFileSync(file, 'utf8').trim();

  if (!/^[a-f0-9]{40}$/.test(revision)) {
    throw new Error('Anti-slop adoption revision must be a full Git commit SHA.');
  }

  const adoption = comparisonBase(revision);

  if (adoption !== revision) {
    throw new Error('Anti-slop adoption revision must be an ancestor of HEAD. Fetch the complete history.');
  }

  // Release promotion must not introduce a retrospective gate on pre-adoption code.
  return git('merge-base', base, adoption).trim() === base ? adoption : base;
}

// Git returns NUL-delimited paths, with the original and new names for renames.
function selectFiles(base) {
  const full = ['developers', 'tools/developers.test.mjs'];
  const files = new Set(full);
  const modified = new Map();

  function add(file, original) {
    if (!script.test(file) || file.startsWith('developers/') || full.includes(file)) return;

    if (!lstatSync(file).isFile()) return;

    files.add(file);

    if (original && script.test(original)) modified.set(file, original);
  }

  const paths = git('diff', '--name-status', '-z', '--find-renames', '--diff-filter=AMRT', base, '--').split('\0');

  for (let i = 0; i < paths.length - 1;) {
    const status = paths[i++];
    const original = paths[i++];
    const renamed = status.startsWith('R');
    const file = renamed ? paths[i++] : original;

    add(file, renamed || status === 'M' ? original : undefined);
  }

  for (const file of git('ls-files', '--others', '--exclude-standard', '-z').split('\0')) add(file);

  return { files, modified };
}

// Only compute hunks for existing files that actually have findings.
function changedLines(base, file, original) {
  const diff = git('diff', '--find-renames', '--no-ext-diff', '--no-textconv', '--no-color',
    '--unified=0', '--inter-hunk-context=0', base, '--', original, file);

  const ranges = [];
  const spacingRanges = [];

  for (const [, start, count = '1'] of diff.matchAll(/^@@ -\d+(?:,\d+)? \+(\d+)(?:,(\d+))? @@/gm)) {
    const from = Number(start);

    if (count === '0') {
      // A deleted blank line leaves the following statement outside added-line ranges.
      spacingRanges.push([from + 1, from + 1]);
    } else {
      const to = from + Number(count) - 1;
      ranges.push([from, to]);
      spacingRanges.push([from, to + 1]);
    }
  }

  return { ranges, spacingRanges };
}

function relevantDiagnostics(diagnostics, base, modified) {
  const changes = new Map();

  return diagnostics.filter(({ code, filename, labels }) => {
    if (!modified.has(filename) || !labels?.length || !code) return true;

    if (!changes.has(filename)) {
      changes.set(filename, {
        ...changedLines(base, filename, modified.get(filename)),
        source: readFileSync(filename),
      });
    }

    const { ranges, spacingRanges, source } = changes.get(filename);

    return labels.some(({ span: { line, offset, length } }) => {
      if (code === 'anti-slop(require-readable-spacing)') {
        // Check the boundary before the statement, not its potentially unchanged body.
        return spacingRanges.some(([from, to]) => line >= from && line <= to);
      }

      const last = line + source.subarray(offset, offset + length).toString().split('\n').length - 1;

      return ranges.some(([from, to]) => line <= to && last >= from);
    });
  });
}

function main() {
  const { values } = parseArgs({ options: { base: { type: 'string' }, debug: { type: 'string' } } });
  const requested = values.base ?? process.env.QS_ANTI_SLOP_BASE ?? 'origin/develop';
  const base = adoptionBase(comparisonBase(/^0+$/.test(requested) ? 'origin/develop' : requested));
  const { files, modified } = selectFiles(base);
  const args = [oxlint, '--config', config, '--quiet'];

  if (values.debug === 'files') {
    execFileSync(process.execPath, [...args, '--debug=files', '--', ...files], { stdio: 'inherit' });

    return;
  }

  const result = spawnSync(process.execPath, [...args, '--format=json', '--', ...files], {
    encoding: 'utf8', maxBuffer,
  });

  if (result.error) throw result.error;

  if (result.stderr) process.stderr.write(result.stderr);

  const report = JSON.parse(result.stdout);

  if (result.status !== 0 && (result.status !== 1 || !report.diagnostics.length)) {
    throw new Error(`Oxlint failed (status ${result.status}).`);
  }

  const errors = relevantDiagnostics(report.diagnostics, base, modified);

  for (const { filename, labels, code, message } of errors) {
    const span = labels?.[0]?.span;
    console.error(`${filename}:${span?.line ?? 1}:${span?.column ?? 1}  ${code ?? 'Oxlint'}  ${message}`);
  }

  console.log(`Anti-slop checked ${report.number_of_files} files against ${base.slice(0, 10)} and found ${errors.length} errors.`);

  if (errors.length) process.exitCode = 1;
}

try {
  main();
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
