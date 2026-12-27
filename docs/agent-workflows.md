# Maintainer workflows for agents

Start with [the root instructions](../AGENTS.md). Use the nearest area instructions and the workflow that matches the request. The [README quick start](../README.md#quick-start) identifies which commands are offline, which use hybrid Firebase, and which read authenticated public snapshots.

## Start or resume work

1. Confirm the checkout, branch, and changed files. Honor a named branch or checkout. Use an isolated worktree for concurrent work when the user has left the choice open.
2. Resolve a referenced issue or PR and verify its relationship to the current branch. Reuse an existing PR for the same scope. When taking over an earlier chat, confirm the recorded commit, remote head, and outstanding work against current state.
3. Preserve unrelated edits and stage explicit paths. A request to review, implement, update a PR, or prepare a release carries the scope of that action. Check the [Git and release effects](#git-and-release-effects) before extending it.
4. For newly created issues, epics or subissues, add them to Quantified Self IO Project 2 and verify membership. Link the requested parent and preserve existing status unless the agreed workflow calls for a status update.

## Shared repository skills

Codex discovers the repository entries in `.agents/skills/`. In Hermes, run `hermes skills trust` once from this checkout on the machine and profile that run the agent. Start the session or job with its working directory inside the checkout. See the [Hermes project skill guide](https://hermesagent.com/docs/user-guide/features/skills#project-local-skills).

- Use `$show-me` in Codex or `/show-me` in Hermes for a visual explanation. The [repo skill](../.agents/skills/show-me/SKILL.md) comes from [HumanLayer at `4d69d20`](https://github.com/humanlayer/skills/tree/4d69d20f6e9b57b4fcf0d501ccfb1be961f0f329/plugins/show-me/skills/show-me).
- Use `$install-anti-slop` in Codex or `/install-anti-slop` in Hermes for an approved Oxlint integration or update. The [repo skill](../.agents/skills/install-anti-slop/SKILL.md) comes from [anti-slop at `63dbb09`](https://github.com/dmmulroy/anti-slop/tree/63dbb09f73438e550a6991dc6d778f979ffbf183/skills/install-anti-slop). Configuring Oxlint in Quantified Self requires maintainer approval for any dependency changes.

## Feature delivery

Install the shared `engineering-feature-delivery` skill in your Codex, Claude Code, or Antigravity profile using the [Engineering Workflows personal setup](https://github.com/jimmykane/engineering-workflows#install-and-update). Use the [latest published stable release](https://github.com/jimmykane/engineering-workflows/releases/latest) and open a fresh client session after installing. Quantified Self uses the personal install because its repository is public.

Start with the ticket or an [Engineering Workflows task brief](https://github.com/jimmykane/engineering-workflows/blob/main/templates/task-brief.md). Include the goal, current behavior and sanitized evidence, constraints, and acceptance checks. Use the shared skill with the scoped Quantified Self instructions and apply these repo rules in every case.

- Use a feature branch for PR work. Get explicit maintainer approval for dependency changes and decisions about migrations, authentication, and payments, including during routine fixes. Pause the affected change while approval is pending and continue independent work within the approved scope.
- Use the [verification matrix](../.agent/rules/verify-changes-with-tests.md) and run relevant type checks. For UI changes, check the main flow and relevant failure states in the browser. Review in-app Help for feature changes and update it as needed.
- Open feature PRs with a `feat:` title or the `feature` label. Put the approved plan in the PR body under `## Implementation plan`. Fill in `### Approach`, `### Acceptance checks` for success and failure, and `### Deviations` with approved changes and reasons or “None”. Summarize private discussions without private links. Keep the plan current on the same PR. Routine fixes can remove the whole section.
- The [Feature PR plan check](../.github/workflows/pr-plan.yml) reads the PR description on creation and updates, including edits. It also recognizes scoped feature titles, `feature:`, `feature/` branches, the `enhancement` label and the explicit plan heading. Reviewers check that the content matches the approved plan.
- Record verification and gaps in the [PR template](../.github/pull_request_template.md). Merge after maintainer review and successful CI on the current PR head. Follow the [Git and release approvals](#git-and-release-effects).

If the skill is unavailable, start from the ticket, sanitized evidence, and scoped repository rules. For a new feature or a change that needs a design or rollout decision, get maintainer approval on a short plan covering scope and acceptance checks before implementing. For routine fixes, stay within agreed behavior.

## Review and finish a change

- Review the diff against the relevant base and the intended behavior. Look for regressions in affected inputs, old data, failure and retry paths, and security or product contracts. For a findings-only request, return prioritized findings with their impact and file locations.
- For review-and-fix requests, repair supported findings, rerun verification for the affected behavior, and inspect the resulting diff. Use the [test matrix](../.agent/rules/verify-changes-with-tests.md) and [CI guide](ci-testing.md). For UI changes, exercise the changed interaction and relevant viewport or theme. For delivery or MCP changes, distinguish local contract checks, transport results, and verified durable outcomes.
- For an existing feature PR, apply the [standing push authorization](../AGENTS.md#commits-prs-and-releases) if it fits. Check that the remote still points to the expected branch before pushing and compare the resulting PR head with the final local commit. Update verification notes when needed and verify the status at that head. Prior evidence can carry forward when its inputs and affected paths still match. When asked to monitor CI, stay with the requested head through the terminal result.
- If the remote has unexpected commits or the named checkout has overlapping edits, inspect how they relate to the task. Preserve both sets of work and surface any genuine conflict in scope.

## Ticket completion

Quantified Self uses `develop` for feature integration and `main` as its default branch. For eligible Hosting-only work that completes an issue already on Quantified Self IO, use the existing [Hosting ticket tracking](ci-testing.md#hosting-ticket-tracking) workflow: put `Completes #123` and `Release target: hosting` on separate lines in the feature PR description. The authorized `develop` merge closes the completed issue and adds `awaiting release`. The workflow removes that label only after successful production Hosting includes the tracked merge commits. Do not duplicate that closure or remove the label early.

For other PRs targeting `develop`, use an ordinary reference such as `Refs #123` and state whether its acceptance checks are complete. Use ordinary references in feature commit messages and the squash or merge message written to `develop` as well. GitHub ignores closing keywords in PR descriptions targeting a non-default branch, but closing keywords in commit messages can close an issue when those commits later reach `main`. Keep partially completed tickets and parent issues with outstanding work open.

When preparing an authorized promotion PR targeting `main`, include `Closes #123` separately only for issues outside the Hosting completion workflow that are fully addressed, verified, and whose agreed completion milestone is that merge. GitHub closes those linked issues on the authorized merge. Check the actual promotion diff, incoming commit messages, proposed promotion merge message and each issue's scope before adding a closing link or reporting merge readiness. Flag an incoming closing keyword for an incomplete or deployment-gated ticket before promotion, even when the PR description uses an ordinary reference. Report the unsafe promotion and obtain an owner-authorized resolution without rewriting shared history or bypassing protections. Use ordinary references on every message surface for issues awaiting another change, successful production deployment, data migration, or a separately approved activation. A merge alone cannot establish those outcomes. Verify the actual status after the authorized merge and report unresolved tickets without directly changing their status unless the owner has authorized that effect.

## Git and release effects

The [CI trigger policy](ci-testing.md#deployment-triggers) is the source for workflow behavior. Check the actual branch, event, and target before acting. Authorization comes from the [root policy](../AGENTS.md#commits-prs-and-releases) and the current request.

| Action | Effect and verification |
| --- | --- |
| Commit locally | Produces a local commit. Check the staged paths and inspect the resulting commit after hooks. |
| Push an existing feature PR branch | Updates that PR and triggers tests on the new head. Check the head SHA and record relevant status. |
| Open a release PR to `main` | Starts a PR review. The later merge is a separate action. |
| Push or merge into `develop` | Runs the common test gate and can deploy beta Hosting. Confirm explicit approval for the beta Hosting effect before the Git action. |
| Push or merge into `main` | Runs the common test gate and can deploy production Hosting. Confirm explicit production approval before taking the action. Successful Hosting can trigger a version tag when the package version changes. |
| Deploy Functions or update Firestore Rules, indexes, or Storage Rules | Each approved operation has its own target and scope. Check the [Firebase tooling guide](firebase-tooling.md) and [Functions release verification](function-secret-management.md#complete-production-deployment). |
| Draft release notes, save a GitHub draft, or publish a release | Return draft notes in the conversation unless the user asks to save them in GitHub. Verify the tag and draft state after a requested save. Publication requires explicit approval and does not trigger a deploy workflow. |
| Draft or publish app changelog or send customer communication | These are distinct from the GitHub release. Preserve draft status on a draft request. Obtain approval before publication or delivery. |

For a status check, distinguish the PR head, CI conclusion, Hosting deploy, active Functions revision, Git tag, published GitHub release, and app changelog. State which evidence establishes the requested result.

## Checkpoint for the next chat

Use the issue or authorized PR notes for work that needs a durable handoff. For local or private work, keep the checkpoint in maintainer-local notes or the final response. Four fields usually suffice:

- Scope and decision, including the issue or PR and the requested outcome.
- Checkout, branch, base and verified head or commit.
- Evidence, including test commands or artifacts and any blocked, skipped, or pending checks.
- Next action, its authorization status, and the known rollout state when relevant.

Keep customer identifiers, raw logs, credentials, personal data and production exports outside repository notes.

## Evaluate workflow changes

Run `npm run test:agent-docs` for local links, skill metadata and adapters, and documented commands. Stage new guidance and link targets first so the check can find them in the Git index. Check skill discovery in a fresh Codex session from the checkout root and a relevant subdirectory. Verify Antigravity discovery in the installed client when available. Skills under `.agent/skills/` are canonical. Keep their regular-file entries in `.agents/skills/` aligned for discovery across checkouts.

Use [workflow prompt cases](../.agent/evals/workflows.json) with isolated synthetic inputs to check routing, completion evidence and permission decisions. In a fresh session per case, give the agent only the scenario and the checkout guidance. Compare its choices with the expected observations after the run. Use fixtures for branch, release, logs or provider data and keep external accounts and targets out of the run. Record failures or unavailable clients with the verification results. Model-based evaluations are optional. CI runs the deterministic checks.

Use the [automated workflow evaluation runner](workflow-evals.md) to compare guidance revisions across Codex, Claude Code, and Antigravity, and test a bounded guidance edit against tuning cases before opening reserved cases.

Use [Model evaluation](workflow-evals.md#on-demand-github-actions) to compare one workflow case with the OpenAI Agents API on demand. Run from `main` and supply an open PR number or two historical commit SHAs. PRs can merge without a live evaluation or a receipt.

For product features that change AI-visible data, actions, prompts or answers, use the [Assistant behavioral evaluation](assistant.md#model-output-evaluation) and the [external MCP behavioral evaluation](mcp-server.md#behavioral-evaluation) as applicable. These evaluate product behavior separately from the engineering workflow skill cases, and require affected synthetic regression checks while paid comparisons remain optional.
