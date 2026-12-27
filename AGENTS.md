# Agent instructions

Read this file first. For each area you touch, read any `AGENTS.md` files on the path from the repository root to that area. Local instructions add to these rules unless they explicitly override one.

## Working in this repository

- Run the narrowest applicable check after each round of edits. Use the [verification matrix](.agent/rules/verify-changes-with-tests.md) and report any unverified behavior.
- Start agent tasks in their assigned worktree. When intentionally creating a manual worktree or switching checkout references, register the task's worktree with the [Agent Stop hook](docs/ci-testing.md#agent-stop-hook) before editing.
- Keep secrets, signing keys, TLS keys, personal data and production exports outside all checkouts, including symlinks. Load [external local configuration](docs/function-secret-management.md#local-emulators-and-scripts) explicitly for the command that needs it. Local profiles must stay unavailable to CI and deployed runtimes. Use `npm run emulators:local -- …` for interactive Functions emulation and dedicated demo runners for tests and CI.
- Use the exact Firebase CLI pin in `.firebase-tools-version`. Select the intended Node version, install through `npm run firebase:tools`, and invoke Firebase from the root as `npm run firebase -- <args>`. See the [tooling runbook](docs/firebase-tooling.md) for CLI errors or pin changes.
- Never edit `node_modules/` directly. The official Garmin FIT SDK may only be used as a standalone investigation tool outside the Quantified Self, sports-lib and fit-parser checkouts and their dependency trees. Never add or vendor it as a dependency in any of them.
- Use the shared `.agent/` library. Its engineering skills have discovery entries in `.agents/skills/`. The end-user plugin has its own bundled skills.

## Route by task

| When changing or investigating | Read |
| --- | --- |
| Feature planning and delivery, or decisions about dependencies, migrations, authentication, or payments | Use the `engineering-feature-delivery` skill and the [Quantified Self feature delivery rules](docs/agent-workflows.md#feature-delivery). |
| Frontend, Functions, Extensions, or billing tooling | [Frontend](src/AGENTS.md), [Functions](functions/AGENTS.md), [Extensions](extensions/AGENTS.md), or [billing tools](tools/stripe-billing/AGENTS.md) |
| Firestore and callable CRUD boundaries | [Backend CRUD boundary](.agent/rules/backend-crud-boundary.md) |
| Displayed metrics and units | [Canonical metric display](.agent/rules/canonical-metric-display.md) |
| Event summary, list, chart, map, preview, or aggregation reads | [Event summary reads](.agent/rules/event-summary-reads.md) |
| Frontend specs, helper runtime imports, or frontend test runner/CI | [Frontend test environments](.agent/rules/frontend-test-environments.md) |
| Functions emulator specs, runner, or CI | [Functions emulator shards](.agent/rules/functions-emulator-shards.md) |
| Provider/service integrations and queue lifecycle | [Provider integration skill](.agent/skills/connected-provider-integration/SKILL.md) for integration additions/material changes and [monitoring coverage](.agent/rules/queue-monitoring-coverage.md) for integration or queue impact |
| Frontend or Functions paths persisting events or activities | [Firestore write sanitization](.agent/rules/firestore-write-sanitization.md) |
| Sports-lib version changes, parser changes, or reprocessing | [Sports Lib upgrade and reparse skill](.agent/skills/sports-lib-upgrade-and-reparse/SKILL.md) |
| Training workspace, settings, derived metrics, or sports-lib durability | [Training maintenance entry points](docs/training-workspace.md#maintenance-entry-points). Read the shared invariants and update the applicable sections. |
| Training planning features, including frontend- and backend-only changes | [Required MCP impact review](docs/training-workspace.md#planning-change-review). |
| Style or copy fixes to existing Training or Calendar UI that preserve stored data, user actions, and public contracts | Follow the local UI rules and record the MCP no-impact rationale in the verification notes. |
| Manual Health entries | Independently review the [`measurements:write` contract](docs/mcp-server.md#manual-health-measurement-management) for MCP and the Assistant. Use the [Health implementation guidance](.agent/skills/mcp-metric-surface/references/metrics-health-and-sleep.md). |
| Assistant answers, workout suggestions, model prompts, evidence, tool routing, or changes to data/actions that the Assistant can use | [Assistant behavioral evaluation](docs/assistant.md#model-output-evaluation). Check the affected behavior and add or update synthetic cases as needed. |
| MCP tools, responses, scopes, consent, exposed metrics, data contracts, instructions, or plugin metadata, branding, and bundled skills | [MCP surface skill](.agent/skills/mcp-metric-surface/SKILL.md) |
| Production logs, errors, or health since a deployment | [Production log triage skill](.agent/skills/production-log-triage/SKILL.md) and [triage runbook](docs/production-log-triage.md) |
| Read-only Sentry queries | [Sentry setup in the triage runbook](docs/production-log-triage.md#read-only-sentry-queries). |
| Review and fix changes, or resume an existing PR | [Review and finish PR skill](.agent/skills/review-and-finish-pr/SKILL.md) |
| Release notes, deployment status, or a release branch operation | [Git and release effects](docs/agent-workflows.md#git-and-release-effects) |

## Commits, PRs and releases

Use the [maintainer workflows](docs/agent-workflows.md) and check the [Git and release effects](docs/agent-workflows.md#git-and-release-effects) before a base-branch or release action. A push or merge into `develop` can deploy beta Hosting, and one into `main` can deploy production Hosting. Confirm explicit approval for the affected Hosting target before the Git action.

- Before every commit, run `npm run lint:anti-slop` from the repository root. Fix findings in your changes and rerun the check. See [anti-slop checks](docs/ci-testing.md#anti-slop-checks) for setup and scope.
- After verified implementation changes, stage only this task's paths. Use the dominant intent prefix `feat:`, `fix:`, `chore:`, `refactor:`, `test:`, or `docs:`.
- Every new agent-created Git commit must be signed. Use the existing configured signer (`git commit -S`), or an already authorized GitHub-native signed publication after running the applicable checks. Verify the signature, parent and reviewed tree, and verify GitHub reports the commit as Verified after an authorized push. If signing is unavailable, preserve the work and resolve the blocker privately. Never fall back to unsigned commits, use `--no-gpg-sign`, disable signing, alter signing credentials or rewrite history without separate owner authorization.
- For requested fixes on a worktree branch with an open PR, push the verified commits to that PR branch, update its verification notes as needed, and confirm the remote PR head matches. Honor an explicit instruction against pushing. Otherwise, a push needs an explicit request. Force-pushes, merges and base-branch pushes need separate authorization from routine same-PR follow-through.
- When mentioning a pull request number in a reply to the user, always include the pull request's title alongside the number.
- Link issue-related PRs using the [ticket completion rules](docs/agent-workflows.md#ticket-completion). Preserve the existing Hosting-only completion markers on eligible `develop` PRs. Use ordinary references for other feature PRs and for feature commit and squash-merge messages. Reserve GitHub closing keywords for eligible completed issues on the authorized `main` promotion.
- Add newly created issues, epics and subissues to the **Quantified Self IO** GitHub Project (user `jimmykane`, project 2) and verify membership. Preserve existing status unless the user or agreed workflow authorizes changing it.
- Get explicit approval in the current conversation for the specific deployment, release publication, or production/cloud mutation. Implementation, commit, push, preparation, or a generic “go” alone authorizes no deployment. Verify locally and give the exact manual command if deployment remains pending.
- Deleting, purging, or disabling Firebase data or resources requires separate approval identifying the exact target and scope. This covers Firestore, Auth, Storage, Functions, Hosting, Extensions, jobs, queues, configuration and secrets. Read-only inspection is allowed.

## Documentation

When building a feature, review the app Help and update it when needed. Put durable architecture, data flow, operations and maintenance guidance in `docs/` and link new entry points from [README architecture documentation](README.md#architecture-documentation). Keep area-specific instructions close to the code and additive.
