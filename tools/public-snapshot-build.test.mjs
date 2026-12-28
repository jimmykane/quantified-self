import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { load } from 'js-yaml';

const root = new URL('../', import.meta.url);
const { scripts, devDependencies } = JSON.parse(readFileSync(new URL('package.json', root), 'utf8'));

test('every build refreshes both snapshots and requires their validated server files', () => {
  assert.match(scripts.build, /^npm run generate:public-snapshots && /);

  for (const configuration of ['beta', 'production']) {
    const build = `build-${configuration}`;
    assert.equal(scripts[build], `npm run generate:public-snapshots && npm run ${build}:output`);
  }

  for (const name of ['build', 'build-beta:output', 'build-production:output']) {
    assert.match(scripts[name], /QS_REQUIRE_PUBLIC_PRICING_SNAPSHOT=true/);
    assert.match(scripts[name], /QS_REQUIRE_PUBLIC_RELEASES_SNAPSHOT=true/);
  }

  assert.match(scripts['test:public-snapshots'], /public-snapshot-firestore.test.mjs/);
  assert.match(scripts['test:public-snapshots'], /generate-public-releases-snapshot.test.mjs/);
  assert.ok(devDependencies['google-auth-library']);
});

test('Hosting builds copy only the two validated public snapshots into the public asset directory', () => {
  const angular = JSON.parse(readFileSync(new URL('angular.json', root), 'utf8'));
  const assets = angular.projects['track-tools'].architect.build.options.assets;
  assert.deepEqual(assets.filter(asset => asset.input === 'tmp'), [{
    glob: '{public-pricing-snapshot,public-releases-snapshot}.json',
    input: 'tmp',
    output: 'assets/public-snapshots',
  }]);
});

test('PR Hosting checks build both configurations with synthetic snapshots and read-only permissions', () => {
  const workflow = load(readFileSync(new URL('.github/workflows/hosting-build-check.yml', root), 'utf8'));
  const job = workflow.jobs.build;
  assert.deepEqual(Object.keys(workflow.on), ['pull_request']);
  assert.deepEqual(workflow.permissions, { contents: 'read' });
  assert.deepEqual(job.strategy.matrix.configuration, ['beta', 'production']);
  assert.equal(job.environment, undefined);
  assert.equal(job.permissions, undefined);
  assert.deepEqual(
    job.steps.flatMap(step => step.run ? [step.run] : []),
    ['npm ci', 'node tools/write-hosting-build-fixtures.mjs', 'npm run "build-${QS_HOSTING_CONFIGURATION}:output"'],
  );
  assert.ok(job.steps.every(step => !step.uses || /^actions\/(checkout|setup-node)@/.test(step.uses)));
});

test('protected Hosting builds select the repo Node runtime and supply ADC before building', () => {
  for (const [file, account, build, environment] of [
    ['buildAndDeployMain.yml', 'qs-github-production-hosting', 'build-production', 'production-hosting'],
    ['buildAndDeployBeta.yml', 'qs-github-beta-hosting', 'build-beta', 'beta-hosting'],
  ]) {
    const workflow = load(readFileSync(new URL(`.github/workflows/${file}`, root), 'utf8'));
    const job = workflow.jobs.deploy;
    const authIndex = job.steps.findIndex(step => step.uses?.startsWith('google-github-actions/auth@'));
    const nodeIndex = job.steps.findIndex(step => step.uses?.startsWith('actions/setup-node@'));
    const buildIndex = job.steps.findIndex(step => step.run?.includes(`npm run ${build}`));
    assert.ok(authIndex >= 0 && authIndex < buildIndex);
    assert.ok(nodeIndex >= 0 && nodeIndex < buildIndex, `${file} must select Node before building`);
    assert.equal(job.steps[nodeIndex].with['node-version-file'], '.nvmrc', file);
    assert.equal(job.steps[nodeIndex].with['node-version'], undefined, file);
    assert.equal(job.environment, environment);
    assert.equal(job.permissions['id-token'], 'write');
    const auth = job.steps[authIndex].with;
    assert.equal(auth.service_account, `${account}@quantified-self-io.iam.gserviceaccount.com`);
    assert.equal(auth.create_credentials_file, true);
    assert.equal(auth.export_environment_variables, true);
    assert.equal(auth.credentials_json, undefined);
  }

  assert.match(readFileSync(new URL('.gitignore', root), 'utf8'), /^gha-creds-\*\.json$/m);
});
