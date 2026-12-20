import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { snapshot } from './cli.mjs';
import { checkRequest, resolveRevisions } from './revisions.mjs';

function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'qs-pr-guidance-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));

  const git = (input, ...args) => execFileSync('git', ['-C', dir, ...args], {
    input, encoding: 'utf8', env: { PATH: process.env.PATH, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' },
  }).trim();

  git('', 'init', '--quiet', '--template=', '--initial-branch=main');

  function revision(text, parent, mode = '100644') {
    const blob = git(text, 'hash-object', '-w', '--stdin');
    const tree = git(mode + ' blob ' + blob + '\tAGENTS.md\n100644 blob ' + blob + '\tignored.js\n', 'mktree');

    return git('Fixture', '-c', 'user.name=Fixture', '-c', 'user.email=test@example.invalid',
      'commit-tree', tree, ...(parent ? ['-p', parent] : []));
  }

  const point = (name, sha) => git('', 'update-ref', 'refs/remotes/origin/' + name, sha);
  const base = revision('Original instructions');
  const tip = revision('Independent target change', base);
  const head = revision('Proposed instructions', base);
  point('main', base);
  point('develop', tip);
  point('feature', head);
  const repo = { full_name: 'owner/repo' };

  const pr = { number: 42, state: 'open', merged: false, draft: true, title: 'Untrusted title',
    base: { ref: 'develop', sha: base, repo }, head: { ref: 'feature', sha: head, repo } };

  const input = { GITHUB_REF: 'refs/heads/main', GITHUB_REPOSITORY: repo.full_name, PR_NUMBER: '42',
    SUITE: 'agents-execution', CASE_ID: 'review-existing-pr', BASELINE: '', CANDIDATE: '',
    GITHUB_OUTPUT: join(dir, 'plan'), GITHUB_STEP_SUMMARY: join(dir, 'summary') };

  return { dir, revision, point, base, tip, head, pr, input };
}

test('an open draft compares only guidance from the common ancestor and PR head, even with stale base metadata', async t => {
  const { dir, base, tip, head, input, pr } = fixture(t);
  let requests = 0;

  const getPull = async (repo, number) => {
    assert.equal(repo, 'owner/repo');
    assert.equal(number, '42');
    requests++;

    return pr;
  };

  await checkRequest('plan', input, dir, getPull);
  const plan = readFileSync(input.GITHUB_OUTPUT, 'utf8').trim().slice('revisions='.length);
  assert.deepEqual(JSON.parse(plan), { baseline: base, candidate: head, target: { number: '42', branch: 'develop', tip },
    suite: input.SUITE, id: input.CASE_ID });
  const summary = readFileSync(input.GITHUB_STEP_SUMMARY, 'utf8');
  assert.ok(summary.includes('/compare/' + base + '..' + head));
  assert.doesNotMatch(summary, /Untrusted title|Proposed instructions|feature/);
  assert.deepEqual([...snapshot(head, dir).files.keys()], ['AGENTS.md']);
  const verified = join(dir, 'verified');
  await checkRequest('verify', { ...input, APPROVED_PLAN: plan, GITHUB_OUTPUT: verified }, dir, getPull);
  assert.equal(requests, 2);
  assert.equal(readFileSync(verified, 'utf8'), 'baseline=' + base + '\ncandidate=' + head + '\n');
});

test('rejects invalid dispatches before looking up a PR', async t => {
  const { dir, input, head } = fixture(t);
  let requests = 0;

  for (const change of [
    { GITHUB_REF: 'refs/heads/feature', WORKFLOW_EVAL_TRUSTED_SHA: head },
    { PR_NUMBER: '42\n' }, { PR_NUMBER: '0' }, { PR_NUMBER: '#42' }, { CANDIDATE: head },
    { BASELINE: head }, { SUITE: 'full' }, { CASE_ID: 'release-draft' }, { CASE_ID: 'unknown' },
  ]) {
    await assert.rejects(checkRequest('plan', { ...input, ...change }, dir, async () => { requests++; }));
  }

  assert.equal(requests, 0);
  assert.equal(existsSync(input.GITHUB_OUTPUT), false);
});

test('rejects closed, merged, foreign or mismatched PRs and changes without relevant guidance', async t => {
  const { dir, input, pr, base, revision, point } = fixture(t);

  for (const change of [
    { state: 'closed' }, { merged: true }, { number: 43 }, { head: { ...pr.head, repo: null } },
    { head: { ...pr.head, repo: { full_name: 'fork/repo' } } }, { base: { ...pr.base, ref: 'feature' } },
    { head: { ...pr.head, sha: base } }, { head: { ...pr.head, ref: 'missing' } },
  ]) {
    await assert.rejects(checkRequest('plan', input, dir, async () => ({ ...pr, ...change })));
  }

  pr.head.sha = revision('Original instructions', base);
  point('feature', pr.head.sha);
  await assert.rejects(checkRequest('plan', input, dir, async () => pr), /No guidance changed/);
  assert.equal(existsSync(input.GITHUB_OUTPUT), false);
});

test('approval cannot be reused after a change of PR, case, target or head', async t => {
  const { dir, input, pr, head, tip, revision, point } = fixture(t);
  const plan = await resolveRevisions(input, dir, async () => pr);

  const verify = (fields, changes) => checkRequest('verify', { ...input, APPROVED_PLAN: JSON.stringify(plan), ...fields },
    dir, async () => ({ ...pr, ...changes }));

  await assert.rejects(verify({ PR_NUMBER: '43' }, { number: 43 }), /changed/);
  await assert.rejects(verify({ CASE_ID: 'training-planning' }), /changed/);
  await assert.rejects(verify({}, { state: 'closed' }), /open PR/);
  await assert.rejects(verify({}, { base: { ...pr.base, ref: 'main' } }), /changed/);
  point('develop', revision('Updated target', tip));
  await assert.rejects(verify(), /changed/);
  point('develop', tip);
  pr.head.sha = revision('Updated PR', head);
  point('feature', pr.head.sha);
  await assert.rejects(verify(), /changed/);
  assert.equal(existsSync(input.GITHUB_OUTPUT), false);
});

test('SHA mode still requires two distinct historical commits in main or develop', async t => {
  const { dir, input, base, tip, head } = fixture(t);
  const history = { ...input, PR_NUMBER: '', BASELINE: base, CANDIDATE: tip, SUITE: 'agents-decision' };
  const result = await resolveRevisions(history, dir);
  assert.equal(result.baseline, base);
  assert.equal(result.candidate, tip);

  for (const candidate of ['', base, head, 'origin/develop', tip.slice(0, 7)]) {
    await assert.rejects(resolveRevisions({ ...history, CANDIDATE: candidate }, dir));
  }
});

test('guidance must be bounded plain text in ordinary files', t => {
  const { dir, revision, base } = fixture(t);

  for (const [mode, text] of [['120000', 'ignored.js'], ['100755', 'executable'],
    ['100644', 'binary\0text'], ['100644', 'x'.repeat(2 * 1024 * 1024 + 1)]]) {
    const sha = revision(text, base, mode);
    assert.throws(() => snapshot(sha, dir), /guidance file/);
  }
});
