import { isUtf8 } from 'node:buffer';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

const config = 'oxlint.anti-slop.json';
const maxBuffer = 64 * 1024 * 1024;
const batchSize = 128;
const script = /\.(?:[cm]?[jt]s|[jt]sx)$/i;

function lintArgs() {
  const oxlint = fileURLToPath(new URL('bin/oxlint', import.meta.resolve('oxlint/package.json')));

  return [oxlint, '--config', config, '--quiet'];
}

function gitOutput(...args) {
  return execFileSync('git', ['--literal-pathspecs', ...args], { maxBuffer });
}

function git(...args) {
  return gitOutput(...args).toString('utf8');
}

function gitPaths(...args) {
  const output = gitOutput(...args);

  if (!isUtf8(output)) {
    throw new Error(`Git ${args[0]} returned a pathname with invalid UTF-8. Anti-slop requires UTF-8 pathnames.`);
  }

  return output.toString('utf8').split('\0').slice(0, -1);
}

function isSourceFile(file) {
  return script.test(file) && lstatSync(file, { throwIfNoEntry: false })?.isFile();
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
function selectFiles(base, tree) {
  const full = tree ? [] : ['developers', 'tools/developers.test.mjs'];
  const files = new Set(full);
  const modified = new Map();

  function add(file, original) {
    if (tree ? !script.test(file) : file.startsWith('developers/') || full.includes(file) || !isSourceFile(file)) return;

    files.add(file);

    if (original && script.test(original) && !file.startsWith('developers/') && file !== 'tools/developers.test.mjs') {
      modified.set(file, original);
    }
  }

  const revisions = tree ? [base, tree] : [base];
  const paths = gitPaths('diff', '--name-status', '-z', '--find-renames', '--diff-filter=AMRT', ...revisions, '--');
  const untracked = tree ? [] : gitPaths('ls-files', '--others', '--exclude-standard', '-z');

  for (let i = 0; i < paths.length;) {
    const status = paths[i++];
    const original = paths[i++];
    const renamed = status.startsWith('R');
    const file = renamed ? paths[i++] : original;

    add(file, renamed || status === 'M' ? original : undefined);
  }

  for (const file of untracked) add(file);

  return { files, modified };
}

// Only compute hunks for existing files that actually have findings.
function changedLines(base, file, original, tree) {
  const revisions = tree ? [base, tree] : [base];

  const diff = git('diff', '--find-renames', '--no-ext-diff', '--no-textconv', '--no-color',
    '--unified=0', '--inter-hunk-context=0', ...revisions, '--', original, file);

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

function relevantDiagnostics(diagnostics, base, modified, tree, cwd = '.') {
  const changes = new Map();

  return diagnostics.filter(({ code, filename, labels }) => {
    if (!modified.has(filename) || !labels?.length || !code) return true;

    if (!changes.has(filename)) {
      changes.set(filename, {
        ...changedLines(base, filename, modified.get(filename), tree),
        source: readFileSync(join(cwd, filename)),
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

function auditFiles() {
  const { ignorePatterns = [] } = JSON.parse(readFileSync(config, 'utf8'));
  const exclusions = ignorePatterns.map(pattern => '--exclude=' + pattern);

  // Git applies the configured ignore patterns to tracked files only with --ignored.
  const trackedIgnored = exclusions.length
    ? new Set(gitPaths('ls-files', '--cached', '--ignored', '-z', ...exclusions))
    : new Set();

  const files = gitPaths('ls-files', '--cached', '--others', '--exclude-standard', '-z', ...exclusions);
  const directories = new Map([['.', true]]);

  // A tracked directory may have been replaced by a symlink in the worktree.
  function hasRealParent(file) {
    const parent = dirname(file);

    if (!directories.has(parent)) {
      directories.set(parent, hasRealParent(parent) && lstatSync(parent, { throwIfNoEntry: false })?.isDirectory());
    }

    return directories.get(parent);
  }

  return [...new Set(files)].filter(file =>
    !trackedIgnored.has(file) && hasRealParent(file) && isSourceFile(file));
}

function runLint(files, cwd) {
  const options = cwd ? ['--no-error-on-unmatched-pattern'] : [];

  return spawnSync(process.execPath, [...lintArgs(), '--format=json', ...options, '--', ...files], {
    cwd, encoding: 'utf8', maxBuffer,
  });
}

function validDiagnostic(diagnostic, files) {
  if (!diagnostic) return false;

  const { filename, severity, message, code, labels } = diagnostic;

  return files.has(filename) && severity === 'error'
    && message === String(message) && message.length > 0
    && (code === undefined || (code === String(code) && code.length > 0))
    && Array.isArray(labels) && labels.every(label =>
      Number.isInteger(label?.span?.line) && label.span.line > 0
      && Number.isInteger(label.span.column) && label.span.column > 0);
}

function auditBatch(files) {
  const result = runLint(files);

  if (result.error) throw result.error;

  if (result.signal || (result.status !== 0 && result.status !== 1) || result.stderr) {
    const detail = result.stderr.trim();

    throw new Error(`Oxlint failed (${result.signal ?? 'status ' + result.status}).${detail ? '\n' + detail : ''}`);
  }

  const report = JSON.parse(result.stdout);
  const batch = new Set(files);

  if (!Number.isInteger(report?.number_of_files) || !Array.isArray(report.diagnostics)
    || !report.diagnostics.every(diagnostic => validDiagnostic(diagnostic, batch))
    || result.status !== Number(report.diagnostics.length > 0)) {
    throw new Error('Malformed Oxlint diagnostics or inconsistent exit status.');
  }

  if (report.number_of_files !== files.length) {
    throw new Error(`Incomplete coverage: Oxlint checked ${report.number_of_files} of ${files.length} files.`);
  }

  return report.diagnostics;
}

function fullAudit() {
  const report = {
    head: null,
    selectedFiles: 0,
    checkedFiles: 0,
    lintedFiles: 0,
    lintFindings: 0,
    filesWithFindings: 0,
    findingsByRule: null,
    byArea: null,
    parserErrors: [],
    toolErrors: [],
  };

  const rules = new Map();
  const areas = new Map();
  const findings = new Set();

  function areaFor(file) {
    const name = file.includes('/') ? file.split('/')[0] : '(root)';

    if (!areas.has(name)) {
      areas.set(name, { selectedFiles: 0, checkedFiles: 0, lintedFiles: 0, lintFindings: 0, parserErrors: 0 });
    }

    return areas.get(name);
  }

  try {
    report.head = git('rev-parse', 'HEAD').trim();
    const files = auditFiles();

    if (!files.length) throw new Error('No repository-owned JavaScript or TypeScript files selected.');

    report.selectedFiles = files.length;

    for (const file of files) areaFor(file).selectedFiles++;

    for (let offset = 0; offset < files.length; offset += batchSize) {
      const batch = files.slice(offset, offset + batchSize);
      let diagnostics;

      try {
        diagnostics = auditBatch(batch);
      } catch (error) {
        report.toolErrors.push({ batch: offset / batchSize + 1, files: batch.length, message: error.message });
        continue;
      }

      const unparsed = new Set();

      for (const diagnostic of diagnostics) {
        const { filename, code } = diagnostic;
        const area = areaFor(filename);

        if (code) {
          rules.set(code, (rules.get(code) ?? 0) + 1);
          findings.add(filename);
          area.lintFindings++;
          report.lintFindings++;
        } else {
          unparsed.add(filename);
          report.parserErrors.push(diagnostic);
          area.parserErrors++;
        }
      }

      for (const file of batch) {
        const area = areaFor(file);

        area.checkedFiles++;

        if (!unparsed.has(file)) area.lintedFiles++;
      }

      report.checkedFiles += batch.length;
      report.lintedFiles += batch.length - unparsed.size;
    }
  } catch (error) {
    report.toolErrors.push({ message: error.message });
  }

  report.filesWithFindings = findings.size;
  report.findingsByRule = Object.fromEntries([...rules].sort());
  report.byArea = Object.fromEntries(areas);
  console.log(JSON.stringify(report, null, 2));
  process.exitCode = report.toolErrors.length || report.parserErrors.length ? 2 : Number(report.lintFindings > 0);
}

function checkChanges(base, files, modified, tree, cwd) {
  const result = runLint(files, cwd);

  if (result.error) throw result.error;

  if (result.stderr) process.stderr.write(result.stderr);

  const report = JSON.parse(result.stdout);

  if (result.status !== 0 && (result.status !== 1 || !report.diagnostics.length)) {
    throw new Error(`Oxlint failed (status ${result.status}).`);
  }

  const errors = relevantDiagnostics(report.diagnostics, base, modified, tree, cwd);

  for (const { filename, labels, code, message } of errors) {
    const span = labels?.[0]?.span;
    console.error(`${filename}:${span?.line ?? 1}:${span?.column ?? 1}  ${code ?? 'Oxlint'}  ${message}`);
  }

  console.log(`Anti-slop checked ${report.number_of_files} ${tree ? 'staged ' : ''}files against ${base.slice(0, 10)} and found ${errors.length} errors.`);

  if (errors.length) process.exitCode = 1;
}

function checkStaged() {
  const base = git('rev-parse', 'HEAD').trim();
  const tree = git('write-tree').trim();
  const { files, modified } = selectFiles(base, tree);

  if (!files.size) return;

  const cwd = mkdtempSync(join(tmpdir(), 'qs-lint-staged-'));

  try {
    // Read the immutable index tree, including the lint policy, without modifying the checkout.
    const entries = gitPaths('ls-tree', '-r', '-z', tree, '--', config, '.agent/skills/install-anti-slop/assets', ...files);

    for (const entry of entries) {
      const tab = entry.indexOf('\t');
      const [mode, , blob] = entry.slice(0, tab).split(' ');
      const file = entry.slice(tab + 1);

      if (mode !== '100644' && mode !== '100755') continue;

      const target = join(cwd, file);
      mkdirSync(dirname(target), { recursive: true });
      writeFileSync(target, gitOutput('cat-file', 'blob', blob));
    }

    const staged = [...files].filter(file => isSourceFile(join(cwd, file)));

    if (!staged.length) return;

    const modules = resolve(dirname(fileURLToPath(import.meta.resolve('oxlint/package.json'))), '..');
    symlinkSync(modules, join(cwd, 'node_modules'), 'dir');
    checkChanges(base, staged, modified, tree, cwd);

    if (git('write-tree').trim() !== tree) throw new Error('The index changed during staged anti-slop lint. Retry the commit.');
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
}

function main() {
  const { values } = parseArgs({
    options: { base: { type: 'string' }, debug: { type: 'string' }, 'full-audit': { type: 'boolean' }, staged: { type: 'boolean' } },
  });

  if (values.staged) {
    if (values.base !== undefined || values.debug !== undefined || values['full-audit']) {
      throw new Error('--staged cannot be combined with --base, --debug or --full-audit.');
    }

    checkStaged();

    return;
  }

  if (values['full-audit']) {
    if (values.base !== undefined || values.debug !== undefined) {
      throw new Error('--full-audit cannot be combined with --base or --debug.');
    }

    fullAudit();

    return;
  }

  const requested = values.base ?? process.env.QS_ANTI_SLOP_BASE ?? 'origin/develop';
  const base = adoptionBase(comparisonBase(/^0+$/.test(requested) ? 'origin/develop' : requested));
  const { files, modified } = selectFiles(base);

  if (values.debug === 'files') {
    execFileSync(process.execPath, [...lintArgs(), '--debug=files', '--', ...files], { stdio: 'inherit' });

    return;
  }

  checkChanges(base, files, modified);
}

try {
  main();
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
