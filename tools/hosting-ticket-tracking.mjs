import { execFileSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';

const REPO = 'jimmykane/quantified-self';
const RELEASE_LABEL = 'awaiting release';
const HOSTING_WORKFLOW = '.github/workflows/buildAndDeployMain.yml';
const SHA = /^[a-f0-9]{40}$/;

function isIssueNumber(value) {
  return Number.isSafeInteger(value) && value > 0;
}

function completion(body = '') {
  const lines = [];
  let fence;
  for (const line of body.replace(/<!--[\s\S]*?(?:-->|$)/g, '').split(/\r?\n/)) {
    const marker = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line);
    if (fence) {
      if (marker && marker[1][0] === fence[0] && marker[1].length >= fence.length && !marker[2].trim()) {
        fence = undefined;
      }
    } else if (marker) {
      fence = marker[1];
    } else {
      lines.push(line);
    }
  }
  const issues = lines.map(line => /^Completes #([1-9]\d*)[ \t]*$/.exec(line)?.[1])
    .map(Number).filter(isIssueNumber);
  const targets = lines.filter(line => line.startsWith('Release target:')).map(line => line.trim());
  return { issues: [...new Set(issues)], hosting: targets.length === 1 && targets[0] === 'Release target: hosting' };
}

function isDevelopMerge(pr) {
  return pr.merged === true && pr.base?.ref === 'develop' && pr.base.repo?.full_name === REPO
    && SHA.test(pr.merge_commit_sha);
}

function validatePilot(pr, issueNumber) {
  if (!isDevelopMerge(pr) || !new RegExp(`^Refs #${issueNumber}\\b`, 'm').test(pr.body ?? '')) {
    throw new Error('The pilot requires a merged develop PR with a matching Refs line.');
  }
}

function hasPendingLabel(issue) {
  return issue.labels.some(label => label.name === RELEASE_LABEL);
}

function productionRevision(github, runId) {
  const run = github.read(`actions/runs/${runId}`);
  if (run.path !== HOSTING_WORKFLOW || run.event !== 'push' || run.head_branch !== 'main'
    || run.head_repository?.full_name !== REPO || run.status !== 'completed'
    || run.conclusion !== 'success' || !SHA.test(run.head_sha) || !isIssueNumber(run.run_attempt)) {
    throw new Error(`Run ${runId} is not a successful production Hosting run.`);
  }
  const jobs = github.pages(`actions/runs/${runId}/attempts/${run.run_attempt}/jobs?per_page=100`, 'jobs');
  if (!jobs.some(job => job.name === 'deploy' && job.conclusion === 'success'
    && job.steps?.some(step => step.name === 'Deploy to Firebase' && step.conclusion === 'success'))) {
    throw new Error(`Run ${runId} has no successful Firebase production deploy step.`);
  }
  return run.head_sha;
}

function linkedCompletions(github, issueNumber, current) {
  const timeline = github.pages(`issues/${issueNumber}/timeline?per_page=100`);
  const numbers = new Set(timeline.filter(event => event.event === 'cross-referenced')
    .map(event => event.source?.issue)
    .filter(source => source?.repository_url === `https://api.github.com/repos/${REPO}`
      && source.pull_request && isIssueNumber(source.number))
    .map(source => source.number));
  if (current) numbers.delete(current.number);
  const pulls = [...numbers].map(number => github.read(`pulls/${number}`)).filter(isDevelopMerge)
    .filter(pr => completion(pr.body ?? '').issues.includes(issueNumber));
  if (current) pulls.push(current);
  return pulls;
}

function isHostingOnly(pulls, pilot) {
  return pulls.length > 0 && pulls.every(pr => pr === pilot || completion(pr.body ?? '').hosting);
}

function remainingRevisions(github, pulls, deployed) {
  return [...new Set(pulls.map(pr => pr.merge_commit_sha))]
    .filter(sha => sha !== deployed && github.read(`compare/${sha}...${deployed}`).behind_by !== 0);
}

export function trackHostingTickets(github, { phase, prNumber, runId, pilotIssue, apply = false }) {
  const pilot = pilotIssue !== undefined;
  if (pilot && apply) throw new Error('Pilot runs are read-only.');
  if (!['merge', 'release'].includes(phase) || (phase === 'merge' && !isIssueNumber(prNumber))
    || (phase === 'release' && !isIssueNumber(runId))
    || (pilot && (!isIssueNumber(pilotIssue) || !isIssueNumber(prNumber)))) {
    throw new Error('Use merge --pr NUMBER or release --run ID. Add --pr and --pilot-issue for a read-only release pilot.');
  }
  const pr = prNumber === undefined ? undefined : github.read(`pulls/${prNumber}`);
  if (pilot) validatePilot(pr, pilotIssue);

  if (phase === 'merge') {
    const markers = completion(pr.body ?? '');
    if (!isDevelopMerge(pr) || (!pilot && !markers.hosting)) return [];
    const numbers = pilot ? [pilotIssue] : markers.issues;
    const plans = [];
    for (const number of numbers) {
      const issue = github.read(`issues/${number}`);
      if (issue.pull_request || (issue.state === 'closed' && issue.state_reason !== 'completed')) continue;
      const pulls = linkedCompletions(github, number, pr);
      if (!isHostingOnly(pulls, pilot ? pr : undefined)) continue;
      const item = github.projectItem(number);
      if (item === null || item?.isArchived) continue;
      // Replaying a merge after its deployment must not re-add the label.
      const latest = hasPendingLabel(issue) ? null : github.latestProductionRun();
      const pending = !latest || remainingRevisions(github, pulls, productionRevision(github, latest)).length > 0;
      const label = pending && !hasPendingLabel(issue) ? 'add' : 'keep';
      const project = item?.status === 'Done' ? 'keep Done' : 'set Done';
      plans.push({ issue: number, pr: pr.number, mergeSha: pr.merge_commit_sha,
        project, projectStatus: item?.status ?? null, label });
      if (apply) {
        if (!item) throw new Error('Project write access is required.');
        if (project === 'set Done') github.setDone(item.id);
        if (label === 'add') github.addLabel(number);
      }
    }
    return plans;
  }

  const deployed = productionRevision(github, runId);
  const issues = pilot ? [github.read(`issues/${pilotIssue}`)] : github.pages(
    `issues?state=all&labels=${encodeURIComponent(RELEASE_LABEL)}&per_page=100`,
  );
  const plans = [];
  for (const issue of issues) {
    if (issue.pull_request || !hasPendingLabel(issue)) continue;
    const pulls = linkedCompletions(github, issue.number, pilot ? pr : undefined);
    if (!isHostingOnly(pulls, pilot ? pr : undefined)) continue;
    const pending = remainingRevisions(github, pulls, deployed);
    const label = pending.length === 0 ? 'remove' : 'keep';
    plans.push({ issue: issue.number, deployed, pending, label });
    if (apply && label === 'remove') github.removeLabel(issue.number);
  }
  return plans;
}

export function createGitHub({ apply, phase }, execute = execFileSync) {
  const projectToken = process.env.QS_HOSTING_TICKET_PROJECT_TOKEN;
  if (apply && phase === 'merge' && !projectToken) {
    throw new Error('Set QS_HOSTING_TICKET_PROJECT_TOKEN before enabling merge writes.');
  }
  const env = { ...process.env };
  delete env.QS_HOSTING_TICKET_PROJECT_TOKEN;
  const projectEnv = projectToken ? { ...env, GH_TOKEN: projectToken } : env;
  function api(args, auth = env) {
    const output = execute('gh', ['api', '--hostname', 'github.com', ...args], {
      encoding: 'utf8', env: auth, maxBuffer: 16 * 1024 * 1024,
    });
    return output ? JSON.parse(output) : null;
  }
  function read(path) {
    return api(['--method', 'GET', `repos/${REPO}/${path}`]);
  }
  function pages(path, key) {
    const result = api(['--method', 'GET', '--paginate', '--slurp', `repos/${REPO}/${path}`]);
    return result.flatMap(page => key ? page[key] : page);
  }
  function projectGraphQL(query, fields) {
    const variables = Object.entries(fields).flatMap(([name, value]) => [
      typeof value === 'number' ? '-F' : '-f', `${name}=${value}`,
    ]);
    return api(['graphql', '-f', `query=${query}`, ...variables], projectEnv).data;
  }
  const project = () => projectGraphQL(`query {
    user(login: "jimmykane") { projectV2(number: 2) { id field(name: "Status") {
      ... on ProjectV2SingleSelectField { id options { id name } }
    } } }
  }`, {}).user.projectV2;
  return {
    read, pages,
    latestProductionRun: () => read(`actions/workflows/${HOSTING_WORKFLOW.split('/').at(-1)}/runs?branch=main&event=push&status=success&per_page=1`)
      .workflow_runs[0]?.id,
    projectItem(number) {
      // The repository token can preview issue labels. A local login or project token can also read Project 2.
      if (process.env.GITHUB_ACTIONS === 'true' && !projectToken) return undefined;
      const result = projectGraphQL(`query($number: Int!) {
        repository(owner: "jimmykane", name: "quantified-self") { issue(number: $number) {
          projectItems(first: 50, includeArchived: true) {
            pageInfo { hasNextPage }
            nodes { id isArchived project { number owner { ... on User { login } } }
              fieldValueByName(name: "Status") { ... on ProjectV2ItemFieldSingleSelectValue { name } }
            }
          }
        } }
      }`, { number });
      const items = result.repository.issue.projectItems;
      const item = items.nodes.find(node => node.project.number === 2 && node.project.owner.login === 'jimmykane');
      if (!item && items.pageInfo.hasNextPage) throw new Error(`Project 2 membership could not be resolved for #${number}.`);
      return item ? { id: item.id, isArchived: item.isArchived, status: item.fieldValueByName?.name } : null;
    },
    setDone(item) {
      const { id, field } = project();
      const option = field.options.find(choice => choice.name === 'Done');
      if (!option) throw new Error('Project 2 has no Done status.');
      projectGraphQL(`mutation($project: ID!, $item: ID!, $field: ID!, $option: String!) {
        updateProjectV2ItemFieldValue(input: {
          projectId: $project, itemId: $item, fieldId: $field, value: { singleSelectOptionId: $option }
        }) { projectV2Item { id } }
      }`, { project: id, item, field: field.id, option: option.id });
    },
    addLabel: number => api(['--method', 'POST', `repos/${REPO}/issues/${number}/labels`, '-f', `labels[]=${RELEASE_LABEL}`]),
    removeLabel: number => api(['--method', 'DELETE', `repos/${REPO}/issues/${number}/labels/${encodeURIComponent(RELEASE_LABEL)}`]),
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { positionals, values } = parseArgs({
    allowPositionals: true,
    options: { pr: { type: 'string' }, run: { type: 'string' }, 'pilot-issue': { type: 'string' }, apply: { type: 'boolean' } },
  });
  if (positionals.length !== 1) throw new Error('Choose exactly one phase: merge or release.');
  const options = { phase: positionals[0], prNumber: values.pr === undefined ? undefined : Number(values.pr),
    runId: values.run === undefined ? undefined : Number(values.run),
    pilotIssue: values['pilot-issue'] === undefined ? undefined : Number(values['pilot-issue']), apply: values.apply ?? false };
  const plans = trackHostingTickets(createGitHub(options), options);
  console.log(JSON.stringify({ mode: options.apply ? 'apply' : 'dry-run', phase: options.phase, plans }, null, 2));
}
