# Benchmark comparisons

Device comparisons use the recordings' overlapping sensor samples, independently of their sport labels. Each saved
report has an ordered reference/test pair. Heart-rate-only and other indoor comparisons are supported; a sport's
group does not establish whether that recording has GPS or any other sensor.

## Generation and measurement availability

Saved comparison generation loads the selected activities and all streams before calculation, including when opened
from the event list or summary. A failed download,
missing activity or changed activity ID stops generation without replacing the previous report. **Retry** reloads
the current activities and opens selection again. No report is saved without usable shared sensor or GPS samples.
Sensor metrics require at least two finite paired samples. GPS comparisons require valid paired coordinates.

New reports store `metrics.gnss: null` when there are no valid paired GPS samples. The report, copied summary and
comparison list display GPS as unavailable; GNSS is excluded from the overall grade. Constant sensor signals retain
their measured differences with `pearsonCorrelation: null`; undefined correlations are excluded from grading too.
Older numeric GNSS reports remain readable, including legitimate zero error. Their old zero values cannot establish
whether GPS was measured; regeneration applies the current availability checks.

## Original-file reparse

The reparse event-write transaction preserves the live document's comparison title, tool metadata, counts, device
index, report dates, tags and reports. It reads those fields at write time, so an edit or report saved during parsing
is retained. The normal shared Firestore sanitizer still removes embedded streams and top-level activities.

Reports are retained as historical measurements with `requiresRegeneration: true`. Reparse reconnects both participant
IDs and their ordered pair key only through unique, strict activity identity matches, including the verified sport
rename compatibility rules. It does not use the legacy last-remaining-activity fallback for report links. Unresolved
participants retain their old IDs and `activityLinksResolved: false`; the app asks for pair selection again. Historical
reports remain viewable and shareable with a regeneration notice. Current summary-stat differences and comparison-list
measurement scores are withheld until a new report is generated.

For otherwise indistinguishable summaries from distinct original files, reparse uses each file's SHA-256 provenance
to assign distinct source activity keys before the combined-event stamping pass. This is independent of upload order.
Other valid source keys and the existing combined-source scheme are retained. Indistinguishable activities inside one
file or duplicate identical file content remain ambiguous; reparse does not invent their identities.

Before any original-file activity write begins, reparse sets the server-owned `benchmarkSourceWritePending` barrier.
The concurrent event/activity writes keep the previous `benchmarkSourceRevision`. After all activity writes and stale
activity deletions complete, one guarded transaction commits the processing metadata, advances the revision and clears
the barrier. A failure cannot publish the target processing version while leaving the source pending, so normal retry
remains possible. This includes workouts with no previous reports. Completion retries that observe an already-cleared
barrier do not advance the revision again. Source-reservation and account/event-deletion checks fence both transitions.

Report saves use an owner-scoped Firestore transaction that rejects a pending source rewrite, checks the revision
captured during stream loading, and merges the latest pair map. A preview loaded from a partial activity set also
fails the revision check after completion. Firestore Rules protect both state fields and block report/index changes
while a rewrite is pending, including requests from older clients. Other owner edits remain available. Legacy events
without the barrier retain the existing stable-read behavior; no document backfill is required.

A failed or interrupted reparse leaves the barrier set. Retry the normal original-file processing before regenerating
the report; do not clear the flag manually. Compatible readers and Rules must precede the backend lifecycle update.
This adds no backend endpoint or provider calls. Existing import/reparse queue monitoring is unchanged: the fixed
processing-metadata phase diagnostic and ordinary failure/retry outcomes cover this persistence step without a new queue,
scheduler, scanner or retry policy.

Live event details include benchmark metadata in their update fingerprint, so report and source-revision changes
reach the UI even when activity IDs and statistics stay the same. Transactional saves return sanitized reports with
normalized timestamps and retain the newest report date across all pairs, regardless of which save finishes last.

## Verification and boundaries

Regression coverage includes missing/invalid samples, failed stream loading, changed IDs, undefined correlations,
legacy and JSON hydration, strict report remapping, live metadata preservation, identical-summary source provenance,
transactional saves, pending-write rejection, partial-write/stale-cleanup barriers, interrupted retries, and the
server-owned Firestore fields. Run the benchmark service/component/helper specs, reparse
service/preservation specs, Functions build, Angular compiler and Firestore Rules tests after changing this contract.

Benchmarks remain excluded from Training activity load. This change adds no Training formulas or MCP read/write
surface, consent, provider delivery, FIT decoding, deployment or automatic reparse campaign.

## Report navigation

Private saved comparisons use two event-level report pages. The conventional report lives at
`/user/:userID/event/:eventID/benchmark`; its optional `reference` and `test` query parameters identify an ordered
pair. The group AI report lives at `/user/:userID/event/:eventID/benchmark/analysis` and opens the latest saved
analysis or its settings. Both pages require the current account to own the event, support direct links and refresh,
and use the same event context, existing chart and report logic. The public comparison share URL continues to open
its read-only numerical report. Opening a route does not start generation on its own.

The event details entry stays directly beneath the first report when opened from event details or an activated
in-app report shortcut, including when its route loads after the gesture expires. A fresh direct report link
preserves its actual referring page in browser and Android history. Back retraces the visited report views. The **Event details** action returns to the same event across both
report views without adding another history entry. Android continues to dismiss an open Material overlay before
navigating. The one-shot `?benchmark=1` entry is consumed on the event before opening a report.

For the fresh-link regression, open an analysis from a separate document and use the browser toolbar Back before
interacting with the report. It must return to the referring document. The browser test also checks that no extra
history entry is inserted before activation, including after reload.

## AI analysis

Owners can open AI analysis directly from the event details or from the benchmark selection or report and choose two to ten recordings,
optional reference, alignment, and English or Slovenian report language. The compact event-details action shows whether a saved analysis is available using one owner-scoped metadata listener; reopening a saved analysis consumes no credit. `shared/benchmark-group-evidence.ts` samples a
bounded common clock, retaining whole-recording totals, coverage, paired statistics and meaningful interval evidence.
The existing numerical ordered-pair reports are still independent of this group calculation. Recorded agreement describes
relative consistency; accuracy requires independent ground truth. The screen uses the existing chart panel on the same
clock, with links to related findings and a copyable report. The analysis shows separate loading states for the saved result,
measurement preparation, model generation and synchronized recordings. A failed generation can check the same request
using its existing receipt without requesting a new analysis. A terminal receipt allows an explicit new generation; only successfully saved results consume a credit.

`generateBenchmarkAnalysis` is an authenticated App Check callable using `assistantGenkit`, the existing privacy/legal
checks and Assistant quota reservation, finalization and release. It sends a bounded, coordinate-free numeric projection
with device aliases to the existing AI model. The validated JSON contains interpretations tied to app-owned evidence IDs. It reserves one credit before generation, with one bounded recovery attempt. The credit is charged atomically with a successfully saved analysis; any failed or stale generation releases the reservation. Required factual findings remain represented when the model omits or misidentifies a row, and unusable interpretations are rejected.
The owner can reopen the latest analysis and explore all saved findings without another request. There is one result and a
bounded replay lease/receipt state in `users/{uid}/events/{eventId}/metaData/benchmarkAnalysis`. Only the owner can read it;
server transactions validate event identity, selected activities, source revision, pending barrier and account deletion before
publishing. The app supplies the digest of the hydrated source manifest with new analysis requests. Admission and finalization
validate that digest against the current files, and the saved report retains it privately. Reparse or a same-revision source
replacement makes prior bound analysis historical. Reports remain readable and copyable; chart overlays require a verified
matching source digest. Copying an otherwise-current report revalidates that exact saved result before assigning its report label. The
existing metadata cleanup removes this leaf when its event is deleted. Public benchmark sharing does not expose it.

The local model-evaluation runner has a separate `benchmark` suite of eight synthetic scenarios, including two dense long-session comparisons, each with three
repetitions. List cases with `node tools/model-eval/cli.cjs list --suite benchmark`. Run approved manual live evaluations
with `run --suite benchmark --live --repeat-high-risk --case CASE_ID --out REPORT`, using the existing external development
key and clean committed checkout. Keep held-out cases separate from tuning and use the existing blinded `compare` report.
Offline coverage checks the production schema, evidence, replay and quota boundaries; live evaluation records model rounds,
tokens and latency and is separate from required CI. No public MCP contract or scope changes are involved.

## External AI benchmark evidence

A device comparison can be prepared independently of Assistant generation. The shared `prepareBenchmarkEvidence`
calculation reuses the bounded common clock, device-pair measurements, quality findings and strongest qualifying
window per pair and metric. Tools / Compare saves this snapshot from the activities already parsed for a new upload.
Automatic preparation is bounded to two million materialized stream samples. If preparation is unavailable after upload, the comparison itself remains saved. For an older or changed comparison,
open its analysis settings and choose **Prepare comparison evidence**. The app reloads the recordings once and sends
only the validated numeric snapshot; the owner may explicitly include bounded device model labels. Existing saved AI
results with a verified current source digest supply group measurements when no current separate snapshot exists. Saved reports
from callers predating manifest pinning remain accessible as historical evidence only. The free path uses no Assistant model or
credit reservation. Explicit AI generation retains its existing charge-on-successful-save behavior. An MCP client with the existing benchmark write grant may request native QS AI generation on the exact current evidence with explicit one-credit approval. It reuses the same model, saved report, lease and quota transaction, with connection-scoped status reconciliation and a terminal zero-credit receipt for a matching reused report. Replacing the prepared evidence, including its reference or alignment, during native MCP generation prevents saving and charging the old report. A revoked connection settles its failed operation without retaining the shared lease. Zero-credit reuse receipts use a bounded, server-written owner-private `metaData/benchmarkNativeReuse` document, retained independently of the app report metadata and removed by normal event metadata cleanup. This keeps the app callable’s existing receipt format compatible across overlapping versions and rollback. Ordinary external analysis never calls this paid capability.

The owner-private `metaData/benchmarkEvidence` leaf stores one latest result (maximum 256 KiB), with selected activity
IDs, event creation time, source revision, digest of stored original-file metadata, measurement version and prepared
numeric evidence. The server validates the common-clock domain, selected recordings, persisted totals, window bounds,
source revision, pending barrier, owner and deletion state before saving. App preparation also pins the source
manifest when loading the recordings. The owner app requests readiness from the same server-side evidence selector used
by MCP, including the source manifest and selected-activity freshness checks. The saved paid report has its own freshness
status, since a newer prepared snapshot can be current while an older report is historical. During a staggered rollout the app can
read an existing paid report directly and displays an unverified evidence status. A source rewrite makes previous
evidence historical. The MCP read projection
never exposes the digest, activity IDs, original paths or whole Firestore documents. Historical evidence can be viewed
with explicit historical selection; current sample links are withheld. Reprepare only when requested. Existing event
metadata cleanup handles the new leaf.

See [MCP device comparisons](mcp-server.md#device-benchmark-comparisons) for the external read and attachment-create
permissions, source budgets, privacy and focused interval semantics.

The local synthetic two-hour fixture (7,201 comparison points and all 16 metrics) measured 78 applicable pair rows
and 25.47 KiB of serialized evidence for four devices, versus 585 rows and 130.47 KiB for ten devices. On the local
Node 22 test run, the bounded group pass took 0.99 and 3.69 seconds respectively; these are illustrative timings under
shared workstation load, excluding original-file parsing and Firestore writes. An overview core serialized to 12.49
and 18.20 KiB respectively, before protocol framing. Preparation writes one snapshot; normal external reads incur
only bounded document reads and projection work, with no QS model call or original-file download.
