import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ts = createRequire(new URL('../functions/package.json', import.meta.url))('typescript');
const loader = 'functions/src/function-target-loader.ts';
const inputs = ['functions', 'shared', '.firebaserc', 'firebase.json', '.firebase-tools-version', 'package.json', 'package-lock.json'];

export function changedSources(base, git) {
  if (!/^[0-9a-f]{40}$/.test(base)) throw new Error('Supply the full previously deployed commit SHA.');

  git(['merge-base', '--is-ancestor', base, 'HEAD']);

  if (git(['status', '--porcelain', '--untracked-files=all', '--', ...inputs])) {
    throw new Error('Plan from a clean checkout of the reviewed commit.');
  }

  const diff = git(['diff', '--name-status', '--no-renames', '-z', base, 'HEAD', '--', ...inputs]).split('\0');
  const changed = [];

  for (let i = 0; i < diff.length - 1; i += 2) {
    const file = diff[i + 1];

    if (file.endsWith('.spec.ts') || file.endsWith('.md')) continue;

    if (diff[i] !== 'M' || !/^functions\/src\/.+\.ts$/.test(file)
      || [loader, 'functions/src/index.ts', 'functions/src/full-entrypoint.ts', 'functions/src/bootstrap.ts',
        'functions/src/secrets.ts'].includes(file)) {
      throw new Error(`Review the full Functions scope for ${file}.`);
    }

    changed.push(file);
  }

  if (!changed.length) throw new Error('No deployable Functions changes found.');

  return changed;
}

function modulePaths(node, checker) {
  const paths = new Set();

  function walk(child) {
    if (ts.isImportDeclaration(child) || ts.isExportDeclaration(child)) {
      if (child.moduleSpecifier) paths.add(child.moduleSpecifier.text);
    } else if (ts.isImportEqualsDeclaration(child) && ts.isExternalModuleReference(child.moduleReference)) {
      paths.add(child.moduleReference.expression.text);
    } else if (ts.isCallExpression(child)) {
      const call = child.expression;
      const isRequire = ts.isIdentifier(call) && call.text === 'require' && !checker.getSymbolAtLocation(call);
      const isModuleRequire = ts.isPropertyAccessExpression(call) && call.name.text === 'require';

      if (isRequire || isModuleRequire || call.kind === ts.SyntaxKind.ImportKeyword) {
        const [path] = child.arguments;

        if (!path || !ts.isStringLiteralLike(path)) throw new Error(`Dynamic dependency in ${child.getSourceFile().fileName}.`);

        paths.add(path.text);
      }
    }

    ts.forEachChild(child, walk);
  }

  walk(node);

  return [...paths].filter(path => path.startsWith('.'));
}

// Read the same owner registry used by the runtime. Never execute handlers to
// infer dependencies: lazy imports and uncalled branches must also count.
export function affectedTargets(root, changed) {
  const src = resolve(root, 'functions/src');

  const files = [src, resolve(root, 'shared')].flatMap(directory =>
    ts.sys.readDirectory(directory, ['.ts', '.js'], ['**/*.spec.ts']));

  const options = { noResolve: true, noLib: true, types: [], allowJs: true, resolveJsonModule: true,
    moduleResolution: ts.ModuleResolutionKind.Node10 };

  const program = ts.createProgram(files, options);
  const checker = program.getTypeChecker();
  const registry = program.getSourceFile(resolve(root, loader));

  if (!registry || registry.parseDiagnostics.length) throw new Error('Cannot parse the function owner registry.');

  const declarations = registry.statements.filter(ts.isVariableStatement)
    .flatMap(statement => [...statement.declarationList.declarations]);

  const table = declarations.find(entry => entry.name.getText() === 'TARGET_LOADERS')?.initializer?.arguments?.[0];

  if (!table || !ts.isObjectLiteralExpression(table)) throw new Error('Cannot read the function owner registry.');

  const edges = new Map();
  const owners = new Map();

  function dependencies(node) {
    const from = node.getSourceFile().fileName;

    return modulePaths(node, checker).map(path => {
      const result = ts.resolveModuleName(path, from, options, ts.sys).resolvedModule;

      if (!result) throw new Error(`Unresolved dependency ${path} in ${relative(root, from)}.`);

      return result.resolvedFileName;
    });
  }

  for (const entry of table.properties) {
    const name = entry.name?.text;
    let fn = entry.initializer;

    if (fn && ts.isIdentifier(fn)) fn = checker.getSymbolAtLocation(fn)?.valueDeclaration?.initializer;

    if (!name || !/^[\w-]+$/.test(name) || !fn || !ts.isArrowFunction(fn)) throw new Error('Unknown function owner.');

    const paths = dependencies(fn);

    if (paths.length !== 1) throw new Error(`Ambiguous owner for ${name}.`);

    if (owners.has(name)) throw new Error(`Duplicate owner for ${name}.`);

    owners.set(name, paths[0]);
  }

  const remaining = new Set(changed);
  const targets = [];

  for (const [target, owner] of owners) {
    let affected = false;
    const visited = new Set([owner, resolve(src, 'bootstrap.ts')]);

    for (const file of visited) {
      const path = relative(root, file);

      if (changed.includes(path)) {
        affected = true;
        remaining.delete(path);
      }

      if (path.endsWith('.json')) continue;

      const source = program.getSourceFile(file);

      if (!source || source.parseDiagnostics.length) throw new Error(`Cannot resolve ${path}.`);

      if (!edges.has(file)) edges.set(file, dependencies(source));

      for (const dependency of edges.get(file)) visited.add(dependency);
    }

    if (affected) targets.push(target);
  }

  if (remaining.size) throw new Error(`No confirmed owner for ${[...remaining].join(', ')}.`);

  if (targets.length === owners.size) throw new Error('Review the full Functions scope.');

  for (const target of targets) {
    if ([...owners.keys()].some(name => name.startsWith(target + '-') && !targets.includes(name))) {
      throw new Error(`Ambiguous Firebase group selector for ${target}.`);
    }
  }

  return targets.sort().map(target => 'functions:' + target).join(',');
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const git = args => execFileSync('git', args, { encoding: 'utf8' });
    const changes = changedSources(process.argv[2] ?? '', git);
    console.log(affectedTargets(process.cwd(), changes));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
