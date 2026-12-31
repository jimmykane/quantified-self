import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { load } from 'js-yaml';
import { createGitHub, trackHostingTickets } from './hosting-ticket-tracking.mjs';

const repo = 'jimmykane/quantified-self';
const merge = 'a'.repeat(40);
const followup = 'b'.repeat(40);
const deployed = 'c'.repeat(40);
const markers = 'Completes #42\nRelease target: hosting';
const releaseLabel = { name: 'awaiting release' };
const jobsPath = 'actions/runs/50/attempts/1/jobs?per_page=100';
const issuesPath = 'issues?state=all&labels=awaiting%20release&per_page=100';

function pull(number, sha, body = markers) {
  return { number, body, merged: true, base: { ref: 'develop', repo: { full_name: repo } }, merge_commit_sha: sha };
}

function reference(number) {
  return { event: 'cross-referenced', source: { issue: {
    number, repository_url: `https://api.github.com/repos/${repo}`, pull_request: {},
  } } };
}

function fixture() {
  const ticket = { number: 42, labels: [], state: 'open' };

  const reads = {
    'pulls/90': pull(90, merge),
    'issues/42': ticket,
    'actions/runs/50': {
      path: '.github/workflows/buildAndDeployMain.yml', event: 'push', head_branch: 'main',
      head_repository: { full_name: repo }, status: 'completed', conclusion: 'success',
      head_sha: deployed, run_attempt: 1,
    },
    [`compare/${merge}...${deployed}`]: { behind_by: 0 },
    [`compare/${followup}...${deployed}`]: { behind_by: 2 },
  };

  const pages = {
    'issues/42/timeline?per_page=100': [reference(90)],
    [issuesPath]: [ticket],
    [jobsPath]: [{
      name: 'deploy', conclusion: 'success', steps: [{ name: 'Deploy to Firebase', conclusion: 'success' }],
    }],
  };

  const writes = [];

  function lookup(data, path) {
    assert.ok(Object.hasOwn(data, path), `Unexpected GitHub request: ${path}`);

    return data[path];
  }

  const github = {
    read: path => lookup(reads, path),
    pages: path => lookup(pages, path),
    latestProductionRun: () => undefined,
    closeIssue: id => writes.push(['close', id]),
    addLabel: id => writes.push(['add', id]),
    removeLabel: id => writes.push(['remove', id]),
  };

  return { github, reads, pages, ticket, writes };
}

const mergeOptions = { phase: 'merge', prNumber: 90 };
const releaseOptions = { phase: 'release', runId: 50 };

test('merge preview plans both updates, and rerunning completed work makes no writes', () => {
  const { github, ticket, writes } = fixture();
  assert.deepEqual(trackHostingTickets(github, mergeOptions), [{
    issue: 42, pr: 90, mergeSha: merge, state: 'close as completed', label: 'add',
  }]);
  assert.deepEqual(writes, []);
  trackHostingTickets(github, { ...mergeOptions, apply: true });
  assert.deepEqual(writes, [['close', 42], ['add', 42]]);
  writes.length = 0;
  ticket.labels.push(releaseLabel);
  Object.assign(ticket, { state: 'closed', state_reason: 'completed' });
  trackHostingTickets(github, { ...mergeOptions, apply: true });
  assert.deepEqual(writes, []);
});

test('ignores mentions, examples, unmerged PRs, and incompatible rollout targets', () => {
  const { github, reads, writes } = fixture();

  for (const body of [
    'Refs #42\nRelease target: hosting',
    '~~~text\nCompletes #42\n~~~\nRelease target: hosting',
    '<!--\nCompletes #42\n-->\nRelease target: hosting',
    'Completes #42\nRelease target: functions',
    `${markers}\nRelease target: rules`,
  ]) {
    reads['pulls/90'].body = body;
    assert.deepEqual(trackHostingTickets(github, { ...mergeOptions, apply: true }), []);
  }

  reads['pulls/90'] = { ...pull(90, merge), merged: false };
  assert.deepEqual(trackHostingTickets(github, { ...mergeOptions, apply: true }), []);
  assert.deepEqual(writes, []);
});

test('a develop push tracks each matching merged PR and ignores unrelated commits and associations', () => {
  const { github, reads, pages, writes } = fixture();
  const before = 'd'.repeat(40);
  const direct = 'e'.repeat(40);
  const mergedAt = '2026-12-09T12:00:00Z';
  const fromFork = pull(91, followup, 'Completes #43\nRelease target: hosting');
  fromFork.head = { repo: { full_name: 'contributor/quantified-self' } };
  reads['pulls/91'] = fromFork;
  reads['issues/43'] = { number: 43, labels: [], state: 'open' };
  pages['issues/43/timeline?per_page=100'] = [];
  const assoc = pr => ({ ...pr, merged_at: mergedAt });
  pages[`commits/${merge}/pulls?per_page=100`] = [assoc(reads['pulls/90'])];
  pages[`commits/${direct}/pulls?per_page=100`] = [
    assoc(reads['pulls/90']),
    { ...assoc(pull(92, direct)), base: { ref: 'main' } },
    { ...pull(93, direct), merged_at: null },
    assoc(pull(94, direct)),
  ];
  reads['pulls/94'] = { ...pull(94, direct), merged: false };
  pages[`commits/${followup}/pulls?per_page=100`] = [assoc(fromFork), assoc(fromFork)];
  github.pushedCommits = (base, head) => {
    assert.equal(base, before);
    assert.equal(head, followup);

    return [merge, direct, followup].map(sha => ({ sha }));
  };

  const options = { phase: 'merge-push', before, after: followup };
  const preview = trackHostingTickets(github, options);
  assert.deepEqual(preview.map(plan => plan.pr), [90, 91]);
  assert.deepEqual(writes, []);
  assert.deepEqual(trackHostingTickets(github, { ...options, apply: true }), preview);
  assert.deepEqual(writes, [['close', 42], ['add', 42], ['close', 43], ['add', 43]]);

  for (const invalid of [{ before: '0'.repeat(40) }, { after: undefined }, { prNumber: 90 }]) {
    assert.throws(() => trackHostingTickets(github, { ...options, ...invalid }), /bounds of a develop push/);
  }
});

test('compares the entire pushed range and rejects a non-fast-forward range', () => {
  let behindBy = 0;

  const github = createGitHub((command, args) => {
    assert.equal(command, 'gh');
    assert.deepEqual(args, [
      'api', '--hostname', 'github.com', '--method', 'GET', '--paginate', '--slurp',
      `repos/${repo}/compare/${merge}...${deployed}?per_page=100`,
    ]);

    return JSON.stringify([followup, deployed].map(sha => ({ behind_by: behindBy, commits: [{ sha }] })));
  });

  assert.deepEqual(github.pushedCommits(merge, deployed), [{ sha: followup }, { sha: deployed }]);
  behindBy = 1;
  assert.throws(() => github.pushedCommits(merge, deployed), /must be a fast-forward/);
});

test('preserves issues closed for reasons other than completion', () => {
  const { github, ticket, writes } = fixture();
  Object.assign(ticket, { state: 'closed', state_reason: 'not_planned' });
  assert.deepEqual(trackHostingTickets(github, { ...mergeOptions, apply: true }), []);
  assert.deepEqual(writes, []);
});

test('does not re-add the label when replaying a merge that already shipped', () => {
  const { github, ticket, writes } = fixture();
  github.latestProductionRun = () => 50;
  Object.assign(ticket, { state: 'closed', state_reason: 'completed' });
  assert.equal(trackHostingTickets(github, { ...mergeOptions, apply: true })[0].label, 'keep');
  assert.deepEqual(writes, []);
});

test('successful production deploy clears only tickets whose full Hosting work shipped', () => {
  const { github, ticket, reads, pages, writes } = fixture();
  ticket.labels.push(releaseLabel);
  reads['pulls/91'] = pull(91, followup);
  const timeline = pages['issues/42/timeline?per_page=100'];
  timeline.push(reference(91));
  assert.deepEqual(trackHostingTickets(github, { ...releaseOptions, apply: true }), [
    { issue: 42, deployed, pending: [followup], label: 'keep' },
  ]);
  assert.deepEqual(writes, []);
  reads[`compare/${followup}...${deployed}`] = { behind_by: 0 };
  assert.equal(trackHostingTickets(github, releaseOptions)[0].label, 'remove');
  assert.deepEqual(writes, []);
  trackHostingTickets(github, { ...releaseOptions, apply: true });
  assert.deepEqual(writes, [['remove', 42]]);
});

test('requires a linked completion and leaves mixed-target tickets labeled', () => {
  const { github, ticket, pages, reads, writes } = fixture();
  ticket.labels.push(releaseLabel);
  const timeline = pages['issues/42/timeline?per_page=100'];
  timeline.length = 0;
  assert.deepEqual(trackHostingTickets(github, { ...releaseOptions, apply: true }), []);
  timeline.push(reference(90), reference(91));
  reads['pulls/91'] = pull(91, followup, 'Completes #42\nRelease target: functions');
  assert.deepEqual(trackHostingTickets(github, { ...releaseOptions, apply: true }), []);
  assert.deepEqual(writes, []);
});

test('requires a successful production Hosting run and deploy step', () => {
  const { github, reads, pages, writes } = fixture();
  const run = reads['actions/runs/50'];

  for (const invalid of [{ head_branch: 'develop' }, { conclusion: 'cancelled' },
    { conclusion: 'failure' }, { path: '.github/workflows/buildAndDeployBeta.yml' }]) {
    reads['actions/runs/50'] = { ...run, ...invalid };
    assert.throws(() => trackHostingTickets(github, { ...releaseOptions, apply: true }), /not a successful production Hosting run/);
  }

  reads['actions/runs/50'] = run;
  pages[jobsPath][0].steps[0].conclusion = 'skipped';
  assert.throws(() => trackHostingTickets(github, { ...releaseOptions, apply: true }), /no successful Firebase/);
  assert.deepEqual(writes, []);
});

test('legacy issue pilot can preview both phases and cannot write', () => {
  const { github, ticket, reads, writes } = fixture();
  ticket.labels.push(releaseLabel);
  reads['pulls/90'].body = 'Refs #42. Previous zoom.';
  const pilot = { prNumber: 90, pilotIssue: 42 };
  assert.equal(trackHostingTickets(github, { ...mergeOptions, ...pilot })[0].issue, 42);
  assert.equal(trackHostingTickets(github, { ...releaseOptions, ...pilot })[0].label, 'remove');

  for (const options of [mergeOptions, releaseOptions]) {
    assert.throws(() => trackHostingTickets(github, { ...options, ...pilot, apply: true }), /read-only/);
  }

  assert.deepEqual(writes, []);
});

test('closes the repository issue as completed through the REST API', () => {
  const github = createGitHub((command, args) => {
    assert.equal(command, 'gh');
    assert.deepEqual(args, [
      'api', '--hostname', 'github.com', '--method', 'PATCH', `repos/${repo}/issues/42`,
      '-f', 'state=closed', '-f', 'state_reason=completed',
    ]);

    return JSON.stringify({ number: 42, state: 'closed', state_reason: 'completed' });
  });

  assert.equal(github.closeIssue(42).state_reason, 'completed');
});

test('the Actions workflow serializes tracking and uses only the repository token', () => {
  const source = readFileSync(new URL('../.github/workflows/hostingTicketTracking.yml', import.meta.url), 'utf8');
  const workflow = load(source);
  assert.deepEqual(Object.keys(workflow.on), ['push', 'workflow_run']);
  assert.deepEqual(workflow.on.push, { branches: ['develop'] });
  assert.deepEqual(workflow.on.workflow_run, {
    workflows: ['MAIN HOSTING Build and Deploy'], types: ['completed'], branches: ['main'],
  });
  assert.equal(workflow.concurrency.queue, 'max');
  const { merged, released } = workflow.jobs;
  assert.match(merged.if, /github\.event_name == 'push' && !github\.event\.created && !github\.event\.deleted && !github\.event\.forced/);
  const mergeStep = merged.steps.find(step => step.run);
  assert.equal(mergeStep.env.BEFORE_SHA, '${{ github.event.before }}');
  assert.equal(mergeStep.env.AFTER_SHA, '${{ github.event.after }}');
  assert.match(mergeStep.run, /merge-push --before "\$BEFORE_SHA" --after "\$AFTER_SHA"/);

  for (const [job, ref] of [[merged, '${{ github.sha }}'], [released, 'refs/heads/main']]) {
    const checkout = job.steps.find(step => step.uses === 'actions/checkout@v4');
    assert.deepEqual(checkout.with, { ref, 'persist-credentials': false });
    const script = job.steps.find(step => step.run);
    assert.match(script.run, /if \[\[ "\$ENABLE_WRITES" == true \]\]; then args\+=\(--apply\); fi/);
    assert.equal(script.env.GH_TOKEN, '${{ github.token }}');
    assert.deepEqual(job.permissions, { actions: 'read', contents: 'read', issues: 'write', 'pull-requests': 'read' });
  }

  assert.doesNotMatch(source, /secrets\./);
});
