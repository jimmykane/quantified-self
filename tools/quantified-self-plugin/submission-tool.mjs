import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { lstat, mkdir, mkdtemp, readFile, readdir, rename, rm, utimes, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  BUNDLED_SKILL_NAMES,
  DEFAULT_REPO_ROOT,
  PLUGIN_LICENSE,
  PLUGIN_NAME,
  assertSafeChild,
  validatePluginSource,
} from './plugin-tool.mjs';

const PLUGIN_DIRECTORY = 'plugins/quantified-self';
const ICON_SOURCE = 'src/assets/favicons/quantified-self-chatgpt-icon-256x256.png';
const ICON_PATH = 'assets/quantified-self.png';
const VERSION_PATTERN = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;
const PACKAGE_EPOCH = new Date('2000-01-01T00:00:00Z');

function assertFields(value, fields, label) {
  assert.ok(value && Object.getPrototypeOf(value) === Object.prototype, `${label} must be a JSON object.`);
  assert.deepEqual(Object.keys(value).sort(), [...fields].sort(), `${label} has missing or unexpected fields.`);
}

function assertText(value, label, maxLength) {
  assert.match(value, /\S/, `${label} must be a nonblank string.`);
  assert.ok(value.length <= maxLength, `${label} must contain at most ${maxLength} characters.`);
}

function assertHttpsUrl(value, label) {
  assertText(value, label, 1024);
  const url = new URL(value);
  assert.ok(url.protocol === 'https:' && !url.username && !url.password, `${label} must be a public HTTPS URL.`);
}

async function readSourceFile(root, path) {
  const absolutePath = join(root, path);
  assertSafeChild(root, absolutePath, 'Public submission source');
  assert.ok((await lstat(absolutePath)).isFile(), `${path} must be a regular file.`);

  return readFile(absolutePath);
}

async function readSourceJson(root, path) {
  return JSON.parse(await readSourceFile(root, path));
}

function validateListing(template) {
  assert.equal(template.name, PLUGIN_NAME);
  assert.equal(template.license, PLUGIN_LICENSE);
  assert.match(template.version, VERSION_PATTERN, 'Public plugin version must be a stable semantic version.');
  const { developerName, ...listing } = template.interface;
  assertText(developerName, 'Local developer name', 80);
  assertFields(listing, [
    'displayName', 'shortDescription', 'longDescription', 'category', 'capabilities',
    'websiteURL', 'supportURL', 'privacyPolicyURL', 'termsOfServiceURL', 'defaultPrompt',
    'brandColor', 'composerIcon', 'logo',
  ], 'Public listing');
  assertText(listing.displayName, 'Display name', 30);
  assertText(listing.shortDescription, 'Subtitle', 30);
  assertText(listing.longDescription, 'Long description', 4000);
  assert.equal(listing.category, 'Data & Analytics');
  assert.deepEqual(listing.capabilities, ['Read', 'Write']);

  for (const field of ['websiteURL', 'supportURL', 'privacyPolicyURL', 'termsOfServiceURL']) {
    assertHttpsUrl(listing[field], field);
  }

  assert.equal(listing.logo, `./${ICON_PATH}`);
  assert.equal(listing.composerIcon, `./${ICON_PATH}`);
  assert.match(listing.brandColor, /^#[0-9a-f]{6}$/i);
  assert.ok(Array.isArray(listing.defaultPrompt) && listing.defaultPrompt.length === 3, 'Three starter prompts are required.');

  for (const prompt of listing.defaultPrompt) {
    assertText(prompt, 'Starter prompt', 128);
    assert.ok(!/[\r\n]/.test(prompt), 'Starter prompts must be single-line.');
  }

  assert.equal(new Set(listing.defaultPrompt.map(prompt => prompt.trim().replace(/\s+/g, ' '))).size, 3, 'Starter prompts must be unique.');

  return listing;
}

function validateReviewMetadata(metadata, demoRecordingUrl) {
  assertFields(metadata, ['review', 'publication'], 'Submission metadata');
  const { review, publication } = metadata;
  assertFields(review, ['test_cases', 'prompts', 'commerce', 'commerce_description'], 'Review metadata');
  assertFields(review.test_cases, ['positive', 'negative'], 'Review cases');

  for (const [kind, minimum, fields] of [
    ['positive', 5, ['description', 'prompt', 'tools_triggered', 'expected_behavior']],
    ['negative', 3, ['description', 'prompt']],
  ]) {
    const cases = review.test_cases[kind];
    assert.ok(Array.isArray(cases) && cases.length >= minimum, `At least ${minimum} ${kind} cases are required.`);

    for (const reviewCase of cases) {
      assertFields(reviewCase, fields, `${kind} review case`);

      for (const field of fields) {
        assertText(reviewCase[field], `${kind} case ${field}`, 4000);
      }
    }
  }

  assert.ok(Array.isArray(review.prompts) && review.prompts.length > 0 && review.prompts.length <= 20, 'Review prompts are required.');

  for (const prompt of review.prompts) {
    assertText(prompt, 'Review prompt', 4000);
  }

  assert.equal(review.commerce, false, 'Quantified Self does not support commerce through the plugin.');
  assertText(review.commerce_description, 'Commerce description', 4000);
  assertFields(publication, ['release_notes', 'countries'], 'Publication metadata');
  assertText(publication.release_notes, 'Release notes', 4000);
  assert.ok(Array.isArray(publication.countries) && publication.countries.every(country => /^[A-Z]{2}$/.test(country)), 'Countries must use country codes.');

  if (demoRecordingUrl) {
    assertHttpsUrl(demoRecordingUrl, 'Demo recording URL');

    return { ...review, demo_recording_url: demoRecordingUrl };
  }

  return review;
}

function validateMcpConfiguration(config) {
  assertFields(config, ['$schema', 'mcpServers'], 'MCP configuration');
  assert.equal(config.$schema, 'https://agent-plugins.org/schemas/1.0.0/mcp.schema.json');
  assertFields(config.mcpServers, [PLUGIN_NAME], 'MCP servers');
  const server = config.mcpServers[PLUGIN_NAME];
  assertFields(server, ['type', 'url', 'extensions'], 'Hosted MCP server');
  assert.equal(server.type, 'streamable-http');
  assert.equal(server.url, 'https://quantified-self.io/mcp');
  assertFields(server.extensions, ['com.openai'], 'MCP extensions');
  assertFields(server.extensions['com.openai'], ['auth'], 'OpenAI MCP extension');
  const { auth } = server.extensions['com.openai'];
  assertFields(auth, ['type', 'authorizationUrl', 'tokenUrl', 'client', 'resource', 'baseScopes', 'defaultScopes'], 'MCP authentication');
  assert.equal(auth.type, 'oauth');
  assert.equal(auth.authorizationUrl, 'https://quantified-self.io/oauth/authorize');
  assert.equal(auth.tokenUrl, 'https://quantified-self.io/oauth/token');
  assert.equal(auth.resource, server.url);
  assert.deepEqual(auth.client, { mode: 'cimd' });
  assert.deepEqual(auth.baseScopes, ['metrics:read']);
  assert.ok(Array.isArray(auth.defaultScopes) && auth.defaultScopes.length > 0 && auth.defaultScopes.every(scope => /^[a-z-]+:(read|write)$/.test(scope)), 'MCP default scopes must be valid scope strings.');
  const scopes = [...auth.baseScopes, ...auth.defaultScopes];
  assert.equal(new Set(scopes).size, scopes.length, 'MCP scopes must be unique.');
}

function validateIcon(icon) {
  assert.ok(icon.length >= 24 && icon.length <= 5 * 1024 * 1024, 'Public plugin icon must be at most 5 MiB.');
  assert.equal(icon.subarray(0, 8).toString('hex'), '89504e470d0a1a0a', 'Public plugin icon must be PNG.');
  assert.equal(icon.subarray(12, 16).toString(), 'IHDR');
  const width = icon.readUInt32BE(16);
  const height = icon.readUInt32BE(20);
  assert.ok(width === height && width >= 256 && width <= 4096, 'Public plugin icon must be square and at least 256 px.');
}

async function collectSkills(repoRoot, files) {
  await validatePluginSource({ repoRoot });

  for (const skillName of BUNDLED_SKILL_NAMES) {
    const path = `skills/${skillName}`;
    const sourcePath = join(repoRoot, PLUGIN_DIRECTORY, path);
    const names = await readdir(sourcePath);
    assert.deepEqual(names.sort(), ['SKILL.md', 'agents'].sort(), `Unexpected content in ${skillName}.`);
    assert.deepEqual(await readdir(join(sourcePath, 'agents')), ['openai.yaml'], `Unexpected agent files in ${skillName}.`);

    for (const file of ['SKILL.md', 'agents/openai.yaml']) {
      const relativePath = `${path}/${file}`;
      files.set(relativePath, await readSourceFile(repoRoot, `${PLUGIN_DIRECTORY}/${relativePath}`));
    }
  }
}

export function assertReleaseVersionAdvanced(previousVersion, nextVersion) {
  assert.match(previousVersion, VERSION_PATTERN);
  assert.match(nextVersion, VERSION_PATTERN);
  const previous = previousVersion.split('.').map(Number);
  const next = nextVersion.split('.').map(Number);
  const firstDifference = next.findIndex((part, index) => part !== previous[index]);
  assert.ok(firstDifference !== -1 && next[firstDifference] > previous[firstDifference],
    'Increase the plugin template version before releasing changed public package sources.');
}

function checkReleaseVersion(repoRoot, baseRef, version) {
  assert.match(baseRef, /^[a-f0-9]{40}$/, 'Release base must be an exact Git commit SHA.');

  const result = spawnSync('git', [
    'diff', '--quiet', baseRef, 'HEAD', '--',
    PLUGIN_DIRECTORY,
    ICON_SOURCE,
    'tools/quantified-self-plugin/submission-tool.mjs',
    'tools/quantified-self-plugin/plugin-tool.mjs',
  ], { cwd: repoRoot });

  if (result.status === 0) {
    return;
  }

  assert.equal(result.status, 1, 'Unable to compare plugin sources against the release base.');

  const previous = JSON.parse(execFileSync('git', ['show', `${baseRef}:${PLUGIN_DIRECTORY}/plugin.template.json`], {
    cwd: repoRoot,
    encoding: 'utf8',
  }));

  assertReleaseVersionAdvanced(previous.version, version);
}

export async function buildPublicSubmission({
  repoRoot = DEFAULT_REPO_ROOT,
  outputDirectory = join(repoRoot, 'tmp', 'plugin-submission'),
  demoRecordingUrl,
  releaseBase,
} = {}) {
  const template = await readSourceJson(repoRoot, `${PLUGIN_DIRECTORY}/plugin.template.json`);
  const listing = validateListing(template);

  if (releaseBase) {
    checkReleaseVersion(repoRoot, releaseBase, template.version);
  }

  const metadata = await readSourceJson(repoRoot, `${PLUGIN_DIRECTORY}/submission.metadata.json`);
  const review = validateReviewMetadata(metadata, demoRecordingUrl);
  const config = await readSourceJson(repoRoot, `${PLUGIN_DIRECTORY}/mcp.submission.json`);
  validateMcpConfiguration(config);

  const manifest = {
    $schema: 'https://agent-plugins.org/schemas/1.0.0/plugin.schema.json',
    name: template.name,
    version: template.version,
    description: template.description,
    author: template.author,
    homepage: template.homepage,
    repository: template.repository,
    license: template.license,
    keywords: template.keywords,
    extensions: {
      'com.openai': { interface: listing, review, publication: metadata.publication },
    },
  };

  assertText(manifest.description, 'Plugin description', 4000);
  assertFields(manifest.author, ['name', 'email', 'url'], 'Plugin author');
  assertText(manifest.author.name, 'Author name', 80);
  assertHttpsUrl(manifest.author.url, 'Author URL');
  assertHttpsUrl(manifest.homepage, 'Plugin homepage');
  assertHttpsUrl(manifest.repository, 'Plugin repository');
  const icon = await readSourceFile(repoRoot, ICON_SOURCE);
  validateIcon(icon);

  const files = new Map([
    ['plugin.json', Buffer.from(`${JSON.stringify(manifest, null, 2)}\n`)],
    ['mcp.json', Buffer.from(`${JSON.stringify(config, null, 2)}\n`)],
    [ICON_PATH, icon],
  ]);

  await collectSkills(repoRoot, files);

  await mkdir(outputDirectory, { recursive: true });
  const staging = await mkdtemp(join(resolve(outputDirectory), '.build-'));
  const archiveName = `${PLUGIN_NAME}-${manifest.version}-submission.zip`;
  const archive = join(staging, archiveName);
  const packageRoot = join(staging, 'package');

  try {
    const names = [...files.keys()].sort();

    for (const name of names) {
      const path = join(packageRoot, name);
      await mkdir(dirname(path), { recursive: true });
      await writeFile(path, files.get(name), { mode: 0o644 });
      await utimes(path, PACKAGE_EPOCH, PACKAGE_EPOCH);
    }

    execFileSync('zip', ['-q', '-X', archive, ...names], {
      cwd: packageRoot,
      env: { ...process.env, TZ: 'UTC' },
    });
    execFileSync('unzip', ['-tq', archive]);
    const entries = execFileSync('unzip', ['-Z1', archive], { encoding: 'utf8' }).trim().split('\n');
    assert.deepEqual(entries.sort(), names, 'Public ZIP inventory must exactly match the approved files.');

    for (const name of names) {
      const contents = execFileSync('unzip', ['-p', archive, name], { maxBuffer: 8 * 1024 * 1024 });
      assert.ok(contents.equals(files.get(name)), `Public ZIP contents differ for ${name}.`);
    }

    const archivePath = join(outputDirectory, archiveName);
    await rename(archive, archivePath);

    return { archivePath, version: manifest.version, fileCount: files.size };
  } finally {
    await rm(staging, { recursive: true, force: true });
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const result = await buildPublicSubmission({
      demoRecordingUrl: process.env.QS_PLUGIN_DEMO_RECORDING_URL,
      releaseBase: process.env.QS_PLUGIN_RELEASE_BASE,
    });

    console.log(`Validated ${result.fileCount} files in ${result.archivePath}`);
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
