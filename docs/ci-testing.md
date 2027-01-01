# CI test coverage

`.github/workflows/_run-tests.yml` is the shared full test gate for branch pushes, pull requests with code changes,
beta/main builds and approved manual deployment workflows. Independent jobs run the same mandatory checks on separate Ubuntu runners:

| Job | Required checks |
| --- | --- |
| `unit_tests` | Credentials, workflow/emulator coverage contracts, monitoring definitions, plugin validation, Angular lint and [anti-slop checks](#anti-slop-checks) |
| `functions_tests` | Functions install/lint, the complete ordinary suite and SDK-backed Web Push monitoring checks |
| `functions_build` | Functions build, entrypoint discovery overrides, secret bindings, Firebase manifest and MCP contract |
| `functions_entrypoint_isolated` | Separate Functions build and a fresh-process check of every isolated entrypoint |
| `frontend_plan` | Frontend allocation/policy/shard guards and one automatically balanced plan for the tested commit |
| `frontend_tests` | Two runners covering the complete suite across all three projects |
| `rules_tests` | Firestore and Storage Rules tests with Java/Firebase emulators and the [Admin demo rehearsal](demo-accounts.md#isolated-admin-rehearsal) |
| `functions_emulators` | Complete lifecycle, completion and MCP/data emulator groups |
| `delivery_plan` | Registry/discovery validation and one automatically balanced delivery plan for the tested commit |
| `delivery_emulators` | Two isolated emulator runners covering every delivery spec exactly once |

The two frontend runners depend on the short `frontend_plan` job, and the two delivery runners on `delivery_plan`;
all other suites start independently. Delivery planning uses only Node built-ins and needs no dependency install.
The final `run_tests` job waits for every job above. It uses `always()` and fails unless every dependency succeeded,
including failed, cancelled, skipped or missing results. It preserves the protected-branch check name
`run-tests / run_tests`; no individual successful job can make the required gate green. Reusable-workflow deployment
dependencies continue to wait for the complete gate. The gate also rejects incomplete frontend and delivery reports before
publishing timing hints. Its report validator uses only Node built-ins, so the gate needs no dependency install.

The Android demo workflow builds the PR APK and checks Firebase emulator flows. The
[signed APK smoke test](android-development.md#verify-the-signed-apk-before-distribution) runs on a physical
phone before distributing a signed build.

`npm run test:rules` stages the repository's Firestore and Storage rules in a temporary demo configuration and selects
available loopback ports for both emulators, the hub, and logging. The runner supplies the selected Firestore and Storage
ports to the full Rules suite, so running local emulators can stay available during verification.

Keep suite jobs independent except for their shared scheduling plans when adding CI checks. Add any new mandatory job to the final gate and its executable
failure tests. Do not put frontend or Rules tests back after the Functions suite, or raise per-runner worker limits
to obtain parallelism. Node setup caches npm downloads using the applicable lockfiles; each runner still uses `npm ci`.
The Web Push monitoring checks use the real `firebase-functions/logger` output, so they run after Functions dependencies
are installed in `functions_tests`. Keep SDK-dependent checks out of the root-only validation job; do not add another
Functions installation there or replace the SDK fixture with a mock just to satisfy CI.

The Functions unit, build and isolated-entrypoint jobs install root dependencies because shared sources resolve them
there. The two compiled entrypoint shards run independently on the same revision and the required gate checks both jobs.
Each shard takes a fresh full-discovery snapshot. The discovery shard checks both Firebase discovery overrides,
inherited-target secret bindings and the Firebase manifest. The isolated shard checks every target in a fresh process
and compares its handler and metadata with full discovery. The MCP comparison still uses the PR base SHA or push's
previous SHA, fetched when needed. Only Rules and emulator runners need Java/Firebase Tools; the Rules job shares
the existing emulator binary cache.

Run the complete local entrypoint check with `npm --prefix functions run entrypoint:check`. To reproduce the two CI
commands after `npm --prefix functions run build`, run each compiled shard explicitly.

```bash
npm --prefix functions run entrypoint:check:compiled -- --shard discovery
npm --prefix functions run entrypoint:check:compiled -- --shard isolated
```

The previous serial job took about 32 minutes in [run 37779620977](https://github.com/jimmykane/quantified-self/actions/runs/37779620977):
Functions install/lint/tests/build/contracts took 14m38s and frontend tests took 14m19s. These observed step durations
motivate running the suites concurrently; they do not establish a measured speedup for the split. Extra runners
repeat dependency setup and consume concurrent runner capacity. Measure the full required gate after CI completes.

## Anti-slop checks

Run `npm run lint:anti-slop` after `npm ci` with Node 22. The required `unit_tests` job runs the same
command alongside the existing ESLint checks. The [Oxlint configuration](../oxlint.anti-slop.json)
enforces all 18 generic anti-slop rules and `oxc/no-accumulating-spread` as errors.

Oxlint loads the [bundled rules](../.agent/skills/install-anti-slop/assets/anti-slop/index.ts)
directly. Updating the skill can change CI behavior. Review changes to its assets as lint
changes and run `npm run test:workflows` before merging. No installer step is needed.

- New JavaScript and TypeScript files get a full check across the app, Functions, shared code,
  tools, tests, scripts and root configuration. Local checks include non-ignored untracked files.
- For existing files, the runner checks the complete file and reports errors overlapping added
  or edited lines. Spacing checks also cover the statement immediately following a changed or
  deleted range, so inserting a block or removing a blank line cannot hide a new spacing error
  on an unchanged statement. They use the statement's start rather than its entire body.
  Git-detected renames retain their history. Syntax and tool failures still block CI.
- The [developer portal](developer-portal.md#local-verification) and its regression tests always
  get a full check. The bundled ECharts build and agent assets are excluded from lint inputs.

The default comparison uses the common ancestor of `HEAD` and `origin/develop`. In CI, fork PRs
use the PR base SHA and pushes to `develop` or `main` use the previous tip. The comparison cannot
predate the initial gate adoption recorded in [adoption-revision](../tools/oxlint/adoption-revision).
This keeps a release promotion from retroactively checking code that already existed when the
gate was introduced. New files and edits after adoption remain checked across the complete
branch diff; the full portal check is unchanged. The recorded revision must exist and be an
ancestor of `HEAD`. A missing comparison or adoption revision fails the check. Fetch the
required history and retry. To check just local edits plus
the portal, run `npm run lint:anti-slop -- --base HEAD`. Add `--debug=files` after the npm
separator to list selected paths without running the rules.

Run `npm run hooks:install` once per checkout to enable the Git hooks. Pre-commit runs ESLint's
existing autofixes and stages the results before `npm run lint:anti-slop -- --staged`. The staged
mode compares the Git index with `HEAD`, lints the staged contents and applies the same changed-line
rules. New files and staged developer portal files receive a full-file check. Unstaged and untracked
changes are left out, including additional edits to a partially staged file. The broader agent Stop
and CI checks continue to cover the branch diff and the complete developer portal.

## Ordinary unit runner

All check jobs use Node 22, matching `functions/package.json` rather than testing Functions on an older
runtime. `npm run test:workflows` checks that alignment against the actual YAML.

Frontend and Functions use Vitest 3.2.7 with matching `@vitest/coverage-v8`, including the backported UI-server
security fix. Keep both packages aligned when applying patch updates. Angular 20's builder declares a Vitest
`^3.1.1` peer, while Vitest 3 requires Tinypool `^1.1.1`. The remaining
[Tinypool worker-options advisory](https://github.com/advisories/GHSA-85c8-ppgw-ccpr) is fixed in 2.1.2, outside that
range; it needs a separately verified runner migration rather than an incompatible override.
For dependency maintenance, inspect both full and `--omit=dev` npm audits for the root and Functions installs,
and the separate plugin tool install. Apply compatible updates through normal resolution and verify clean Node 22
`npm ci` installs. Preserve declared peer/engine compatibility instead of using force or legacy-peer-deps to clear
an advisory. Historical benchmark versions below remain measurements of their original toolchains.

Ordinary Functions tests use at most two isolated Vitest fork workers, with a minimum of one. This bounds concurrent
imports and worker reporting on shared CI runners instead of scaling automatically with the runner's CPU count.
The cap addresses runner pressure after a CI run passed every test but failed with an unhandled
`[vitest-worker]: Timeout calling "onTaskUpdate"`. Emulator commands retain their explicit one-worker, serial-file
override. Test isolation and unhandled-error failure behavior remain enabled; there is no retry, ignored error or
extended timeout masking a failure. `test-runner-config.spec.ts` covers these configuration boundaries.

Frontend tests use the same global two-worker bound, with isolated forks across three Vitest projects:
`helpers-node` runs verified pure specs (helpers, help content and pure state services) in Node with no setup file,
`helpers-dom` runs DOM/locale specs in jsdom with no Angular setup, and `angular` retains the Angular compiler
plugin and `src/test-setup.ts` for all remaining ordinary specs. The Angular project is the fallback for new or
unclassified files. The shared
local runner still uses `npm run test -- --run`, covering every project in one invocation. CI divides that same
discovered workload across two runners with `--shard=1/2` and `--shard=2/2` and the shared plan described below.

Allocation counts change as specs are added. With Node 22 selected, inspect the current allocation from the actual
Vitest discovery instead of maintaining counts in this document:

```sh
node --input-type=module <<'NODE'
import { discoverSpecs } from './tools/frontend-test-shards.mjs';
const specs = await discoverSpecs(process.cwd());
for (const project of ['helpers-node', 'helpers-dom', 'angular']) {
  console.log(`${project}: ${specs.filter(spec => spec.project === project).length} specs`);
}
NODE
```

`tools/frontend-test-environments.json` is the explicit Node/DOM opt-in registry. To move another pure application
spec, first verify its tests and transitive imports in the intended environment, then add its exact repository-relative
path to the registry. DOM rendering and browser-locale assumptions require jsdom; component/service/router imports may
require the Angular pipeline. Do not route the whole helper directory to Node or add fake browser/Angular globals
to conceal an unsupported import. Removing a registry entry returns that spec to Angular automatically.
Opt-ins accept exact ordinary repository paths, including hidden specs, shared contracts and scripts; glob patterns,
absolute/parent paths, Functions, Rules and dependency paths are rejected. Discovery still enforces the original boundary.

### Enforced classification for new tests

`npm run test:frontend-policy` checks the actual discovery against the merge base with `origin/develop`.
Every new ordinary spec must explicitly opt into Node/DOM or have an Angular reason in the sorted
`tools/frontend-test-environment-reasons.json` map. Existing Angular specs keep their fallback; moving an existing
Node spec to DOM/Angular, or a DOM spec to Angular, also requires a matching reason. For example:

```json
{
  "src/app/components/example/example.component.spec.ts": {
    "environment": "angular",
    "reason": "Renders input bindings and verifies component teardown."
  }
}
```

Reasons must identify actual browser/framework behavior. The guard validates their structure and environment, not
their truth; reviewers still decide whether the heavier setup is necessary. Keep pure/static assertions in separate
light suites where practical. Remove reason entries when their specs are deleted or moved to Node.
The guard rejects runtime Angular testing/compiler/global-setup imports in Node/DOM suites, including local transitive
imports, aliases and module mocks, while allowing type-only imports and plain Angular core decorators. It inspects
literal module names, including nested testing entry points and indexed mock calls such as `vi['mock'](...)`.
Local imports use Vite's resolver and the selected project's merged root/project resolve options, so inspection
follows runtime file priority, aliases and extensionless modules rather than TypeScript siblings or declarations.
JSON, styles and `?raw`/`?url` imports are data and are not parsed as executable source.
It does not traverse third-party package internals; the selected project's actual tests must
still pass without fabricated globals.
Direct fixture creation/rendering in shared hooks of new/changed Angular specs produces review warnings, including CI
annotations. This is a heuristic: it cannot determine every test's rendering needs or follow every setup helper.

With Node 22 selected, run `npm run test:frontend-policy` locally, or
`npm run test:frontend-policy -- --base <revision>` for another base. Missing refs/history fail with fetch instructions.
CI runs `test:frontend-policy-guards` and the policy in `frontend_plan` before publishing the plan or starting either
shard. PR runs use their base SHA; feature pushes use `origin/develop` so a follow-up push cannot grandfather a spec
introduced earlier on that branch. Develop/main pushes use the previous SHA. Checkout retains the full history.
The policy uses the existing Vitest discovery, including hidden files and Functions/Rules exclusions; it changes no
runner allocation, worker limits, isolation, shard selection or coverage behavior. Product behavior, Training/MCP
contracts, provider actions and help content have no impact.

`npm run test:frontend-config` loads the real configuration and compares project discovery with the original
ordinary-test boundary. It rejects missing files, duplicates and overlapping opt-ins, exercises future-file
fallback (including hidden specs) plus Functions/Rules exclusions, and checks plugin/setup isolation, aliases,
dependency inlining and the global worker bound. CI runs this check before the suites. The root retains the original include/exclude
boundary for coverage, and reporters/coverage remain global across projects. A focused command can use
`npm run test -- --run --project helpers-node <spec>` without initializing the Angular project.
The guard uses Vitest's `tinyglobby` library with matching discovery options, including `dot: true`.
It is an explicit dev dependency reusing the already locked version; no package versions change.

See the [helper test environment benchmark](ci-helper-test-benchmark.md) for the verified allocation and local
performance measurements. This changes the test runner only; application behavior, Training/MCP contracts,
provider actions and production infrastructure have no impact, so product help does not need an update.

### Automatically balanced frontend shards

`tools/frontend-test-shards.mjs` discovers files using the actual Vitest project configuration and matching
`tinyglobby` options. It creates one plan artifact for the tested Git revision, including hidden files and future
ordinary specs. `tools/frontend-test-sequencer.mjs` verifies the plan against Vitest's actual complete discovery
before selecting each shard. Missing, duplicated, misclassified or stale-revision selections fail. Node/DOM/Angular
classification remains the environment registry's responsibility; scheduling does not change it.

The planner assigns expensive modules first to the shard with the lowest estimated work and schedules expensive
modules first within each runner. Cost includes environment initialization, worker preparation, setup, import
collection and test/hook execution, collected through Vitest's module diagnostics. The median of up to three recent
successful samples limits timing noise. New files and cache misses use conservative estimates by environment;
removed files and files moved to another environment lose their stale samples automatically.

Only `frontend_plan` restores timing history. Both runners download its same plan, so cache changes between jobs
cannot produce different assignments. The timing cache is keyed by OS, lockfile, runner/setup and scheduling code
and follows GitHub's branch access rules. A new branch may have no accessible compatible history; complete test
coverage still runs. The history contains only spec paths, project names and numeric costs. Invalid optional history
falls back to estimates; it cannot suppress tests or influence commands, imports or environment classification.

Both matrix runners retain isolated forks, a two-worker limit and the 3 GiB Node heap setting. They upload independent
Vitest JSON and timing reports. The protected gate requires all jobs to succeed, then verifies exact per-shard files,
all assertion/suite counters, non-empty passing assertions and complete timing entries. Skips, TODOs, unhandled
errors, missing reports and inconsistent counters remain failures. The gate alone saves updated timings after
verification succeeds. A measured runtime difference over 20% produces a warning; updated samples rebalance the
next run. A single expensive spec cannot be divided by file sharding and may need focused specs preserving its
assertions. This optimization reduces waiting by adding runners and repeated dependency setup; hosted speedups
must be measured after CI completes.

`npm run test:frontend-shards` covers balancing, changed runtimes, new/hidden specs, environment changes, corrupt
history, stale plans, real sequencer selection and strict report validation. Run it with `test:frontend-config` and
`test:workflows` when changing scheduling. Runner changes require both complete shards, an exact file/assertion
comparison with an unsharded run and a coverage smoke across Node, DOM and Angular. For local reproduction:

```sh
node tools/frontend-test-shard-cli.mjs plan tmp/frontend-timings/history.json tmp/frontend-shards/plan.json
QS_FRONTEND_SHARD_PLAN=tmp/frontend-shards/plan.json npm run test -- --run --shard=1/2
QS_FRONTEND_SHARD_PLAN=tmp/frontend-shards/plan.json npm run test -- --run --shard=2/2
```

Without `QS_FRONTEND_SHARD_PLAN`, focused and unsharded local invocations keep Vitest's ordinary sequencing.

## Trigger policy without duplicate test runs

- Ordinary internal feature-branch pushes run Testing; opening or updating their PR does not repeat the suites.
- When the pushed head differs from a parent only by a matching root package version increase, Testing defers to the
  PR event. That event compares the complete PR diff and merge result against their respective bases. A bump after
  earlier code changes still runs all tests in the PR. This works even when the branch is pushed before its PR opens.
- `develop` pushes run the beta workflow, and `main` pushes run the main workflow, each with the full test gate.
- Fork PRs run Testing on `opened`, `synchronize` and `reopened`. Fork pushes cannot trigger this repository's push
  workflow. First-time contributors may still need GitHub's normal maintainer approval before their tests run.
  PR base edits also re-evaluate the comparison; metadata-only edits do not start another suite.

`testing.yaml` uses `pull_request`, never `pull_request_target`, with read permissions and no inherited secrets,
deployment environment or deploy job. PR test runs use the default PR merge SHA; the MCP comparison uses the PR base SHA.

### Version-only PRs

The shared [version classifier](../tools/version-only-ci.mjs) reads exact Git revisions without installing dependencies.
It accepts only modifications of the two regular root manifest files, with an increasing stable `major.minor.patch`
version in `package.json`, `package-lock.json` and the lockfile's root package entry. It reconstructs the exact expected
JSON edits and compares both files byte-for-byte, rejecting dependency changes, other metadata changes, invalid or
mismatched versions, and formatting changes. The PR must satisfy the comparison against both its merge base and
its actual merge result. Missing or ambiguous history cannot qualify for the fast path.

The full test gate and the separate version validator publish the same required `run-tests / run_tests` context on their
selected routes. Skipped callers have distinct names. The version validator repeats the comparison and retains the
credential scan. The shared full gate and its deployment callers are unchanged. Hosting build checks, Android demo
APK/smoke tests and CodeQL PR scans also skip verified version-only PRs. CodeQL continues protected-branch and scheduled
scans. A feature-branch CodeQL push that defers a potential bump is covered by the PR scan if its complete diff includes
other changes. Hosting, Android and CodeQL re-evaluate the diff when a PR is retargeted to a different base. Metadata-only
edits skip their classifiers and workloads, and do not cancel an active Hosting or Android run. Classification failures fall
back to the full workload.

For PRs to `develop` that touch web build inputs beyond a verified version bump, the separate Hosting build check compiles beta and production
from the PR merge commit. It uses synthetic pricing and release snapshots, the same bundle budgets and output
checks as the deploy workflows, and read-only repository permissions. The deploy entry points generate live
public snapshots using their protected credentials before invoking those same build steps.

`npm run test:workflows` parses the real YAML and tests fork/internal event routing, check names, permissions,
deployment dependencies and the actual gate script's rejection of every job's failed, cancelled, skipped, missing
or unknown result. It also protects job independence and the placement of the existing checks. `js-yaml` is an
explicit dev dependency reusing the already locked parser; it adds no app or Functions runtime dependency.

The shared validation job also runs `npm run test:agent-docs` to check guidance links, documented npm commands and
repository skill adapters. Use the [maintainer workflow cases](agent-workflows.md#evaluate-workflow-changes) for
session-level evaluation when these procedures change. Those replays use synthetic observations.

The MCP pre-push hook builds and checks the contract, then runs both public output-schema and server suites with
one worker and serial files. It uses the JSON reporter to avoid progress-reporting RPC timeouts and writes the
result to the ignored `tmp/mcp-pre-push-results.json`. Test failures and unhandled runner errors still fail the push;
the reporter change does not filter tests or alter their timeouts. `npm run test:workflows` protects these requirements.

## Agent Stop hook

[Codex](../.codex/hooks.json) and [Claude Code](../.claude/settings.json) register the session's
checkout at `SessionStart` and invoke the same [local hook dispatcher](../tools/agent-stop-hook.mjs)
when an agent tries to finish. Use the normal Node 22 setup and installed dependencies. For Codex,
review and trust both project hooks in `/hooks` before their first run. Claude Code uses the project
settings when the checkout is trusted.

Start a chat in its dedicated worktree when possible. The registered checkout includes its Git
worktree identity and branch (or detached starting commit, allowing new descendant commits).
When a task intentionally creates or switches to another checkout, register it before editing. Set
`qs_task_worktree` to the absolute target worktree path and `qs_hook_session` to the ID supplied in
the session-start message. Run this from a QS checkout containing the dispatcher:

```bash
node tools/agent-stop-hook.mjs --bind-worktree "$qs_task_worktree" --session-id "$qs_hook_session"
```

Codex can omit `--session-id` when `CODEX_SESSION_ID` is available. Register only the checkout owned
by the current task. Bindings are local, repository-specific and session-specific in the private system
temporary directory. An existing session without a registration must explicitly register its checkout.
If the registered worktree is missing, replaced, or has changed branch without registration, Stop
reports an unresolved ownership diagnostic once. It does not run another session's checks or claim
verification passed. Worktrees from a different Git repository cannot be registered.

The dispatcher runs the [local verification script](../tools/agent-stop-check.mjs) in the registered
checkout and rechecks ownership on completion. The script compares the worktree and index against
the merge base with `origin/develop` and includes untracked, non-ignored files. This covers work
committed on a feature branch before the agent finishes.
It prefers matching specs, then the closest applicable test directory. Shared source uses Vitest
related-test discovery in both runtimes. Type checks, anti-slop, contract, Rules, emulator and tooling checks
are selected by the affected paths. Runner or dependency changes can require a wider suite. Clean checkouts and changes with no mapped checks return immediately.
An existing unverified diff in the registered checkout can trigger checks even in a read-only turn. Successful results are cached for
identical changed inputs in the same agent session under the worktree's ignored `tmp/` directory. If inputs
change while checks are running, the next pass verifies the updated snapshot. An unavailable cache allows
the checks to run and limits an unresolved failure to a bounded retry.

A failed command returns its error and the path to its full output in the system temporary directory
with exit code 2, allowing up to three correction attempts.
If the checks still fail, the hook reports the unresolved verification failure. The
[verification matrix](../.agent/rules/verify-changes-with-tests.md) and required GitHub CI cover behavior beyond
the automatic path selection. Run `node --test tools/agent-stop-check.test.mjs` to verify the hook itself.

## Deployment triggers

Publishing a GitHub release or prerelease does not run a build or deployment workflow. The former release-triggered
production workflow has been removed. `npm run test:workflows` checks every workflow for release triggers to prevent
accidental reintroduction.

After the shared test gate succeeds, `develop` pushes deploy beta Hosting and `main` pushes deploy production Hosting.
A successful main Hosting deployment creates the package version tag when the version changed or the tag is
missing. This recovers a first deployment that failed before tagging, even when the retry keeps the same package
version. An existing tag for an unchanged version is preserved; tags are never moved. Remote lookup failures block
tagging. This workflow does not publish a GitHub release.
Functions deployment remains available through the separate `Deploy Functions (manual)` workflow,
which tests a commit contained in `main` before deploying Functions. For a selective deployment,
supply the [deployed baseline and reviewed targets](firebase-tooling.md#selective-functions-deployments).
Firestore rules/indexes and Storage rules require
a separately approved manual deployment.

The [developer portal](developer-portal.md#hosting) has its own workflow. Pushing changes to
`developers/**`, `tools/build-developers.mjs` or `firebase.developers.json` to `main` runs the shared
gate again for that workflow. It then builds the static site and can publish the `developers`
Hosting target. The workflow also supports manual runs from `main`. Confirm approval
for both affected Hosting sites before a release that includes portal changes.

### Hosting ticket tracking

For a Hosting-only PR that finishes a ticket, put `Completes #123` and `Release target: hosting` on separate
lines in the PR description. Repeat the completion line for each issue the PR finishes. The issue must already
be on Quantified Self IO before the PR merges. A merge to `develop` closes the issue as completed and adds
`awaiting release`. The board's **Item closed** workflow moves the issue to **Done**.
A successful production Hosting run removes that label once the deployed revision contains every tracked PR's
merge commit. Keep commit ancestry when promoting `develop` to `main`. Track tickets that also require Functions,
rules, data work, or other rollout steps separately.

The tracking workflow runs independently of deployment and tagging. Merge tracking runs after a fast-forward push
to `develop` and checks each merged PR whose merge commit landed in that push. It uses the script from the pushed
revision. Release tracking still uses the script from `main`. GitHub stops loading the old pull-request-close
trigger once this workflow update reaches `main`.

Issue updates use the repository's built-in Actions token. The workflow previews changes until the repository
variable `QS_HOSTING_TICKET_TRACKING_WRITES` is set to `true`. Keep **Item closed → Done** enabled on the board.

Run either phase locally with Node 22 and GitHub CLI authentication. Use the production workflow's run ID for a
release preview. To preview a missed `develop` push, supply the full commit SHAs from before and after the push.

```bash
node tools/hosting-ticket-tracking.mjs merge --pr "$pr_number"
node tools/hosting-ticket-tracking.mjs merge-push --before "$before_sha" --after "$after_sha"
node tools/hosting-ticket-tracking.mjs release --run "$production_run_id"
```

For a read-only pilot on a legacy PR with a `Refs #123` line, add `--pilot-issue 123` and supply its PR number
through `--pr` in both phases. Rerun the tracking workflow if GitHub rejects an update.

## CodeQL routing

CodeQL keeps push scans for `main`, `develop` and `feature/**`, plus its existing weekly scan of the default branch.
Internal PRs sourced from those branches skip the duplicate analysis. The job uses the static name `Analyze`,
because GitHub can display name expressions literally for skipped jobs. Other internal source branches
(including `codex/*`) and all forks still get a PR scan when targeting
`main` or `develop`; a fork's `develop` or `feature/*` name never counts as coverage from this repository's push run.
The lightweight routing job uses no token permissions or checkout. Its shell branch matching is case-sensitive:
`Develop` and `Feature/*` are not treated as the push-scanned `develop` and `feature/**` branches.

Covered internal PRs reuse **branch-head** findings; they do not additionally scan the synthesized merge commit.
GitHub [maps push-scan findings to open PRs](https://docs.github.com/en/code-security/reference/code-scanning/workflow-configuration-options).
PR-only scans retain checkout's default merge ref. No `pull_request_target`, secrets or deployment permissions are added;
CodeQL's existing SARIF upload permissions and analysis configuration remain unchanged. The existing in-flight runs
are unaffected by this routing change. `npm run test:workflows` covers the actual YAML conditions, source branches,
forks, the static scan name, permissions and schedule.
The routing tests pass a separate temporary regular file as `GITHUB_OUTPUT` for each invocation, read the actual
script output, and remove the files after the test. Do not replace that file with `/dev/stdout`: reopening a Node
child-process pipe through that path fails on Linux CI even when it works locally on macOS.

## Functions emulator matrix

All real Functions emulator/integration files are mandatory on every invocation, including 400-workout stress cases.
Five independent Ubuntu runners keep emulator load out of the app/unit test runner: two delivery shards plus
lifecycle, completion and MCP/data. Each uses Node 22 (the Functions
runtime), Java 21, one Vitest worker and serial files within its group. There is no nightly-only or path-filtered hole.

| Group | Coverage | Measured local test runtime |
| --- | --- | --- |
| `delivery` | Common ledger/reconciliation and Garmin, COROS, Wahoo and Suunto delivery adapters | 218 s / 171 tests |
| `lifecycle` | 400-workout shifts/restores/deletion, strength companions and deleted-workout expiry/cleanup | 53 s / 21 tests |
| `completion` | Garmin FIT, Wahoo and COROS completion markers plus admin delivery counts | 10 s / 46 tests |
| `mcp-data` | Training MCP reads/writes, content writes, derived reuse, tag concurrency, marketing durability and interrupted disconnects | 95 s / 101 tests |

The table preserves the original four-group local benchmark, before delivery sharding and later test additions.
That verification ran all 19 files / 339 tests without skips on Node 22 and Java 23. Timings include Vitest startup,
not installs, the Functions build or emulator startup, and are not hosted-runner timing guarantees. The 400-workout
cases took about 24 seconds within `lifecycle`, so they remain in the normal gate rather than a nightly-only workflow.

`tools/functions-emulator-suites.mjs` lists exact files, avoiding redundant execution of provider unit tests.
`npm run test:emulator-coverage` compares the registry with every `*.emulator.spec.ts` and `*.integration.spec.ts` below
`functions/src`, plus any ordinary `*.spec.ts` referencing the Firestore/Auth emulator host variables, and with the
CI matrix. A newly added, removed or duplicated suite fails the gate until the registry
is updated. `queue-integration.spec.ts` is an ordinary mocked unit test, not an emulator file, and remains in the
ordinary Functions test suite.

Ordinary test, watch and coverage commands use `functions/vitest.config.ts`. It excludes only the exact registered
emulator paths before collection, preserving Vitest's default exclusions and all other `src/**/*.spec.ts` files.
The emulator runner and focused `test:disconnect` / `test:training-delivery` commands use
`functions/vitest.emulators.config.ts`, which selects the registered emulator files with the same setup and isolated
forks, one worker and serial files. Selection is explicit and does not depend on inherited emulator host variables.
Provider unit tests remain in the ordinary runner; the focused Training delivery command selects emulator tests only.

The coverage guard loads both real configurations and verifies that their discovered files partition all Functions
specs exactly once. It also checks hidden/future unit discovery and rejects direct Vitest registrations outside an
emulator-gated suite in excluded files. Keep ordinary assertions in separate unit specs rather than adding mixed
unit/emulator files to the registry; unsupported gate shapes require deliberate guard review. This change avoids
redundant emulator imports in ordinary runs without reducing the mandatory emulator workload.

The runner also validates Vitest's JSON report: every selected file must contain passing tests, with no skipped,
pending or TODO assertions. All counters must be non-negative integers, passing counts must match totals, and the
reported assertion count must equal the total test count. Missing or inconsistent report fields fail closed.
Missing emulator environment variables cannot silently turn a mandatory suite green.
Vitest failures, unhandled errors, setup/teardown failures and a missing report remain failures.

Marketing durability tests use a bounded 30-second per-test timeout, matching other transaction-heavy emulator
suites. These tests include real Auth/Firestore calls and concurrent dispatch transactions whose lock contention
and SDK backoff can exceed Vitest's five-second unit-test default. This does not change ordinary unit-test
timeouts, add test retries, or reduce assertions; every marketing test remains mandatory in `mcp-data`.

Manual history's concurrent Suunto, COROS and Wahoo admission cases use the same 30-second contention budget.
They run real simultaneous transactions and verify one committed run, the losing request's `already-exists` error,
and the matching reservation/projection. The budget covers Firestore lock waits and SDK backoff; its rollback and
account-deletion cases retain the ordinary timeout.

Concurrent provider fan-out tests bind recipient-specific mock outcomes to recipient IDs. Canonical queue-ID hashing
can complete out of order, so the Suunto route tests cover either failed recipient and both binding orders while
checking the failed and successful canonical IDs separately.

### Automatically balanced delivery shards

Delivery became the longest job in [run 37891665905](https://github.com/jimmykane/quantified-self/actions/runs/37891665905):
12m06s, versus 6m16s for the slower frontend job. Its seven files passed 425 tests. The full required test gate
took 12m18s from the first test job's start. These are measurements of the previous unsharded CI, not a claimed
speedup for this change.

`tools/delivery-test-shards.mjs` assigns expensive files first to the least-loaded of two shards. It uses the median
of up to three successful per-file JSON report spans (first test start through last test end), including the hooks
within that span. These estimates exclude imports and emulator/build startup; actual shard elapsed time is reported
separately. Cache misses use equal 60-second estimates; new files with existing history use at least one second or
the median known cost. Removed files lose their history. Estimates affect scheduling only; the current `delivery`
registry always defines the complete required workload.

Only `delivery_plan` restores timing history and uploads a single plan with the tested Git revision. Both runners
download that same plan and validate its exact registered paths before starting fresh emulators. They retain the
same runner/configuration, isolated forks, one worker and serial files. The other three groups start independently.
The cache is keyed by OS, root/Functions lockfiles, Functions configuration/setup and scheduling code, and follows
GitHub's branch cache access rules. A new branch may start cold; malformed optional history falls back safely.

Each shard uploads a report envelope containing the revision, shard index, elapsed time and the validated Vitest
JSON report with Functions-relative paths. The protected gate requires all jobs to succeed and both frontend and
delivery report sets to pass before saving either timing cache. Delivery validation rechecks discovery/registry,
commit, shard identity, exact file coverage, passing non-empty assertions and consistent counters. Missing reports,
failures, skips, TODOs or invalid timings remain fatal. A runtime gap over 20% emits a warning and successful samples
rebalance subsequent runs. File sharding cannot divide a single expensive spec.

Run `npm run test:delivery-shards` with `test:emulator-coverage` and `test:workflows` after scheduling changes.
Verify both complete shards against an unsharded passing run's exact file/assertion-name/status set. Local commands:

```sh
npm run test:functions-emulators -- delivery --output tmp/delivery-baseline
node tools/delivery-test-shard-cli.mjs plan tmp/delivery-timings/history.json tmp/delivery-shards/plan.json
npm run test:functions-emulators -- delivery --plan tmp/delivery-shards/plan.json --shard 1 --output tmp/delivery-shards/reports/delivery-report-1
npm run test:functions-emulators -- delivery --plan tmp/delivery-shards/plan.json --shard 2 --output tmp/delivery-shards/reports/delivery-report-2
node tools/delivery-test-shard-cli.mjs merge tmp/delivery-shards/plan.json tmp/delivery-shards/reports tmp/delivery-timings/history.json
```

Run these local emulator commands serially because the local Firebase configuration uses fixed ports. CI shards
run in parallel on separate machines, each with its own emulator process. Recreate the plan after changing commits.
Additional runners repeat installs/build/emulator setup and consume runner capacity; measure hosted gate durations
after CI completes before making speedup claims.

## Local browser smoke

Use Node 22, Java 21 or compatible, and Chrome or Chromium. Install the root and Functions dependencies and the
pinned Firebase CLI, then run:

```sh
npm ci
npm ci --prefix functions
npm run firebase:tools
npm run test:e2e:web
```

Set `CHROME_BIN` if the runner cannot find Chrome. The shared browser runner uses a disposable profile and
mock credential storage so headless Chrome does not need access to the user's macOS Keychain.
Stop any running [Android demo backend](android-development.md#start-the-demo-backend)
first because the browser smoke uses the same `demo-qs-mobile` ports. Each run builds the Angular demo and Functions,
starts fresh Auth, Firestore, Storage, and Functions emulators, and creates synthetic accounts. The baseline journey
checks a rejected login, signs in, uploads a generated GPX, opens the activity, and reads back a saved tag after a full reload.
It also removes the homepage presentation hint in the disposable browser and delays the Auth emulator account
lookup on a direct visit to saved comparisons. Check that the account status stays visible past three seconds
and that both Compare routes restore the signed-in workspace. The production build separately checks the
prerendered HTML for premature sign-in and pricing actions.

Two new accounts exercise the real Analyze assignment, one for each order of provider choice and checkout. The browser
accepts the required policies, selects a plan, and writes the checkout request through the normal Firestore rules.
The provider-first case cancels an annual checkout, retries it, declines Garmin access once, then reconnects.
It checks the guidance for missing activity access and the Reconnect action when a saved account needs authorization.
The plan-first case uses the monthly price and Suunto. Both remove the per-tab setup hint before every full-page return.
They resume from an empty Dashboard before payment, before authorization and while waiting for the first workout.
Both accounts start with unfinished unit preferences. The browser checks that the invitation appears once
on each Dashboard visit and stays off plan selection, Connections, provider returns and the first-workout screen.
After opening the newest activity, the two journeys verify that **Keep defaults** and dismissal each save
completion and remove the Dashboard invitation.
Both check the history default, a single authorization completion, sample and live activities, then reload and open
the newest recording after an older one arrives.
The provider-first and plan-first journeys run at 1440px and 390px respectively. Both check unsupported Garmin
completed-activity delivery before checkout and the training/recovery entry after a recording becomes available.
Two additional synthetic accounts exercise Sync goal selection, account policies, the contextual trial checkout and
return at both widths. The test substitutes provider connection projections and opens the first-transfer link to check
the prefilled source without starting a send. The Analyze journey exercises actual local provider authorization
callbacks. For a local evidence run, set `QS_WEB_E2E_EVIDENCE_DIRECTORY` to an external directory to save synthetic
screenshots.

The demo supplies checkout responses and a Pro claim locally. The temporary Functions entrypoint substitutes customer
linking and Garmin and Suunto authorization. It checks the permission request and writes synthetic connection metadata.
Generated recordings go through the real upload function, Storage and Firestore. This exercises the waiting screen
and activity links without calling Stripe, Garmin or Suunto, testing a provider's import queue, or emitting live analytics.
The runner prints the compilation, emulator startup, and browser times separately.

The full smoke runs on demand. The existing CI workflow checks cover the runner's emulator boundaries and browser
serving in Node. For a persistent manual demo, use the [Android seed and snapshot workflow](android-development.md#start-the-demo-backend).

## Local commands and isolation

Install root and Functions dependencies, Firebase CLI and Java 21, then run:

```sh
npm run test:emulator-coverage
npm run test:functions-emulators -- lifecycle
npm run test:functions-emulators
```

The last command runs all four groups serially. The runner builds Functions before starting emulators; it never
starts the Functions emulator. Existing `test:disconnect` and `test:training-delivery` remain convenient focused
developer commands, but are not run a second time in CI.

`firebase.functions-test.json` starts only Firestore and Auth on loopback (8081 and 9099), with UI disabled and
multi-project mode enabled for the suites' separate `demo-*` namespaces. Firebase CLI receives the explicit
`demo-functions-ci` project. Expiry tests also require the exact `TRAINING_TEST_DEMO_PROJECT_ID=demo-training-657`
guard. The runner excludes inherited provider credentials, ADC override variables, Firebase tokens and emulator
endpoints from its child environment. CI does not authenticate to Google Cloud or receive production secrets.
Provider HTTP and Cloud Tasks are synthetic/mocked in these tests; marketing has no mail Extension running.
These commands do not deploy, send provider workouts or use production account data.

MCP impact: this change executes the existing read/write isolation and lifecycle tests in CI. It changes no tool,
wire schema, permission, consent, projection, provider action, registered contract or bundled plugin/skill; no client
refresh or deployment is required.

Measure group durations from the runner's final summary before adding more concurrency or splitting groups. CI
allows 25 minutes per group to accommodate dependency installs, cold emulator downloads and slower hosted machines;
it does not retry failures or weaken assertions to hide regressions.
