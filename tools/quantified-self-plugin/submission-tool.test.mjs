import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { cp, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { crc32, deflateSync } from 'node:zlib';
import { parse } from 'yaml';
import { BUNDLED_SKILL_NAMES, DEFAULT_REPO_ROOT } from './plugin-tool.mjs';
import { assertReleaseVersionAdvanced, buildPublicSubmission } from './submission-tool.mjs';
import { validateIcon } from './png-icon.mjs';

const PLUGIN_PATH = 'plugins/quantified-self';
const ICON_SOURCE = 'src/assets/favicons/quantified-self-chatgpt-icon-256x256.png';

async function makeSubmissionFixture(context) {
  const root = await mkdtemp(join(tmpdir(), 'qs-public-submission-test-'));
  context.after(() => rm(root, { recursive: true, force: true }));

  const paths = [
    `${PLUGIN_PATH}/plugin.template.json`,
    `${PLUGIN_PATH}/submission.metadata.json`,
    `${PLUGIN_PATH}/mcp.submission.json`,
    `${PLUGIN_PATH}/skills`,
    ICON_SOURCE,
  ];

  for (const path of paths) {
    await mkdir(dirname(join(root, path)), { recursive: true });
    await cp(join(DEFAULT_REPO_ROOT, path), join(root, path), { recursive: true });
  }

  return root;
}

function initFixtureGit(repoRoot) {
  const git = (...args) => execFileSync('git', args, {
    cwd: repoRoot,
    encoding: 'utf8',
    env: { PATH: process.env.PATH, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' },
  }).trim();

  git('init', '--quiet', '--template=', '--initial-branch=fixture');
  git('config', 'user.name', 'Plugin fixture');
  git('config', 'user.email', 'fixture@example.invalid');

  return git;
}

async function editJson(path, update) {
  const data = JSON.parse(await readFile(path, 'utf8'));
  update(data);
  await writeFile(path, JSON.stringify(data));
}

function readZipFile(archivePath, name) {
  return execFileSync('unzip', ['-p', archivePath, name]);
}

function readZipJson(archivePath, name) {
  return JSON.parse(readZipFile(archivePath, name));
}

test('creates a deterministic public ZIP from the shared source without private local bindings', async context => {
  const repoRoot = await makeSubmissionFixture(context);
  const pluginRoot = join(repoRoot, PLUGIN_PATH);
  const privateFiles = ['.app.json', '.codex-plugin/plugin.json', 'assets/quantified-self.png', '.env'];

  for (const path of privateFiles) {
    await mkdir(dirname(join(pluginRoot, path)), { recursive: true });
    await writeFile(join(pluginRoot, path), 'private-test-canary');
  }

  const first = await buildPublicSubmission({ repoRoot });
  const firstBytes = await readFile(first.archivePath);
  const source = JSON.parse(await readFile(join(pluginRoot, 'plugin.template.json'), 'utf8'));
  const review = JSON.parse(await readFile(join(pluginRoot, 'submission.metadata.json'), 'utf8'));
  const archived = readZipJson(first.archivePath, 'plugin.json');
  assert.equal(archived.version, source.version);
  assert.equal(first.version, source.version);
  assert.equal(archived.name, source.name);
  assert.equal(archived.apps, undefined);
  assert.equal(archived.interface, undefined);
  assert.equal(archived.extensions['com.openai'].apps, undefined);
  const { developerName: localDeveloperName, ...listing } = source.interface;
  assert.ok(localDeveloperName);
  assert.deepEqual(archived.extensions['com.openai'].interface, listing);
  assert.deepEqual(archived.extensions['com.openai'].review, review.review);
  assert.deepEqual(archived.extensions['com.openai'].publication, review.publication);
  assert.deepEqual(readZipJson(first.archivePath, 'mcp.json'), JSON.parse(await readFile(join(pluginRoot, 'mcp.submission.json'), 'utf8')));
  assert.deepEqual(readZipFile(first.archivePath, 'assets/quantified-self.png'), await readFile(join(repoRoot, ICON_SOURCE)));

  const expected = ['plugin.json', 'mcp.json', 'assets/quantified-self.png'];

  for (const skillName of BUNDLED_SKILL_NAMES) {
    for (const path of ['SKILL.md', 'agents/openai.yaml']) {
      const skillPath = `skills/${skillName}/${path}`;
      expected.push(skillPath);
      assert.deepEqual(readZipFile(first.archivePath, skillPath), await readFile(join(pluginRoot, skillPath)));
    }
  }

  const inventory = execFileSync('unzip', ['-Z1', first.archivePath], { encoding: 'utf8' }).trim().split('\n');
  assert.deepEqual(inventory.sort(), expected.sort());
  assert.equal(first.fileCount, expected.length);

  for (const path of privateFiles) {
    assert.equal(await readFile(join(pluginRoot, path), 'utf8'), 'private-test-canary');
  }

  const second = await buildPublicSubmission({ repoRoot });
  assert.equal(second.archivePath, first.archivePath);
  assert.deepEqual(await readFile(second.archivePath), firstBytes);
});

test('includes a supplied demo URL only in the explicitly built archive', async context => {
  const repoRoot = await makeSubmissionFixture(context);
  const demoRecordingUrl = 'https://example.com/synthetic-demo';
  const metadataPath = join(repoRoot, PLUGIN_PATH, 'submission.metadata.json');
  const metadata = await readFile(metadataPath);
  const result = await buildPublicSubmission({ repoRoot, demoRecordingUrl });
  assert.equal(readZipJson(result.archivePath, 'plugin.json').extensions['com.openai'].review.demo_recording_url, demoRecordingUrl);
  assert.deepEqual(await readFile(metadataPath), metadata);
  await assert.rejects(buildPublicSubmission({ repoRoot, demoRecordingUrl: 'http://example.com/demo' }), /HTTPS URL/);
});

test('rejects invalid public versions and listing metadata before writing a ZIP', async context => {
  const repoRoot = await makeSubmissionFixture(context);
  const template = join(repoRoot, PLUGIN_PATH, 'plugin.template.json');
  const original = await readFile(template);
  await editJson(template, data => { data.version += '+codex.local-test'; });
  await assert.rejects(buildPublicSubmission({ repoRoot }), /stable semantic version/);
  await writeFile(template, original);
  await editJson(template, data => { data.interface.shortDescription = 'x'.repeat(31); });
  await assert.rejects(buildPublicSubmission({ repoRoot }), /Subtitle/);
  await assert.rejects(readdir(join(repoRoot, 'tmp/plugin-submission')), { code: 'ENOENT' });
});

test('rejects incomplete review cases and unexpected credential-bearing fields', async context => {
  const repoRoot = await makeSubmissionFixture(context);
  const metadata = join(repoRoot, PLUGIN_PATH, 'submission.metadata.json');
  const original = await readFile(metadata);
  await editJson(metadata, data => { data.review.test_cases.positive = []; });
  await assert.rejects(buildPublicSubmission({ repoRoot }), /At least 5 positive cases/);
  await writeFile(metadata, original);
  await editJson(metadata, data => { data.review.credentials = 'test-secret'; });
  await assert.rejects(buildPublicSubmission({ repoRoot }), /unexpected fields/);
  await writeFile(metadata, original);
  const mcp = join(repoRoot, PLUGIN_PATH, 'mcp.submission.json');
  await editJson(mcp, data => { data.mcpServers['quantified-self'].extensions['com.openai'].auth.client.secret = 'test-secret'; });
  await assert.rejects(buildPublicSubmission({ repoRoot }), /Expected values to be strictly deep-equal/);
  await assert.rejects(readdir(join(repoRoot, 'tmp/plugin-submission')), { code: 'ENOENT' });
});

test('rejects unexpected skill files and invalid icons', async context => {
  const repoRoot = await makeSubmissionFixture(context);
  const unexpected = join(repoRoot, PLUGIN_PATH, 'skills', BUNDLED_SKILL_NAMES[0], '.env');
  await writeFile(unexpected, 'test-secret');
  await assert.rejects(buildPublicSubmission({ repoRoot }), /Unexpected content/);
  await rm(unexpected);
  await writeFile(join(repoRoot, ICON_SOURCE), 'not a PNG');
  await assert.rejects(buildPublicSubmission({ repoRoot }), /icon/);
});

test('requires a strictly increased public package version for a changed release', () => {
  assert.doesNotThrow(() => assertReleaseVersionAdvanced('0.2.0', '0.3.1'));
  assert.doesNotThrow(() => assertReleaseVersionAdvanced('0.9.9', '0.10.0'));
  assert.throws(() => assertReleaseVersionAdvanced('0.3.1', '0.3.1'), /Increase the plugin template version/);
  assert.throws(() => assertReleaseVersionAdvanced('1.0.0', '0.10.0'), /Increase the plugin template version/);
});

test('requires a new release version when only the public manifest generator changes', async context => {
  const repoRoot = await makeSubmissionFixture(context);
  const generatorPath = 'tools/quantified-self-plugin/submission-tool.mjs';
  const generator = await readFile(join(DEFAULT_REPO_ROOT, generatorPath), 'utf8');
  const previousGenerator = generator.replace('description: template.description,', "description: 'Previous public description',");
  assert.notEqual(previousGenerator, generator);
  const fixtureGenerator = join(repoRoot, generatorPath);
  await mkdir(dirname(fixtureGenerator), { recursive: true });
  await writeFile(fixtureGenerator, previousGenerator);

  const git = initFixtureGit(repoRoot);
  git('add', '--', '.');
  const releaseBase = git('commit-tree', git('write-tree'), '-m', 'Previous public package');
  git('update-ref', 'HEAD', releaseBase);

  await writeFile(fixtureGenerator, generator);
  git('add', '--', generatorPath);
  const changedGenerator = git('commit-tree', git('write-tree'), '-p', releaseBase, '-m', 'Change generated description');
  git('update-ref', 'HEAD', changedGenerator);
  assert.equal(git('diff', '--name-only', releaseBase, 'HEAD'), generatorPath);

  await assert.rejects(buildPublicSubmission({ repoRoot, releaseBase }), /Increase the plugin template version/);
  await assert.rejects(readdir(join(repoRoot, 'tmp/plugin-submission')), { code: 'ENOENT' });

  const template = `${PLUGIN_PATH}/plugin.template.json`;
  await editJson(join(repoRoot, template), data => {
    const [major, minor, patch] = data.version.split('.').map(Number);
    data.version = `${major}.${minor}.${patch + 1}`;
  });
  git('add', '--', template);
  const changedVersion = git('commit-tree', git('write-tree'), '-p', changedGenerator, '-m', 'Increase package version');
  git('update-ref', 'HEAD', changedVersion);

  const result = await buildPublicSubmission({ repoRoot, releaseBase });
  const source = JSON.parse(await readFile(join(repoRoot, template), 'utf8'));
  assert.equal(readZipJson(result.archivePath, 'plugin.json').description, source.description);
  assert.equal(result.version, source.version);
});

test('rejects a listing PNG truncated after its valid dimensions', async context => {
  const repoRoot = await makeSubmissionFixture(context);
  const iconPath = join(repoRoot, ICON_SOURCE);
  const icon = await readFile(iconPath);
  await writeFile(iconPath, icon.subarray(0, 24));

  await assert.rejects(buildPublicSubmission({ repoRoot }), /PNG/);
  await assert.rejects(readdir(join(repoRoot, 'tmp/plugin-submission')), { code: 'ENOENT' });
});


test('rejects PNG image data with a bad checksum or an invalid compressed stream', async context => {
  const repoRoot = await makeSubmissionFixture(context);
  const iconPath = join(repoRoot, ICON_SOURCE);
  const icon = await readFile(iconPath);
  const typeOffset = icon.indexOf(Buffer.from('IDAT'));
  assert.ok(typeOffset >= 12);
  const dataLength = icon.readUInt32BE(typeOffset - 4);
  assert.ok(dataLength > 0);
  const dataEnd = typeOffset + 4 + dataLength;
  icon[typeOffset + 4] = 0;
  await writeFile(iconPath, icon);

  await assert.rejects(buildPublicSubmission({ repoRoot }), /bad IDAT checksum/);

  // A correct chunk checksum cannot compensate for a broken zlib stream.
  icon.writeUInt32BE(crc32(icon.subarray(typeOffset, dataEnd)), dataEnd);
  await writeFile(iconPath, icon);
  await assert.rejects(buildPublicSubmission({ repoRoot }), /invalid compressed image data/);
  await assert.rejects(readdir(join(repoRoot, 'tmp/plugin-submission')), { code: 'ENOENT' });
});

function pngChunk(type, contents) {
  const encoded = Buffer.alloc(contents.length + 12);
  encoded.writeUInt32BE(contents.length);
  encoded.write(type, 4, 'ascii');
  contents.copy(encoded, 8);
  encoded.writeUInt32BE(crc32(encoded.subarray(4, encoded.length - 4)), encoded.length - 4);

  return encoded;
}

test('validates a complete Adam7 PNG and rejects incomplete or invalid scanline data', () => {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(256, 0);
  header.writeUInt32BE(256, 4);
  header[8] = 8;
  header[9] = 6;
  header[12] = 1;
  const passes = [[32, 32], [32, 32], [64, 32], [64, 64], [128, 64], [128, 128], [256, 128]];
  const pixels = Buffer.alloc(passes.reduce((total, [width, height]) => total + height * (width * 4 + 1), 0));

  const encode = data => Buffer.concat([
    Buffer.from('89504e470d0a1a0a', 'hex'),
    pngChunk('IHDR', header),
    pngChunk('IDAT', deflateSync(data)),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);

  assert.doesNotThrow(() => validateIcon(encode(pixels)));
  assert.throws(() => validateIcon(encode(pixels.subarray(0, -1))), /image data does not match/);
  assert.throws(() => validateIcon(encode(pixels).subarray(0, -12)), /missing its IEND/);
  pixels[0] = 5;
  assert.throws(() => validateIcon(encode(pixels)), /invalid scanline filter/);
});


test('validates filtered packed palette indices against the actual palette', () => {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(256, 0);
  header.writeUInt32BE(256, 4);
  header[8] = 2;
  header[9] = 3;
  const palette = Buffer.from([0, 0, 0, 255, 255, 255]);
  const pixels = Buffer.alloc(256 * 65);
  pixels[0] = 1; // Sub filter: the remaining first-row bytes inherit 0x55.
  pixels[1] = 0x55;
  pixels[65] = 2; // Up filter: the second row inherits the first row.

  const encode = () => Buffer.concat([
    Buffer.from('89504e470d0a1a0a', 'hex'),
    pngChunk('IHDR', header),
    pngChunk('PLTE', palette),
    pngChunk('IDAT', deflateSync(pixels)),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);

  assert.doesNotThrow(() => validateIcon(encode()));
  pixels[1] = 0x80;
  assert.throws(() => validateIcon(encode()), /outside its color palette/);
});


test('public ZIP workflow tracks its actual build entry point independently of root scripts', async context => {
  const workflow = parse(await readFile(join(DEFAULT_REPO_ROOT, '.github/workflows/publicPluginSubmission.yml'), 'utf8'));
  const steps = workflow.jobs.package.steps;
  const detection = steps.find(step => step.id === 'changes');
  const build = steps.find(step => step.name === 'Test plugin packaging and build the submission ZIP');
  assert.match(build.run, /^npm --prefix tools\/quantified-self-plugin ci$/m);
  assert.match(build.run, /^node tools\/quantified-self-plugin\/submission-tool\.mjs$/m);
  assert.doesNotMatch(build.run, /npm run plugin:submission/);

  const repoRoot = await mkdtemp(join(tmpdir(), 'qs-public-submission-workflow-test-'));
  context.after(() => rm(repoRoot, { recursive: true, force: true }));
  const rootPackage = join(repoRoot, 'package.json');
  const generatorPath = 'tools/quantified-self-plugin/submission-tool.mjs';
  const generator = join(repoRoot, generatorPath);
  await mkdir(dirname(generator), { recursive: true });
  await writeFile(rootPackage, JSON.stringify({ scripts: { 'plugin:submission': 'node old-wrapper.mjs' } }));
  await writeFile(generator, 'console.log("original public payload");');

  const git = initFixtureGit(repoRoot);
  git('add', '--', '.');
  const initial = git('commit-tree', git('write-tree'), '-m', 'Initial workflow inputs');
  git('update-ref', 'HEAD', initial);

  const output = join(repoRoot, 'actions-output');

  const detect = async base => {
    await writeFile(output, '');
    execFileSync('bash', ['-e', '-o', 'pipefail', '-c', detection.run], {
      cwd: repoRoot,
      env: { PATH: process.env.PATH, QS_PLUGIN_CHANGE_BASE: base, GITHUB_OUTPUT: output },
    });

    return (await readFile(output, 'utf8')).trim();
  };

  await writeFile(rootPackage, JSON.stringify({ scripts: { 'plugin:submission': 'node new-wrapper.mjs' } }));
  git('add', '--', 'package.json');
  const rootScriptChange = git('commit-tree', git('write-tree'), '-p', initial, '-m', 'Change local-only wrapper');
  git('update-ref', 'HEAD', rootScriptChange);
  assert.equal(git('diff', '--name-only', initial, 'HEAD'), 'package.json');
  assert.equal(await detect(initial), 'needed=false');

  await writeFile(generator, 'console.log("changed public payload");');
  git('add', '--', generatorPath);
  const generatorChange = git('commit-tree', git('write-tree'), '-p', rootScriptChange, '-m', 'Change public packager entry point');
  git('update-ref', 'HEAD', generatorChange);
  assert.equal(git('diff', '--name-only', rootScriptChange, 'HEAD'), generatorPath);
  assert.equal(await detect(rootScriptChange), 'needed=true');
  assert.equal(await detect(''), 'needed=true');
});
