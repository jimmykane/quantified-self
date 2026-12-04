import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, lstatSync, readFileSync, readdirSync } from 'node:fs';
import { dirname, isAbsolute, relative, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { load } from 'js-yaml';
import { lexer, walkTokens } from 'marked';

const root = fileURLToPath(new URL('../', import.meta.url));
const canonical = '.agent/skills';
const discovery = '.agents/skills';
const headingsByFile = new Map();

function read(path) {
  return readFileSync(resolve(root, path), 'utf8');
}

function skill(path) {
  const match = /^---\r?\n([\s\S]+?)\r?\n---\r?\n([\s\S]+)$/.exec(read(path));
  assert.ok(match, `${path} needs YAML frontmatter and instructions`);
  return { metadata: load(match[1]), body: match[2] };
}

function tokens(markdown) {
  const result = [];
  walkTokens(lexer(markdown), token => result.push(token));
  return result;
}

function headingIds(markdown) {
  const counts = new Map();
  return tokens(markdown).filter(token => token.type === 'heading').map(token => {
    const id = token.text.toLowerCase().replace(/[^\p{L}\p{N}\p{M}_ -]/gu, '').replaceAll(' ', '-');
    const repeats = counts.get(id) ?? 0;
    counts.set(id, repeats + 1);
    return repeats ? `${id}-${repeats}` : id;
  });
}

function linkTargets(path, href) {
  if (/^(?:[\w+.-]+:|\/\/)/.test(href)) return;
  const [file, fragment] = href.split('#', 2).map(decodeURIComponent);
  const target = file ? resolve(root, dirname(path), file) : resolve(root, path);
  const repoPath = relative(root, target);
  assert.ok(!isAbsolute(file) && !repoPath.startsWith('..'), `${path}: use a checkout-relative link for ${href}`);
  assert.ok(existsSync(target), `${path}: missing link target ${href}`);
  if (fragment && target.endsWith('.md')) {
    if (!headingsByFile.has(repoPath)) headingsByFile.set(repoPath, headingIds(read(repoPath)));
    assert.ok(headingsByFile.get(repoPath).includes(fragment), `${path}: missing heading ${href}`);
  }
}

function guidanceFiles() {
  const paths = execFileSync('git', [
    'ls-files', '--cached', '--others', '--exclude-standard', '-z', '--',
    '*AGENTS.md', '.agent', discovery,
  ], { cwd: root, encoding: 'utf8' }).split('\0');
  const trainingIndex = read('docs/training-workspace.md').match(/^## Maintenance entry points\r?\n[\s\S]*?(?=^## )/m);
  assert.ok(trainingIndex, 'Expected a Training maintenance index');
  return [
    ['README.md', read('README.md')],
    ['docs/agent-workflows.md', read('docs/agent-workflows.md')],
    ['docs/training-workspace.md', trainingIndex[0]],
    ...[...new Set(paths.filter(path => path.endsWith('.md') && existsSync(resolve(root, path))))].map(path => [path, read(path)]),
  ];
}

function skillFolders(path) {
  return readdirSync(resolve(root, path), { withFileTypes: true })
    .filter(entry => entry.isDirectory() || entry.isSymbolicLink())
    .map(entry => entry.name)
    .sort();
}

test('engineering skills are portable, discoverable and forward to the canonical instructions', () => {
  const visible = skillFolders(discovery);
  assert.deepEqual(visible, skillFolders(canonical));
  for (const name of visible) {
    const path = `${canonical}/${name}/SKILL.md`;
    const { metadata } = skill(path);
    assert.match(name, /^[a-z0-9]+(?:-[a-z0-9]+)*$/);
    assert.ok(name.length <= 64 && metadata.name === name, path);
    assert.ok(typeof metadata.description === 'string' && metadata.description.trim().length && metadata.description.length <= 1024, path);
    const adapter = `${discovery}/${name}/SKILL.md`;
    assert.ok(lstatSync(resolve(root, discovery, name)).isDirectory() && lstatSync(resolve(root, adapter)).isFile(), adapter);
    const forwarding = skill(adapter);
    assert.equal(forwarding.metadata.name, name);
    assert.equal(forwarding.metadata.description, metadata.description);
    const targets = tokens(forwarding.body).filter(token => token.type === 'link').map(token => token.href);
    assert.deepEqual(targets, [`../../../${path}`]);
  }
});

test('agent guidance links and documented npm scripts resolve from a fresh checkout', () => {
  const packages = new Map();
  for (const [path, markdown] of guidanceFiles()) {
    assert.doesNotMatch(markdown, /\/(?:Users|home)\/[^\s`]+\/AGENTS\.md|\/\/\s*turbo-all/, path);
    const body = markdown.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n/, '');
    for (const token of tokens(body)) {
      if (token.type === 'link') linkTargets(path, token.href);
      if (token.type !== 'code' && token.type !== 'codespan') continue;
      if (path.startsWith('.agent/')) {
        assert.doesNotMatch(token.text, /(?:^|\n)\s*(?:npx\s+)?firebase\s+(?:deploy|emulators:|functions:)/, path);
      }
      const scripts = token.text.matchAll(/\bnpm(?: --prefix ([\w./-]+))? (?:run ([\w:-]+)|(test|start)\b)/g);
      for (const [, directory = '.', named, builtin] of scripts) {
        if (!packages.has(directory)) {
          packages.set(directory, JSON.parse(read(`${directory}/package.json`)).scripts);
        }
        assert.ok(Object.hasOwn(packages.get(directory), named ?? builtin), `${path}: unknown npm script ${named ?? builtin} in ${directory}`);
      }
    }
  }
});

test('worktree Node and VS Code launchers use the documented runtime and commands', () => {
  const functions = JSON.parse(read('functions/package.json'));
  assert.equal(read('.nvmrc').trim(), functions.engines.node);
  const tasks = JSON.parse(read('.vscode/tasks.json')).tasks;
  const launch = JSON.parse(read('.vscode/launch.json')).configurations;
  const hybrid = launch.find(config => config.request === 'launch');
  const serve = tasks.find(task => task.label === hybrid.preLaunchTask);
  assert.equal(hybrid.url, 'http://localhost:4200');
  assert.equal(serve.command, 'npm');
  assert.deepEqual(serve.args, ['run', 'start:functions:emu', '--', '--ssl=false']);
  assert.ok(tasks.some(task => task.command === 'npm' && task.args.join(' ') === 'test -- --run'));
});
