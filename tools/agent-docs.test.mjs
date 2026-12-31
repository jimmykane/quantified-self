import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, isAbsolute, join, posix, relative, resolve, sep } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import GithubSlugger from 'github-slugger';
import { load } from 'js-yaml';
import { JSDOM } from 'jsdom';
import { lexer, Parser, walkTokens } from 'marked';

const root = realpathSync(fileURLToPath(new URL('../', import.meta.url)));
const canonical = '.agent/skills';
const discovery = '.agents/skills';
const overviewDocs = ['README.md', 'docs/agent-workflows.md', 'docs/workflow-evals.md', 'docs/training-workspace.md'];

function inCheckout(checkout, target) {
  const path = relative(checkout, target);

  return !isAbsolute(path) && path !== '..' && !path.startsWith(`..${sep}`);
}

function read(path, checkout = root) {
  const file = resolve(checkout, path);
  assert.ok(lstatSync(file).isFile() && inCheckout(checkout, realpathSync(file)),
    `${path}: expected a regular file in the checkout`);

  return readFileSync(file, 'utf8');
}

function indexedFiles(checkout) {
  const output = execFileSync('git', ['ls-files', '--cached', '-z'], { cwd: checkout, encoding: 'utf8' });

  return new Set(output.split('\0').filter(Boolean));
}

function skill(path) {
  const match = /^---\r?\n([\s\S]+?)\r?\n---\r?\n([\s\S]+)$/.exec(read(path));
  assert.ok(match, `${path} needs YAML frontmatter and instructions`);
  let metadata;

  try {
    metadata = load(match[1]);
  } catch {
    assert.fail(`${path}: invalid YAML frontmatter`);
  }

  assert.ok(metadata && typeof metadata === 'object', `${path}: expected skills metadata`);

  return { metadata, body: match[2] };
}

function tokens(markdown) {
  const result = [];
  walkTokens(lexer(markdown), token => result.push(token));

  return result;
}

function markdownAnchors(markdown) {
  const slugger = new GithubSlugger();
  const anchors = new Set();

  for (const token of tokens(markdown)) {
    if (token.type === 'heading') {
      const { textContent } = JSDOM.fragment(Parser.parseInline(token.tokens));
      anchors.add(slugger.slug(textContent.trim()));
    }

    if (token.type === 'html' && /<a\b/i.test(token.text)) {
      for (const anchor of JSDOM.fragment(token.text).querySelectorAll('a[name]')) {
        anchors.add(anchor.getAttribute('name'));
      }
    }
  }

  return anchors;
}

function checkLink(checkout, files, anchorsByFile, path, href) {
  if (/^(?:[\w+.-]+:|\/\/)/.test(href)) return;
  const [pathname, fragment] = href.split('#', 2).map(decodeURIComponent);
  const target = pathname ? resolve(checkout, dirname(path), pathname) : resolve(checkout, path);
  assert.ok(!isAbsolute(pathname) && inCheckout(checkout, target), `${path}: use a checkout-relative link for ${href}`);
  const repoPath = relative(checkout, target).split(sep).join('/');
  const directoryPrefix = repoPath ? `${repoPath}/` : '';
  assert.ok(files.has(repoPath) || [...files].some(file => file.startsWith(directoryPrefix)),
    `${path}: link target is not in the Git index: ${href}`);
  assert.ok(existsSync(target), `${path}: missing link target ${href}`);
  assert.ok(inCheckout(checkout, realpathSync(target)), `${path}: link target is outside the checkout: ${href}`);

  if (fragment && target.endsWith('.md')) {
    if (!anchorsByFile.has(repoPath)) anchorsByFile.set(repoPath, markdownAnchors(read(repoPath, checkout)));
    assert.ok(anchorsByFile.get(repoPath).has(fragment), `${path}: missing anchor ${href}`);
  }
}

function guidanceFiles(files) {
  return [...overviewDocs, ...[...files].filter(path =>
    posix.basename(path) === 'AGENTS.md' ||
    (path.endsWith('.md') && (path.startsWith('.agent/') || path.startsWith(`${discovery}/`)))
  )];
}

function skillFolders(files, directory) {
  const prefix = `${directory}/`;
  const names = new Set();

  for (const file of files) {
    if (!file.startsWith(prefix)) continue;
    const [name, child] = file.slice(prefix.length).split('/');

    if (child) names.add(name);
  }

  return [...names].sort();
}

test('engineering skills are portable, discoverable and forward to the canonical instructions', () => {
  const files = indexedFiles(root);
  const visible = skillFolders(files, discovery);
  assert.deepEqual(visible, skillFolders(files, canonical));

  for (const name of visible) {
    const path = `${canonical}/${name}/SKILL.md`;
    assert.ok(files.has(path), `${path}: add the canonical skill to Git`);
    const { metadata } = skill(path);
    assert.match(name, /^[a-z0-9]+(?:-[a-z0-9]+)*$/);
    assert.ok(name.length <= 64 && metadata.name === name, path);
    assert.ok(typeof metadata.description === 'string' && metadata.description.trim().length && metadata.description.length <= 1024, path);
    const adapter = `${discovery}/${name}/SKILL.md`;
    assert.ok(files.has(adapter) && lstatSync(resolve(root, discovery, name)).isDirectory(), adapter);
    const forwarding = skill(adapter);
    assert.ok(forwarding.metadata.name === name, `${adapter}: expected the canonical skill name`);
    assert.ok(forwarding.metadata.description === metadata.description, `${adapter}: expected the canonical description`);
    const targets = tokens(forwarding.body).filter(token => token.type === 'link').map(token => token.href);
    assert.ok(targets.length === 1 && targets[0] === `../../../${path}`, `${adapter}: expected one link to the canonical skill`);
  }
});

function checkGuidance(checkout) {
  const files = indexedFiles(checkout);
  const anchorsByFile = new Map();
  const packages = new Map();

  for (const path of guidanceFiles(files)) {
    assert.ok(files.has(path), `${path}: add the guidance file to Git`);
    let markdown = read(path, checkout);

    if (path === 'docs/training-workspace.md') {
      const trainingIndex = markdown.match(/^## Maintenance entry points\r?\n[\s\S]*?(?=^## )/m);
      assert.ok(trainingIndex, 'Expected a Training maintenance index');
      markdown = trainingIndex[0];
    }

    assert.ok(!/\/(?:Users|home)\/[^\s`]+\/AGENTS\.md/.test(markdown), `${path}: use checkout-relative AGENTS.md paths`);
    assert.ok(!/\/\/\s*turbo-all/.test(markdown), `${path}: remove legacy turbo-all automation`);
    const body = markdown.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n/, '');

    for (const token of tokens(body)) {
      if (token.type === 'link') checkLink(checkout, files, anchorsByFile, path, token.href);

      if (token.type !== 'code' && token.type !== 'codespan') continue;

      if (path.startsWith('.agent/')) {
        assert.ok(!/(?:^|\n)\s*(?:npx\s+)?firebase\s+(?:deploy|emulators:|functions:)/.test(token.text),
          `${path}: use the pinned Firebase command`);
      }

      const scripts = token.text.matchAll(/\bnpm(?: --prefix ([\w./-]+))? (?:run ([\w:-]+)|(test|start)\b)/g);

      for (const [, directory = '.', named, builtin] of scripts) {
        const manifest = posix.join(directory, 'package.json');

        if (!packages.has(manifest)) {
          assert.ok(files.has(manifest), `${path}: npm package manifest is not in the Git index: ${manifest}`);
          packages.set(manifest, JSON.parse(read(manifest, checkout)).scripts);
        }

        assert.ok(Object.hasOwn(packages.get(manifest), named ?? builtin), `${path}: unknown npm script ${named ?? builtin} in ${directory}`);
      }
    }
  }
}

test('agent guidance links and documented npm scripts resolve from a fresh checkout', () => {
  checkGuidance(root);
});

function fixtureCheckout(t) {
  const checkout = realpathSync(mkdtempSync(join(tmpdir(), 'qs-agent-docs-')));
  t.after(() => rmSync(checkout, { recursive: true, force: true }));
  const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith('GIT_')));
  const git = (...args) => execFileSync('git', args, { cwd: checkout, env });

  const write = (path, text) => {
    const file = resolve(checkout, path);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, text);
  };

  git('init', '--quiet');
  write('.gitignore', '/tmp/\n');
  write('AGENTS.md', '# Repository instructions\n');
  write('README.md', '# Project\n');
  write('docs/agent-workflows.md', '# Workflows\n');
  write('docs/workflow-evals.md', '# Workflow evaluations\n');
  write('docs/training-workspace.md', '# Training\n\n## Maintenance entry points\n\n## Details\n');
  git('add', '--', '.gitignore', 'AGENTS.md', ...overviewDocs);

  return { checkout, write, stage: (...paths) => git('add', '--', ...paths) };
}

test('only Git-indexed guidance is read and policy errors omit the source text', t => {
  const { checkout, write } = fixtureCheckout(t);
  const sample = 'Synthetic attachment content\n/Users/sample/AGENTS.md\n';
  write('.codex-attachments/AGENTS.md', sample);
  write('.agent/draft.md', sample);
  checkGuidance(checkout);

  write('AGENTS.md', sample);
  assert.throws(() => checkGuidance(checkout), error => {
    assert.equal(error.message, 'AGENTS.md: use checkout-relative AGENTS.md paths');
    assert.equal(error.actual, false);

    return true;
  });
});

test('links to ignored files fail even when the file exists, and staged links work', t => {
  const { checkout, write, stage } = fixtureCheckout(t);
  write('tmp/local-config.md', '# Local-only example\n');
  write('README.md', '[Local config](tmp/local-config.md)\n');
  assert.throws(() => checkGuidance(checkout), /link target is not in the Git index: tmp\/local-config\.md/);

  write('docs/config.md', '# Config\n');
  stage('docs/config.md');
  write('README.md', '[Config](docs/config.md)\n\n[Docs](docs/)\n');
  checkGuidance(checkout);
});

test('links use rendered GitHub heading text, collision suffixes and custom anchors', t => {
  const { checkout, write } = fixtureCheckout(t);
  write('docs/agent-workflows.md', [
    '# [Workflow](../README.md)',
    '## Workflow-1',
    '## Workflow',
    '## Flow &amp; `tools`',
    '<a name="custom-point"></a>',
  ].join('\n\n'));
  const links = ['workflow', 'workflow-1', 'workflow-2', 'flow--tools', 'custom-point'];
  write('README.md', links.map(id => `[Section](docs/agent-workflows.md#${id})`).join('\n\n'));
  checkGuidance(checkout);

  write('README.md', '[Missing](docs/agent-workflows.md#workflowreadmemd)\n');
  assert.throws(() => checkGuidance(checkout), /missing anchor docs\/agent-workflows\.md#workflowreadmemd/);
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
