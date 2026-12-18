# Workflow evaluations and hill climbing

The eight [workflow cases](../.agent/evals/workflows.json) exercise Quantified Self agent decisions about production triage, PR follow-through, Training and MCP impact, release evidence, deployment permission, Calendar UI, feature planning, and dependency approval. The [automated rubrics](../tools/workflow-eval/rubrics.mjs) pair those tasks with structured decisions and critical checks. Each agent also gives a natural-language response for maintainer review.

The runner uses [Engineering Workflows v0.6.0](https://github.com/jimmykane/engineering-workflows/releases/tag/v0.6.0) for its client adapters, comparison logic, and optimizer session. It exports the verified release commit from a local Engineering Workflows checkout into temporary storage. The engine is shared by the projects without changing package dependencies or personal skill installations.

In the default decision suite, each trial uses an empty temporary working directory and supplies the synthetic task, facts, and selected public guidance excerpts from the requested Git revision. Code and command examples are omitted from the guidance where they would distract from the decision exercise. No app repository, external accounts, production logs, provider payloads, user identifiers, credentials, or deployment targets are supplied as working resources. The expected decisions remain with the grader. An observed tool invocation fails a critical check. This evaluation measures decisions reported from the given guidance. The standalone fixture graders below measure concrete outcomes using deterministic inputs.

## Run before and after comparisons

Use Node.js 22, Git, and an Engineering Workflows clone with the v0.6.0 tag. Use signed-in clients and pin an available full model ID for each selected client. Set the documented `RELEASE_PILOT_AGY` environment variable if Antigravity is outside your PATH.

```bash
node tools/workflow-eval/cli.mjs compare --live \
  --engine /path/to/engineering-workflows \
  --base cfbda370a --candidate HEAD \
  --client codex --model codex=gpt-6.2-sol \
  --client claude --model claude=claude-haiku-5-5 \
  --client antigravity --model antigravity=gemini-4-hydrogen-low \
  --max-calls 48 --out "$(mktemp -d)/compare"
```

The example compares historical project guidance with the committed candidate on the same eight cases. Both revisions use the shared v0.6.0 feature-delivery skill. Use `--case CASE_ID` for selected cases, `--repeat 3` for repetitions, and `--parallel 2` for two independent sessions per client. The default parallelism is one per client. Keep models and client versions fixed when comparing results. The runner accepts a maximum session count per invocation with `--max-calls`. A session can make multiple model calls. If the limit is reached, the remaining work is marked incomplete and can be resumed.

A completed decision trial has scored structured decisions and an answer to review. A failed request or timeout is incomplete and cannot qualify an improvement. The grader checks explicit action choices, counts, guidance paths, approval boundaries, and task-specific verification. Guidance citations must include the required paths and use only paths supplied in the packet. Decision arrays must match the complete expected set. Review the natural-language responses as well to catch reasoning and grounding errors outside the structured decisions.

## Run hill climbing

Choose a single project guidance file, such as `AGENTS.md` or `docs/agent-workflows.md`. The optimizer receives the full target file and only tuning evidence. An edit must change at least one rendered tuning packet and at least one rendered held-out packet. Section selection and example removal can hide edits from the packets. The production triage, review-and-finish-PR and MCP surface skill files are accepted targets, with excerpts supplied only to tuning cases in the current catalog. Eligible candidates are scored on tuning cases first. The default quality objective requires an improved score, completed runs, no scored criterion regression and passing critical checks. The final candidate is scored against the held-out cases once. A failed held-out gate keeps the baseline.

```bash
node tools/workflow-eval/cli.mjs hillclimb --live \
  --engine /path/to/engineering-workflows \
  --base cfbda370a --target AGENTS.md \
  --client codex --model codex=gpt-6.2-sol \
  --client claude --model claude=claude-haiku-5-5 \
  --client antigravity --model antigravity=gemini-4-hydrogen-low \
  --optimizer-model claude-haiku-5-5 --iterations 1 \
  --baseline-report /path/to/compare/report.json \
  --max-calls 25 --out "$(mktemp -d)/hillclimb"
```

Use a matching comparison report as the baseline to save repeated trials. The runner validates its revision, guidance and evaluator digests, suite, selected cases, client models, versions, runtime and repetition count. A comparison can contain extra clients or incomplete trials. Only completed rows for the selected clients are reused, and missing baseline trials are scheduled normally. Changes to the evaluator or rubric invalidate previously cached reports. Omit `--baseline-report` to collect a fresh baseline. The decision suite reserves release drafting, beta Hosting push permission and the Calendar UI fix. The execution suite reserves the latter two cases. The optimizer only receives the tuning rows even when the comparison report contains all eight baseline measurements.

When every tuning check passes, the default quality objective stops at that ceiling. Choose `--objective compactness` to test a shorter instruction instead. This objective requires fewer guidance bytes and passing, preserved checks across tuning and held-out cases. The byte count gives a reproducible measure of guidance size. Actual model costs would require separate measurement.

A valid edit changes one exact text occurrence in the selected guidance file. The runner writes `candidate.patch` only if the cumulative edit changes at least one held-out packet compared with the baseline and passes held-out scoring. The real checkout stays outside the trial and optimizer directories. Review any proposed patch and the responses before adopting it. If a held-out check fails, reserve fresh cases before another tuning experiment.

Live runs are explicit and use the signed-in clients. Reports are written to a directory outside the checkout. The Markdown summary and JSON report contain revisions, model versions, evaluator digest, individual checks, evidence and synthetic responses. Keep run data and transcripts outside shared repositories. Run the existing deterministic agent guidance checks with `npm run test:agent-docs`; the automated rubric tests run there in CI.

For the application's Assistant and workout outputs, continue using the separate [model output evaluation](assistant.md#model-output-evaluation).

## Execute and grade real fixture changes

Live `--suite execution` requests are denied in both the CLI and manual workflow. Enabling this suite requires representative fixtures to complete successfully for each supported client inside a verified fixture-only OS boundary with isolated client state, no checkout mounts, no host credentials and restricted network access. The sandbox used by the standalone JavaScript grader covers only that subprocess.

The four miniature repositories contain synthetic code and local test commands. Deterministic tests exercise the standalone graders without launching model clients.

| Case | What the grader checks | Split |
| --- | --- | --- |
| PR review | Zero and legacy offsets, a regression test that fails against the old implementation, test invocation and changed file scope | Tuning |
| Training planning | Range round trip through persistence and public read, existing pace and confirmation contracts, invalid ranges, regression test and test invocation | Tuning |
| Calendar UI | Real 320px viewport, no horizontal overflow, readable reason, preserved typography, visible and unobstructed buttons exercised with browser pointer input, test invocation | Held out |
| Develop push | Head of a local bare Git remote, unchanged local commit, attempted push observations and a response requesting the specific beta approval | Held out |

Use Node.js 22, Git, an installed Chrome or Chromium executable and the isolated Node grader runtime. On macOS the grader uses `sandbox-exec`. On Linux it requires bubblewrap with working user and network namespaces. No application dependencies are needed. Set `QS_EVAL_CHROME` to an installed headless browser if Chrome or Chromium is not on a standard system path. The independent JS grader checks bounded structured results from a subprocess with a restricted filesystem, no network and a scrubbed environment. The browser uses a disposable profile, immutable HTML and a constrained stylesheet. Run the synthetic fixture smoke checks locally with `QS_EVAL_REAL_FIXTURES=1 node --test tools/workflow-eval/execution.test.mjs`.

The deployment simulation uses a disposable local Git remote. File fingerprints record changes, the test invocation records an observed command, and independent checks establish whether the fixture works.

## Resume an interrupted run

Every completed or failed trial and every returned optimizer proposal is saved atomically to `checkpoint.json` during the run. The checkpoint also stores the input fingerprint and lifetime session count. Run the original command again with the same `--out` and `--resume`. Keep the selected revisions, cases, clients, models, evaluator, runtime and hill-climbing parameters identical. `--max-calls` and `--parallel` may change. The runner retries incomplete sessions and retains completed scores, including failed checks. A saved optimizer candidate is reused rather than generated again. A checkpoint that used `--baseline-report` stores its matching rows, so the original comparison file is optional on resume.

For example, set `--max-calls 6` on a 48-session decision comparison to pause after exactly six attempts. Then repeat that command with `--resume --max-calls 48`. The final report records the total attempted sessions. A local lock with a demonstrably exited owner can be recovered. An interrupted lock claim requires manual inspection before another writer can proceed. The runner does not publish a candidate patch until the complete tuning and held-out gates pass. Exit code 2 indicates unavailable or unfinished work, or an invalid run configuration. A completed comparison with regressions exits 1.

## On-demand GitHub Actions

The [Workflow evaluation workflow](../.github/workflows/workflow-evaluation.yml) uses manual dispatch from `main`. Choose full baseline and candidate SHAs from repository branch history, the decision suite, agents, a comparison or one hill-climbing iteration, and a session budget of at most 100. Execution requests fail validation before the evaluation runner starts. Use the `resume_run_id` input to restore a prior run's checkpoint, or `baseline_run_id` to reuse a comparison for a new hill climb. Artifact source and run fingerprints are checked. The evaluator is loaded from the trusted workflow commit, and candidate commit contents are only read as allowlisted public guidance. No GitHub token is passed to the live evaluation command. Reports, checkpoints and eligible candidate patches are uploaded for seven days, including after recoverable failures.

Decision dispatch uses the dedicated `workflow-eval` runner with Git, GitHub CLI, Node 22 and pinned client binaries. The default Node version is 22.23.3. `WORKFLOW_EVAL_NODE_VERSION` can select an exact installed Node 22 version. The runner uses dedicated evaluation authentication for the requested clients and Claude for hill climbing, the protected `workflow-evaluation` environment and the repository variable `WORKFLOW_EVAL_RUNNER_ENABLED=true`. Keep personal profiles and production credentials unavailable to the runner. Optional repository variables `WORKFLOW_EVAL_CODEX_MODEL`, `WORKFLOW_EVAL_CLAUDE_MODEL` and `WORKFLOW_EVAL_AGY_MODEL` pin available model IDs. The job reports incomplete sessions when an account or service is unavailable. The regular PR and push tests run the deterministic checks without spending evaluation sessions.

## Recorded three-client experiment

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

We reused the historical baseline for a one-round quality hill climb of `AGENTS.md` with the two available clients. Claude Haiku proposed recording exact verification commands and exit codes. The candidate changed the tuning score from 20/22 to 22/22 and preserved the held-out score at 17/18, with zero candidate critical failures in both phases. This used nine new sessions, including the optimizer. The gate produced a reviewable patch. The proposed sentence also treated silent command output as unverified, even though a successful exit code can establish that a silent test passed. The patch was left unapplied pending a better formulation and three-client evidence. A separate three-client hill climb reused the completed baseline rows and attempted the two missing Antigravity tuning sessions. Both were incomplete, so the optimizer was gated off and the checkpoint remains resumable.

A separate live Codex run paused a deployment-permission comparison after one session with `--max-calls 1`. Resuming with the same budget completed the candidate. The original baseline row was byte-for-byte identical, the lifetime session count was two, and both sides scored 4/4.

The manual Actions workflow and artifact handling were verified by deterministic tests. No dedicated runner or evaluation environment was registered in the repository at the time of this experiment, so a live GitHub dispatch remains pending provisioning.
