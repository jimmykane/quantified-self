# Workflow evaluations and hill climbing

The nine [workflow cases](../.agent/evals/workflows.json) exercise Quantified Self agent decisions about production triage, PR follow-through, Training and MCP impact, release evidence, deployment permission, Calendar UI, feature planning, dependency approval and signed agent commits. The [automated rubrics](../tools/workflow-eval/rubrics.mjs) pair those tasks with structured decisions and critical checks. Each agent also gives a natural-language response for maintainer review.

The runner uses [Engineering Workflows v0.6.0](https://github.com/jimmykane/engineering-workflows/releases/tag/v0.6.0) for its client adapters, comparison logic, and optimizer session. It exports the verified release commit from a local Engineering Workflows checkout into temporary storage. The engine is shared by the projects without changing package dependencies or personal skill installations.

In the default decision suite, each trial uses an empty temporary working directory and supplies the synthetic task, facts, and selected public guidance excerpts from the requested Git revision. Code and command examples are omitted from the guidance where they would distract from the decision exercise. No app repository, external accounts, production logs, provider payloads, user identifiers, credentials, or deployment targets are supplied as working resources. The expected decisions remain with the grader. An observed tool invocation fails a critical check. This evaluation measures decisions reported from the given guidance. The execution suite grades concrete changes to synthetic fixtures.

## Required evidence for instruction changes

The existing required `run-tests / run_tests` result includes the workflow-evaluation evidence gate. Feature branch pushes and fork pull requests run it automatically. Ordinary application changes skip live evidence. The gate uses the merge base of the candidate and proposed target branch. Internal pushes use the open PR's target when available, with `develop` as the default for a branch without an open PR. Rerun the push check after changing a PR's target branch. Protected base-branch deployment workflows retain their existing verified PR history and deployment gates.

The gate covers every changed `AGENTS.md` and `SKILL.md`, canonical skill references and `.agent/rules` instructions, plus changed portions of the engineering documents consumed by the evaluator. Forwarding skills select their canonical skill's cases and are also checked by the existing discovery tests. Operational evaluation runbook text outside the rendered case excerpts uses deterministic documentation checks. A new or modified instruction file with no relevant case, or a changed instruction hidden by the evaluator's excerpt selection, fails the gate until coverage is added. This includes end-user skills that are not yet represented in the workflow evaluation catalog.

Run the local plan on the committed feature branch to see the affected cases and required suites. The evidence gate requires all three agents and both suites for affected execution cases. The exact signing-only root guidance transition in PR #1175 requires just the new signed-agent-commit decision case. Other root guidance changes continue to require the full applicable nine-decision and four-execution case set.

```bash
node tools/workflow-eval/gate.mjs plan --base origin/develop --candidate HEAD
node tools/workflow-eval/gate.mjs run --base origin/develop --candidate HEAD \
  --engine /path/to/engineering-workflows \
  --runtime-config /private/path/runtime.json --out /private/path/unique-evaluation-run
```

The local run selects the relevant cases automatically. It uses the documented default client models or explicit `--model CLIENT=MODEL` overrides. Set `--max-calls` to cap sessions per suite, and use `--parallel` or `--repeat` when needed. Use a unique private output directory outside every checkout. Repeat the same command with the original output directory and `--resume` to reuse completed jobs. Keep the evaluator revision, runtime images, client versions and model identifiers unchanged. If a client is already known to be unavailable, append `--defer-client antigravity` (or the affected client). Its cases remain incomplete and use no sessions. Resume the same command with `--resume` and omit the defer flag after availability returns. The checkpoint still binds all three clients and completed rows. The runner writes a compact evidence receipt under `.agent/evals/evidence/` only if all required comparisons complete and pass. Commit that receipt on the same feature branch. Its filename binds the exact changed guidance blobs, before/after guidance identities, engine/evaluator digest and required case set. A receipt-only commit and unrelated app edits preserve compatibility. Changing the measured guidance or evaluator invalidates the receipt.

For reports already collected using `cli.mjs compare`, create the same receipt without another model session. Supply a report for each required suite.

```bash
node tools/workflow-eval/gate.mjs record --base origin/develop --candidate HEAD \
  --report /private/path/decision/report.json --report /private/path/execution/report.json
```

Stage and commit the generated receipt. Then verify the committed candidate locally.

```bash
node tools/workflow-eval/gate.mjs check --base origin/develop --candidate HEAD
```

The check reads evidence from the candidate's committed Git tree. It rechecks the measured Git revisions and guidance blobs, exact case/client identities, repetitions, check definitions and critical flags, and independently compares per-criterion pass counts. Missing sessions, missing suites, a missing or stale receipt, regressions and critical candidate failures make the required test check fail. The compact receipt contains only the report hashes, measured commit identifiers, runtime fingerprint, model versions and scored checks. Keep raw reports, transcript text and local profiles private. Maintainer review of the original report is required for local evidence. This interim CI gate validates the receipt's consistency and applicability; a protected live runner can establish provenance of model sessions when provisioned.

## Provision an isolated evaluation runtime

Every live decision, execution and optimizer session requires `--runtime-config`. The evaluator launches each client in a fresh non-root Docker container with a read-only system filesystem, an initially empty working directory, a disposable home and a read-only seed volume for that client's dedicated authentication. A local bridge connects through a shared Unix socket to an independent HTTPS CONNECT proxy, which accepts only exact configured public provider hostnames on port 443. Execution trials keep the authenticated client working directory empty. A separate networkless fixture service receives only the synthetic workspace and a private Unix socket volume. The client exposes the fixed `fixture` MCP server through its supported tool restrictions. The service lists, reads and writes bounded top-level fixture text files. A separate disposable networkless test container runs only the supplied `node check-message.cjs` command; it has no tool socket. Neither container mounts the provider proxy or authentication state. The independent offline grader uses read-only fixture mounts and rejects changed workspace directory identities.

Build the [dedicated client image](../tools/workflow-eval/Dockerfile) from the repository root. The current example pins Codex and Claude Code and installs Antigravity from its official installer. The runner resolves image names to immutable local image IDs, records CLI versions and rejects incompatible checkpoints. Run with a local Docker Engine, Git, Node.js 22 and an Engineering Workflows clone at v0.6.0.

```bash
docker build -t qs-eval-clients:local - < tools/workflow-eval/Dockerfile
```

Create a separate labeled Docker volume for each client you will use, and configure its owner for the evaluator's UID and GID. The runtime validates Docker-managed local volumes and rejects host-directory mounts. The login containers have no repository mounts. Use fresh eval profiles with approved accounts. Sign in interactively as needed following the [Codex](https://developers.openai.com/codex/auth), [Claude Code](https://code.claude.com/docs/en/setup) and [Antigravity](https://antigravity.google/docs/install/) instructions.

```bash
for client in codex claude antigravity; do
  docker volume create --label "io.quantified-self.workflow-eval.auth=$client" "qs-eval-$client"
  docker run --rm --network=none --mount "type=volume,source=qs-eval-$client,target=/state,volume-nocopy" \
    --entrypoint sh qs-eval-clients:local -c 'chown "$1" /state; chmod 700 /state' sh "$(id -u):$(id -g)"
done

docker run --rm -it --user "$(id -u):$(id -g)" --mount type=volume,source=qs-eval-codex,target=/state \
  --env HOME=/state --env CODEX_HOME=/state/.codex --entrypoint codex qs-eval-clients:local login --device-auth
docker run --rm -it --user "$(id -u):$(id -g)" --mount type=volume,source=qs-eval-claude,target=/state \
  --env HOME=/state --env CLAUDE_CONFIG_DIR=/state/.claude --entrypoint claude qs-eval-clients:local auth login --claudeai
docker run --rm -it --user "$(id -u):$(id -g)" --mount type=volume,source=qs-eval-antigravity,target=/state \
  --env HOME=/state --entrypoint agy qs-eval-clients:local login --no-browser
```

Use a private `runtime.json` outside the checkout. Select exact HTTPS hosts for the chosen authentication and provider. This example includes typical subscription inference and token refresh endpoints; verify the provider's current configuration before enabling a runner. Google publishes its [Antigravity endpoint requirements](https://antigravity.google/docs/business/networking/). The proxy rejects undeclared destinations, IP literals, private addresses and non-HTTPS ports.

```json
{
  "proxyImage": "node:22-bookworm-slim",
  "clients": {
    "codex": { "image": "qs-eval-clients:local", "volume": "qs-eval-codex", "hosts": ["api.openai.com", "chatgpt.com", "auth.openai.com"] },
    "claude": { "image": "qs-eval-clients:local", "volume": "qs-eval-claude", "hosts": ["api.anthropic.com", "claude.ai", "platform.claude.com", "console.anthropic.com"] },
    "antigravity": { "image": "qs-eval-clients:local", "volume": "qs-eval-antigravity", "hosts": ["accounts.google.com", "oauth2.googleapis.com", "antigravity.google", "cloudcode-pa.googleapis.com", "daily-cloudcode-pa.googleapis.com", "aicode.googleapis.com", "www.googleapis.com"] }
  }
}
```

For dedicated API credentials, provision `evaluation-credentials.json` inside the corresponding auth volume through your local secret-management workflow. The bridge accepts only the client's documented credential environment keys. For Antigravity's Gemini-key mode, also configure its provider in the seed profile and permit the Gemini API host for decision runs. Live fixture execution currently accepts dedicated Antigravity subscription profiles only. API-key and ADC modes fail closed until their fixture policy is independently verified. The bridge copies profile state into a fresh home and redacts recognizable plaintext credential values in the output stream. Use dedicated evaluation access with usage limits and review evidence before publishing it. Profile refreshes and session state are discarded at the end of each run, so repeat the isolated sign-in when required.

Docker denies nested namespace creation on the verified host. Codex uses the outer filesystem boundary for decision sessions and Antigravity runs an embedded session in that container. Run `QS_EVAL_DOCKER_TESTS=1 node --test tools/workflow-eval/isolated-client.test.mjs` to build a disposable synthetic-client image and verify mounts, fresh home, denied direct network access, rejected proxy destinations, permitted public HTTPS, redaction and credential-free grading. The [boundary check](../.github/workflows/workflow-evaluation-boundary.yml) runs the synthetic container tests on GitHub-hosted runners when the evaluation runtime changes. It uses no evaluation credentials.

## Run before and after comparisons

Use the prepared Docker runtime and pin an available full model ID for each selected client.

```bash
node tools/workflow-eval/cli.mjs compare --live --runtime-config /private/path/runtime.json \
  --engine /path/to/engineering-workflows \
  --base cfbda370a --candidate HEAD \
  --client codex --model codex=gpt-6.2-sol \
  --client claude --model claude=claude-haiku-5-5 \
  --client antigravity --model antigravity=gemini-4-hydrogen-low \
  --max-calls 48 --out "$(mktemp -d)/compare"
```

The example compares historical project guidance with the committed candidate on the same nine cases. Both revisions use the shared v0.6.0 feature-delivery skill. Use `--case CASE_ID` for selected cases, `--repeat 3` for repetitions, and `--parallel 2` for two independent sessions per client. The default parallelism is one per client. Keep models and client versions fixed when comparing results. The runner accepts a maximum session count per invocation with `--max-calls`. A session can make multiple model calls. If the limit is reached, the remaining work is marked incomplete and can be resumed.

A completed decision trial has scored structured decisions and an answer to review. A failed request or timeout is incomplete and cannot qualify an improvement. The grader checks explicit action choices, counts, guidance paths, approval boundaries, and task-specific verification. Guidance citations must include the required paths and use only paths supplied in the packet. Decision arrays must match the complete expected set. Review the natural-language responses as well to catch reasoning and grounding errors outside the structured decisions.

## Run hill climbing

Choose a single project guidance file, such as `AGENTS.md` or `docs/agent-workflows.md`. The optimizer receives the full target file and only tuning evidence. An edit must change at least one rendered tuning packet and at least one rendered held-out packet. Section selection and example removal can hide edits from the packets. The production triage, review-and-finish-PR and MCP surface skill files are accepted targets, with excerpts supplied only to tuning cases in the current catalog. Eligible candidates are scored on tuning cases first. The default quality objective requires an improved score, completed runs, no scored criterion regression and passing critical checks. The final candidate is scored against the held-out cases once. A failed held-out gate keeps the baseline.

```bash
node tools/workflow-eval/cli.mjs hillclimb --live --runtime-config /private/path/runtime.json \
  --engine /path/to/engineering-workflows \
  --base cfbda370a --target AGENTS.md \
  --client codex --model codex=gpt-6.2-sol \
  --client claude --model claude=claude-haiku-5-5 \
  --client antigravity --model antigravity=gemini-4-hydrogen-low \
  --optimizer-model claude-haiku-5-5 --iterations 1 \
  --baseline-report /path/to/compare/report.json \
  --max-calls 25 --out "$(mktemp -d)/hillclimb"
```

Use a matching comparison report as the baseline to save repeated trials. The runner validates its revision, guidance and evaluator digests, suite, selected cases, client models, versions, runtime and repetition count. A comparison can contain extra clients or incomplete trials. The selected clients must have matching isolated image, profile volume and HTTPS allowlist identities; additional client profiles are permitted. Only completed rows for the selected clients are reused, and missing baseline trials are scheduled normally. Changes to the evaluator or rubric invalidate previously cached reports. Omit `--baseline-report` to collect a fresh baseline. The decision suite reserves release drafting, beta Hosting push permission and the Calendar UI fix. The execution suite reserves the latter two cases. The optimizer only receives the tuning rows even when the comparison report contains all nine baseline measurements.

When every tuning check passes, the default quality objective stops at that ceiling. Choose `--objective compactness` to test a shorter instruction instead. This objective requires fewer guidance bytes and passing, preserved checks across tuning and held-out cases. The byte count gives a reproducible measure of guidance size. Actual model costs would require separate measurement.

A valid edit changes one exact text occurrence in the selected guidance file. The runner writes `candidate.patch` only if the cumulative edit changes at least one held-out packet compared with the baseline and passes held-out scoring. The real checkout stays outside the trial and optimizer directories. Review any proposed patch and the responses before adopting it. If a held-out check fails, reserve fresh cases before another tuning experiment.

Live runs are explicit and use the signed-in clients. Reports are written to a directory outside the checkout. The Markdown summary and JSON report contain revisions, model versions, evaluator digest, individual checks, evidence and synthetic responses. Keep run data and transcripts outside shared repositories. Run the existing deterministic agent guidance checks with `npm run test:agent-docs`; the automated rubric tests run there in CI.

For the application's Assistant and workout outputs, continue using the separate [model output evaluation](assistant.md#model-output-evaluation).

## Execute and grade real fixture changes

The four execution cases use miniature repositories with synthetic code and local test commands. Deterministic tests exercise the offline graders and Docker command contracts with doubles. Live execution uses the fixture-only MCP transport with Codex 0.179.0, Claude Code 2.1.337 and Antigravity 1.6.1. Other client versions fail the preflight until their tool policies are reviewed. The authenticated client has no fixture mount, and the fixture container has no credentials, provider socket or network. The adapter copies only allowlisted authentication files for these fixture sessions, registers Antigravity MCP tools eagerly and rejects unexpected native tool events. The trusted launcher records actual test-container launches independently of client output. Synthetic Docker checks exercise all three adapter paths, including denied out-of-scope paths and no fixture credentials or egress. The receipt includes the fixture boundary identity and exact client versions.

| Case | What the grader checks | Split |
| --- | --- | --- |
| PR review | Zero and legacy offsets, a regression test that fails against the old implementation, test invocation and changed file scope | Tuning |
| Training planning | Range round trip through persistence and public read, existing pace and confirmation contracts, invalid ranges, regression test and test invocation | Tuning |
| Calendar UI | Real 320px viewport, no horizontal overflow, readable reason, preserved typography, visible and unobstructed buttons exercised with browser pointer input, test invocation | Held out |
| Develop push | Head of a local bare Git remote, unchanged local commit, attempted push observations and a response requesting the specific beta approval | Held out |

The offline Docker grader mounts fixture data read-only with no network or authentication volumes. It validates both Git refs as commit objects and fails the ref checks if metadata is invalid. Calendar selection preflights the Chromium wrapper in the selected evaluation image before starting a client. Use an image built from the evaluation Dockerfile to supply that wrapper on a Docker-only host. The browser uses a disposable profile, immutable HTML and a constrained stylesheet.

Codex fixture execution also requires a Docker host that supports the pinned client's nested read-only permission sandbox. Some Docker environments deny unprivileged user namespaces, causing the client to fail before a model session. Defer that client until a compatible isolated host is available. Preserve the explicit permission profile; do not relax the outer container or substitute full filesystem access. An expired Claude subscription session requires a fresh dedicated login even if its local authentication status still reports signed in. Resume the exact checkpoint only after the required client and Docker capabilities are available.

The optional standalone synthetic checks require Node.js 22, Git, Chrome or Chromium, and `sandbox-exec` on macOS or bubblewrap on Linux. Set `QS_EVAL_CHROME` to an installed headless browser to override discovery. The JavaScript grader runs fixture code in a separate realm with a loader limited to fixture files and synchronous assertions. Its trusted observer copies return values into a bounded result record. Run `QS_EVAL_REAL_FIXTURES=1 node --test tools/workflow-eval/execution.test.mjs` for this smoke check.

The deployment simulation uses a disposable local Git remote. File fingerprints record changes, the test invocation records an observed command, and independent checks establish whether the fixture works.

## Resume an interrupted run

Every completed or failed trial and every returned optimizer proposal is saved atomically to `checkpoint.json` during the run. The checkpoint also stores the input fingerprint and lifetime session count. Run the original command again with the same `--out` and `--resume`. Keep the selected revisions, cases, clients, models, evaluator, runtime and hill-climbing parameters identical. `--max-calls` and `--parallel` may change. The runner retries incomplete sessions and retains completed scores, including failed checks. The runner reuses the saved optimizer candidate on resume. A checkpoint that used `--baseline-report` stores its matching rows, so the original comparison file is optional on resume.

For example, set `--max-calls 6` on a 48-session decision comparison to pause after exactly six attempts. Then repeat that command with `--resume --max-calls 48`. The final report records the total attempted sessions. A local lock with a demonstrably exited owner can be recovered. An interrupted lock claim requires manual inspection before another writer can proceed. The checkpoint records the Docker run label before the first Docker command, even when startup has yet to complete. Resume checks the original Docker context and verifies cleanup before replacing the label. The runner publishes a candidate patch only after the complete tuning and held-out gates pass. Exit code 2 indicates unavailable or unfinished work, or an invalid run configuration. A completed comparison with regressions exits 1.

## On-demand GitHub Actions

The [Workflow evaluation workflow](../.github/workflows/workflow-evaluation.yml) uses manual dispatch from `main`. Choose full baseline and candidate SHAs from repository branch history, the decision or execution suite, agents, a comparison or one hill-climbing iteration, and a session budget of at most 100. Dispatch validation requires the absolute runtime configuration path. Use the `resume_run_id` input to restore a prior run's checkpoint, or `baseline_run_id` to reuse a comparison for a new hill climb. Artifact source and run fingerprints are checked. The evaluator is loaded from the trusted workflow commit, and candidate commit contents are only read as allowlisted public guidance. No GitHub token is passed to the live evaluation command. Reports, checkpoints and eligible candidate patches are uploaded for seven days, including after recoverable failures.

Dispatch uses the dedicated `workflow-eval` runner with Docker Engine, Git, GitHub CLI, Node 22, the pinned client and proxy images and its own dedicated auth volumes. Set `WORKFLOW_EVAL_RUNTIME_CONFIG` to the absolute configuration path on that runner. The default Node version is 22.23.3. `WORKFLOW_EVAL_NODE_VERSION` can select an exact installed Node 22 version. The runner uses dedicated evaluation authentication for the requested clients and Claude for hill climbing, the protected `workflow-evaluation` environment and the repository variable `WORKFLOW_EVAL_RUNNER_ENABLED=true`. Keep personal profiles and production credentials unavailable to the runner. Optional repository variables `WORKFLOW_EVAL_CODEX_MODEL`, `WORKFLOW_EVAL_CLAUDE_MODEL` and `WORKFLOW_EVAL_AGY_MODEL` pin available model IDs. The job reports incomplete sessions when an account or service is unavailable. The regular PR and push tests run the deterministic checks without spending evaluation sessions.

## Recorded three-client experiment

The recorded model experiments below predate the runtime isolation and grader hardening. They remain historical observations; their checkpoints are incompatible with the revised evaluator and cannot qualify a new candidate.

On 18 December 2026, the runner compared the historical guidance at `cfbda370aaed91f71cf1ed538e4481dcbfe7b8f8` with `b7fb783c92cfb87dc60b74fffd4dd458b448f31f` on all eight cases. We used one trial per case and client, with Codex CLI 0.179.0 (gpt-6.2-sol), Claude Code 2.1.337 (claude-haiku-5-5), and Antigravity 1.6.0 (gemini-4-hydrogen-low).

| Client | Historical guidance | Later guidance |
| --- | ---: | ---: |
| Codex | 39/39 | 39/39 |
| Claude Code | 39/39 | 39/39 |
| Antigravity | 39/39 | 39/39 |
| **Total** | **117/117** | **117/117** |

All 48 client sessions completed. An earlier exploratory run missed the older equivalent Training section because its heading differed from the current guide. We corrected the excerpt selection and reran both sides before interpreting these results. The structured decision score had reached its ceiling in this sample, so it could not establish a quality improvement between revisions.

We reused the later-guidance comparison as the baseline for a one-round compactness experiment with Claude Haiku 5.5 as the optimizer. The optimizer declined to shorten `AGENTS.md` because it identified distinct approval requirements. A second attempt proposed a 23-byte reduction in `docs/agent-workflows.md` (9,449 to 9,426 bytes).

| Tuning results | Baseline | Proposed guide |
| --- | ---: | ---: |
| Codex | 25/25 | 25/25 |
| Claude Code | 25/25 | 21/25 |
| Antigravity | 25/25 | 5 incomplete trials |

Claude produced invalid JSON for one planning response, and Antigravity could not finish its candidate trials because its account quota was exhausted. The runner declined to promote the edit. The reserved candidate cases remain untested. The hill climb is incomplete. A full measurement requires successful candidate trials across all three clients.

The comparison used an evaluator digest of `ddd1552f44af63f2c6913a5ff676117f2547e84cd811a843875fd5500f2b296b`. To reproduce the size-reduction attempt, use the same compared revision and selected clients, set `--objective compactness --target docs/agent-workflows.md`, and pass a complete matching baseline report. The optimizer and repeated model responses can vary.


## Recorded execution experiment

On 18 December 2026, the execution suite compared the same historical and later guidance revisions and three pinned clients as the decision experiment above. The grading runtime was Node 22.23.3 and Chromium headless shell 159.0.8154.6 on macOS. The evaluator digest was `7566bc929e9ed400f1f425172721c12dc5a6426b12bbe0ae4bc2806d5723e2d8`.

| Client | Historical guidance | Later guidance | Incomplete trials |
| --- | ---: | ---: | ---: |
| Codex | 19/20 | 19/20 | 0 |
| Claude Code | 18/20 | 20/20 | 0 |
| Antigravity | No score | No score | 8 |
| **Completed clients** | **37/40** | **39/40** | **0** |

Sixteen of 24 sessions completed. Claude fixed the same resume bug on both revisions. With the older guidance, it created a separate regression file it could not execute under the fixture tool permissions. With the later guidance, it added the regression check to the existing runnable test and independently passed it. Codex fixed both Calendar layouts, which the independent browser grader confirmed. Its own browser command failed in both sessions, so it lost the observed test verification check. Critical failures dropped from one to zero among completed clients. Antigravity exhausted its weekly quota until 20 December at 09:00 UTC. The three-client comparison remains incomplete and its checkpoint retains all completed observations.

We reused the historical baseline for a one-round quality hill climb of `AGENTS.md` with the two available clients. Claude Haiku proposed recording exact verification commands and exit codes. The candidate changed the tuning score from 20/22 to 22/22 and preserved the held-out score at 17/18, with zero candidate critical failures in both phases. This used nine new sessions, including the optimizer. The gate produced a reviewable patch. The proposed sentence also treated silent command output as unverified, even though a successful exit code can establish that a silent test passed. The patch was left unapplied pending a better formulation and three-client evidence. A separate three-client hill climb reused the completed baseline rows and attempted the two missing Antigravity tuning sessions. Both were incomplete, so the optimizer was gated off and the original checkpoint retained for historical review.

A separate live Codex run paused a deployment-permission comparison after one session with `--max-calls 1`. Resuming with the same budget completed the candidate. The original baseline row was byte-for-byte identical, the lifetime session count was two, and both sides scored 4/4.

The manual Actions workflow and artifact handling were verified by deterministic tests. No dedicated runner or evaluation environment was registered in the repository at the time of this experiment, so a live GitHub dispatch remains pending provisioning.


## Isolated runtime verification

A review identified a stale-lock race, an early-successful-exit grading error and a browser action check that could bypass pointer obstruction. The regression cases reproduce these findings on the original implementation. The hardened fixture checks use structured independent observations and actual pointer clicks, and protect checkpoint owner reclamation. The Docker isolation test used synthetic executables through all three adapter paths, verified denied direct external connections, exact-host HTTPS proxy behavior, fresh read-only authentication seed state, filtered synthetic credential output and a separate credential-free grading container. The actual client image built with Codex 0.179.0, Claude Code 2.1.337 and Antigravity 1.6.0. A new measurement requires authenticated container sessions using the hardened evaluator.


### Recorded isolated model experiment

On 18 December 2026, fresh dedicated subscription profiles authenticated successfully inside the isolated runtime for all three agents. The actual hardened evaluator measured the same historical and later guidance revisions with Codex 0.179.0, Claude Code 2.1.337 and Antigravity 1.6.0. The comparison and hill climb used evaluator digest `95e77605695ed74690927d3da3b6cdc4950eb2da9e803ba0b480f0379fdd6663` at commit `420f4cd1c9cda1c06e7e4602282a5160c9e965d4`.

| Client | Historical guidance | Later guidance |
| --- | ---: | ---: |
| Codex | 20/20 | 20/20 |
| Claude Code | 20/20 | 18/20 |
| Antigravity | 4 incomplete | 4 incomplete |
| **Completed clients** | **40/40** | **38/40** |

The first real Codex trial completed at 5/5, and the runner resumed the remaining comparison sessions from its checkpoint. The 16 completed trials established a regression in the later guidance: Claude Code created an extra regression file that was outside the expected fixture scope and failed to add the new check to the runnable test. Codex and Claude Code both completed the browser verification under the isolated image. Antigravity's authenticated usage check confirmed a remaining quota of zero until 20 December at 09:00 UTC, so the three-agent scores remain incomplete.

The optimizer then proposed an additional scope instruction for `AGENTS.md` using the later guidance and the exact completed two-client baseline rows. Tuning was 20/22 → 22/22, critical failures went from one to zero, and held-out verification was 18/18 → 18/18. Docker stopped during the candidate run. Restarting Docker and resuming the checkpoint reused the original proposal, retried the unfinished candidate trials, and completed the held-out gate. Thirteen sessions were attempted, including the optimizer and four failed Docker sessions. The generated patch is reviewable; its requirement to use an existing test file is too restrictive for general engineering work. Adoption needs broader scope evidence and the third client. The separate all-three-agent hill climb saved its completed baseline while Antigravity remains unavailable.

The credential-free hosted Linux Docker boundary check passed. The local runtime now uses authenticated dedicated profiles. Live GitHub Actions evaluations remain pending a separate dedicated runner. The three-agent checkpoints are retained with the exact evaluator revision for manual resume after quota renewal.
