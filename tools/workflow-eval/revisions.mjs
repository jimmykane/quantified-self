import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { appendFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { hostedCases } from './agents-api.mjs';
import { contextFor, snapshot } from './cli.mjs';
import { rubrics } from './rubrics.mjs';

const commit = /^[0-9a-f]{40}$/;
const targets = ['main', 'develop'];

async function readPull(repository, number) {
  const response = await fetch('https://api.github.com/repos/' + repository + '/pulls/' + number, {
    headers: { Authorization: 'Bearer ' + process.env.GH_TOKEN, Accept: 'application/vnd.github+json' },
    redirect: 'error', signal: AbortSignal.timeout(15_000),
  });

  assert.ok(response.ok, 'Cannot verify the pull request with GitHub.');

  return response.json();
}

// Both jobs run the trusted workflow checkout. Only fixed labels, numbers and commit IDs cross the approval boundary.
export async function resolveRevisions(input, directory, getPull = readPull) {
  const { GITHUB_REPOSITORY: repo, PR_NUMBER: number, SUITE: suite, CASE_ID: id } = input;
  assert.equal(input.GITHUB_REF, 'refs/heads/main', 'Start the workflow from main.');
  assert.ok(Object.hasOwn(rubrics, id), 'Unknown workflow case.');
  assert.ok(suite === 'agents-decision' || (suite === 'agents-execution' && hostedCases.includes(id)), 'Unsupported suite or case.');

  const git = (...args) => execFileSync('git', ['-C', directory, ...args], {
    encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'],
  }).trim();

  const verify = sha => {
    assert.match(sha, commit, 'Supply full lowercase commit SHAs.');
    assert.equal(git('cat-file', '-t', sha), 'commit', 'Expected a commit.');
  };

  let baseline = input.BASELINE;
  let candidate = input.CANDIDATE;
  let target;

  if (number) {
    assert.match(number, /^[1-9][0-9]{0,9}$/, 'Supply a positive PR number without #.');
    assert.ok(!baseline && !candidate, 'Use either a PR number or two commit SHAs.');
    const pr = await getPull(repo, number);
    assert.ok(pr.number === Number(number) && pr.state === 'open' && pr.merged === false, 'Select an open PR.');
    assert.ok(pr.head?.repo?.full_name === repo && pr.base?.repo?.full_name === repo, 'Only same-repository PRs are eligible.');
    assert.ok(targets.includes(pr.base.ref), 'Select a PR targeting main or develop.');
    assert.ok(pr.head.ref && String(pr.head.ref) === pr.head.ref, 'Missing PR source branch.');
    git('check-ref-format', 'refs/heads/' + pr.head.ref);
    const remoteTip = branch => git('show-ref', '--verify', '--hash', 'refs/remotes/origin/' + branch);
    verify(pr.head.sha);
    assert.ok(remoteTip(pr.head.ref) === pr.head.sha, 'PR source branch moved. Start a new comparison.');
    // The PR API may report an older base SHA. Pin the target fetched by this job.
    const tip = remoteTip(pr.base.ref);
    verify(tip);
    candidate = pr.head.sha;
    baseline = git('merge-base', '--all', tip, candidate);
    assert.match(baseline, commit, 'Expected exactly one common ancestor.');
    target = { number, branch: pr.base.ref, tip };
  } else {
    for (const sha of [baseline, candidate]) {
      verify(sha);
      const branches = git('branch', '--remotes', '--contains', sha, '--format=%(refname)', 'origin/main', 'origin/develop');
      assert.ok(targets.some(name => branches.split('\n').includes('refs/remotes/origin/' + name)), 'Use commits in main or develop history.');
    }
  }

  assert.notEqual(baseline, candidate, 'Select two different revisions.');
  const packet = sha => contextFor({ id }, snapshot(sha, directory).files, '').text;
  assert.ok(packet(baseline) !== packet(candidate), 'No guidance changed for this case.');

  return { baseline, candidate, target, suite, id };
}

export async function checkRequest(mode, input, directory, getPull) {
  assert.ok(['plan', 'verify'].includes(mode));
  const plan = await resolveRevisions(input, directory, getPull);
  const revisions = JSON.stringify(plan);
  const { target, baseline, candidate, suite, id } = plan;

  if (mode === 'verify') {
    assert.equal(revisions, input.APPROVED_PLAN, 'The PR or its target changed. Start a new comparison for approval.');
    appendFileSync(input.GITHUB_OUTPUT, 'baseline=' + baseline + '\ncandidate=' + candidate + '\n');

    return;
  }

  const source = target ? 'PR #' + target.number + ' into ' + target.branch : 'Committed revisions';
  appendFileSync(input.GITHUB_OUTPUT, 'revisions=' + revisions + '\n');
  appendFileSync(input.GITHUB_STEP_SUMMARY, [
    '### ' + source, '', suite + ' · ' + id, '', '**Before** `' + baseline + '`', '', '**After** `' + candidate + '`', '',
    'Review the [diff](https://github.com/' + input.GITHUB_REPOSITORY + '/compare/' + baseline + '..' + candidate
      + ') before approving two model sessions.', '',
  ].join('\n'));
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    await checkRequest(process.argv[2], process.env, process.cwd());
  } catch (error) {
    // Git and API errors may include untrusted input. Never print their payloads in the public workflow.
    console.error(error instanceof assert.AssertionError && !error.generatedMessage ? error.message : 'Unable to verify the selected revisions.');
    process.exitCode = 1;
  }
}
