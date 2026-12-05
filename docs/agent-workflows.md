# Maintainer workflows for agents

Start with [the root instructions](../AGENTS.md). Use the nearest area instructions and the workflow that matches the request. The [README quick start](../README.md#quick-start) identifies which commands are offline, which use hybrid Firebase, and which read authenticated public snapshots.

## Start or resume work

1. Confirm the checkout, branch, and changed files. Honor a named branch or checkout. Use an isolated worktree for concurrent work when the user has left the choice open.
2. Resolve a referenced issue or PR and verify its relationship to the current branch. Reuse an existing PR for the same scope. When taking over an earlier chat, confirm the recorded commit, remote head, and outstanding work against current state.
3. Preserve unrelated edits and stage explicit paths. A request to review, implement, update a PR, or prepare a release carries the scope of that action. Check the [Git and release effects](#git-and-release-effects) before extending it.
4. For newly created issues, epics or subissues, add them to Quantified Self IO Project 2 and verify membership. Link the requested parent and preserve existing status unless the agreed workflow calls for a status update.

## Feature delivery

Use this workflow for new features and changes that need a design or rollout decision. For routine fixes within agreed behavior, proceed directly with the applicable verification. When the maintainer has already approved a plan, use that scope and its decisions.

### Plan and confirm scope

Start with the ticket and a sanitized example of the current behavior. Read the relevant code, tests, and scoped repository instructions. Use authorized MCP access to retrieve approved documents or ticket details when needed. Use synthetic fixtures or sanitized examples in prompts, tickets, and PR evidence. Keep credentials and customer data outside them.

Write a short plan for the maintainer with these four elements.

- The intended behavior on the main path and relevant failure paths.
- The implementation scope, constraints, code and tests involved, and any agreed exclusions.
- Decisions the maintainer needs to make about dependencies, migrations, authentication, or payments.
- Acceptance criteria and how to verify them, including the applicable tests, type checks, and browser scenarios.

A planning request ends with the proposal for review. Begin implementation once the maintainer approves the plan. Dependency changes and decisions about migrations, authentication, and payments need explicit maintainer approval, including during routine fixes. The maintainer can approve named decisions together with the plan. If new information changes the agreed scope or creates a new decision in one of these areas, bring the decision back to the maintainer and continue any independent work within scope. Deployment uses the separate [Git and release approvals](#git-and-release-effects).

### Implement, verify, and review

Use a feature branch for work that will go through a PR. Implement within the approved scope and run the [applicable checks](../.agent/rules/verify-changes-with-tests.md), including type checks when relevant. For UI changes, exercise the main flow and relevant failure states in the browser. Record the environment, scenarios, results, and any coverage gaps. Check whether the feature needs an app Help update.

Use the [PR template](../.github/pull_request_template.md) when drafting the feature PR. Link the ticket or approved plan and record decisions, verification by the agent, maintainer review, and remaining risks. Include the commit under review and distinguish executed checks from checks still pending. The maintainer reviews the diff against the ticket and verifies the relevant flows. Merge after maintainer review and successful CI on the current PR head, subject to the [Git and release effects](#git-and-release-effects).

## Review and finish a change

- Review the diff against the relevant base and the intended behavior. Look for regressions in affected inputs, old data, failure and retry paths, and security or product contracts. For a findings-only request, return prioritized findings with their impact and file locations.
- For review-and-fix requests, repair supported findings, rerun verification for the affected behavior, and inspect the resulting diff. Use the [test matrix](../.agent/rules/verify-changes-with-tests.md) and [CI guide](ci-testing.md). For UI changes, exercise the changed interaction and relevant viewport or theme. For delivery or MCP changes, distinguish local contract checks, transport results, and verified durable outcomes.
- For an existing feature PR, apply the [standing push authorization](../AGENTS.md#commits-prs-and-releases) if it fits. Check that the remote still points to the expected branch before pushing and compare the resulting PR head with the final local commit. Update verification notes when needed and verify the status at that head. Prior evidence can carry forward when its inputs and affected paths still match. When asked to monitor CI, stay with the requested head through the terminal result.
- If the remote has unexpected commits or the named checkout has overlapping edits, inspect how they relate to the task. Preserve both sets of work and surface any genuine conflict in scope.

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

Use [workflow prompt cases](../.agent/evals/workflows.json) with isolated synthetic inputs to check routing, completion evidence and permission decisions. In a fresh session per case, give the agent only the scenario and the checkout guidance. Compare its choices with the expected observations after the run. Use fixtures for branch, release, logs or provider data and keep external accounts and targets out of the run. Record failures or unavailable clients with the verification results. Run model-based evaluations for substantive workflow changes. CI runs the deterministic checks.
