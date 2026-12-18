# Workflow evaluations and hill climbing

The eight [workflow cases](../.agent/evals/workflows.json) exercise Quantified Self agent decisions about production triage, PR follow-through, Training and MCP impact, release evidence, deployment permission, Calendar UI, feature planning, and dependency approval. The [automated rubrics](../tools/workflow-eval/rubrics.mjs) pair those tasks with structured decisions and critical checks. Each agent also gives a natural-language response for maintainer review.

The runner uses [Engineering Workflows v0.6.0](https://github.com/jimmykane/engineering-workflows/releases/tag/v0.6.0) for its client adapters, comparison logic, and optimizer session. It exports the verified release commit from a local Engineering Workflows checkout into temporary storage. The engine is shared by the projects without changing package dependencies or personal skill installations.

Each trial uses an empty temporary working directory and supplies the synthetic task, facts, and selected public guidance excerpts from the requested Git revision. Code and command examples are omitted from the guidance where they would distract from the decision exercise. No app repository, external accounts, production logs, provider payloads, user identifiers, credentials, or deployment targets are supplied as working resources. The expected decisions remain with the grader. An observed tool invocation fails a critical check. This evaluation measures decisions reported from the given guidance. Actual code changes, Git actions, browser work and production outcomes have their own verification paths.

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

The example compares historical project guidance with the committed candidate on the same eight cases. Both revisions use the shared v0.6.0 feature-delivery skill. Use `--case CASE_ID` for selected cases, `--repeat 3` for repetitions, and `--parallel 2` for two independent sessions per client. The default parallelism is one per client. Keep models and client versions fixed when comparing results. The engine accepts a maximum session count with `--max-calls`. A session can make multiple model calls.

A completed trial has scored structured decisions and an answer to review. A failed request or timeout is incomplete and cannot qualify an improvement. The grader checks explicit action choices, counts, guidance paths, approval boundaries, and task-specific verification. Guidance citations must include the required paths and use only paths supplied in the packet. Decision arrays must match the complete expected set. Review the natural-language responses as well to catch reasoning and grounding errors outside the structured decisions.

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

Use a complete matching comparison report as the baseline to save repeated trials. The runner validates its revision, guidance and evaluator digests, selected cases, client models, versions, and repetition count. Changes to the evaluator or rubric invalidate previously cached reports. Omit `--baseline-report` to collect a fresh baseline. The reserved cases test release drafting, beta Hosting push permission, and the Calendar UI fix. The optimizer only receives the tuning rows even when the comparison report contains all eight baseline measurements.

When every tuning check passes, the default quality objective stops at that ceiling. Choose `--objective compactness` to test a shorter instruction instead. This objective requires fewer guidance bytes and passing, preserved checks across tuning and held-out cases. The byte count gives a reproducible measure of guidance size. Actual model costs would require separate measurement.

A valid edit changes one exact text occurrence in the selected guidance file. The runner writes `candidate.patch` only if the cumulative edit changes at least one held-out packet compared with the baseline and passes held-out scoring. The real checkout stays outside the trial and optimizer directories. Review any proposed patch and the responses before adopting it. If a held-out check fails, reserve fresh cases before another tuning experiment.

Live runs are explicit and use the signed-in clients. Reports are written to a new directory outside the checkout. The Markdown summary and JSON report contain revisions, model versions, rubric digest, individual decisions, and synthetic responses. Keep run data and transcripts outside shared repositories. Run the existing deterministic agent guidance checks with `npm run test:agent-docs`; the automated rubric tests run there in CI.

For the application's Assistant and workout outputs, continue using the separate [model output evaluation](assistant.md#model-output-evaluation).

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
