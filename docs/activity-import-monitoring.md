# Recorded activity import monitoring (#829)

This is inbound **completed-activity ingestion**, not Training planned-workout delivery,
outbound activity/route delivery, Health/Sleep ingestion or Sports Lib reprocessing.
It covers Garmin, Suunto, COROS and Wahoo source queues sharing `processWorkoutTask`. The offline definitions also include the gated Google Health history and live workout queue under `google_health`. Apply its alert changes only after the new dispatcher and coordinator emit heartbeats.
COROS's Training delivery availability is unrelated to its existing activity import.

## Manual activity-upload deadline

Manual QS archive uploads use the separate `uploadActivity` HTTP endpoint rather than these provider queues.
The browser limits each attempt to five minutes, including authentication, App Check, transfer and response reads.
It aborts the request when supported and continues with later files; late authentication/verification replies cannot
start an expired upload. Successful/failed requests clear their deadline. Firebase handles normal ID-token caching
and refresh rather than forcing a refresh for every file. No automatic retry is added: a timeout cannot establish
whether the server committed the activity, so users must check their activities before resending that file.

Identical files share an event ID. The browser sends a fresh UUID in `X-Upload-Attempt-Id` for each POST.
After saving the event and processing metadata, `uploadActivity` records the UUID as `attemptId` on the existing
version 1 `metaData/manualUploadOrigin` receipt. A missing or invalid UUID clears that field on the next save.
The receipt holds only the latest attempt. A concurrent upload can replace it before the first browser sees it.

If the browser loses the response or receives a successful response without a usable event ID, it waits up to
ten seconds for server confirmation of both the owner's content-derived event and a receipt matching this POST.
Older receipts cannot confirm a repeat upload. Without a UUID or a match, the original failure stands. Recovery
hashing is bounded to 30 MiB after decompression. Ordinary success and HTTP rejection need no confirmation reads.
An allowance refresh runs independently and cannot reverse a confirmed save.

Deploy the updated `uploadActivity` Function before releasing the frontend. Older clients can still upload.
Monitoring coverage is **unchanged**. The #829 signals cover provider ingestion and the `processWorkoutTask`
queue. Manual uploads use a separate HTTP endpoint and add no retries, telemetry labels or alert changes.
The client retains the fixed `upload_timeout` code. MCP, Training and outbound activity sending are unaffected.

## Implementation and activation boundary

`QS Activity Imports`, eleven versioned log metrics and six alert policies were activated
on 7 October 2026 after the separately approved deployment of the five compatible
Functions. The existing enabled **Alerts** email channel is reused. Dated configuration,
query and natural-traffic evidence is recorded in [#829](https://github.com/jimmykane/quantified-self/issues/829).
The local implementation and offline preview never deploy Functions, apply policies,
send email, call providers, change queue retry/lease/TTL behavior or delete data/resources;
future production configuration changes still require separate approval.

Deploy the compatible runtime before applying configuration. The affected endpoints are
`processWorkoutTask`, `parseGarminAPIActivityQueue`, `parseSuuntoAppActivityQueue`,
`parseCOROSAPIWorkoutQueue`, `parseWahooAPIWorkoutQueue` and the pilot `parseGoogleHealthAPIWorkoutQueue`.
The current worker remains Gen 2 at 1 GiB/540 seconds; scheduled dispatchers retain
their Gen 1 options, secrets, regions and **every 30 minutes** schedules.
Each dispatcher now has a direct `queue` owner-module entrypoint loader, without loading
the full Functions registry; dispatch and observation behavior remain unchanged. See
[entrypoint verification](functions-entrypoint-loading.md#recorded-activity-import-dispatcher-isolation).
The definitions intentionally distinguish `cloud_run_revision` worker logs from
`cloud_function` dispatcher logs. A later Gen 1 migration must update and verify these
resource filters; it is not part of this ticket.

Offline preview needs no credentials or network:

```bash
node tools/import-monitoring/cli.mjs --project=<project-id>
```

After separate deployment/configuration approval, an authorized operator supplies the
exact existing enabled **Alerts email channel resource**, not an email address:

```bash
node tools/import-monitoring/cli.mjs --project=<project-id> \
  --notification-channel=projects/<project-id>/notificationChannels/<channel-id> \
  --apply --confirm-project=<project-id>
```

The shared provisioner preflights paginated inventories, channel state, ownership and
immutable metric schemas before writing. It preserves unrelated resources, Training
monitoring, dashboard etags and condition IDs. Serial reapply uses the same resources.
Malformed inventory envelopes/entries and title collisions with a different managed
policy ID fail before any write. Renamed policies keep their original managed identity.
Do not run simultaneous applies. Operations are not transactional: an API failure can
leave an earlier metric update in place; inspect and reapply rather than deleting it.
The CLI obtains a gcloud token only for explicit apply, keeps it in memory, and does not
print private API responses. No notification channel is created or changed.
Ownership is `qs-import-monitoring-v1`; metrics are `qs_import_*_v1`.

## Signals and limits

| Signal | Meaning | Not evidence of |
| --- | --- | --- |
| Native task depth | Shared `processWorkoutTask` queued depth, five-minute maximum | Firestore pending totals or successful import |
| Native HTTP attempts | Shared attempts grouped by fixed response code | Provider-specific results; HTTP 200 may skip, defer or acknowledge DLQ |
| Native dispatch delay | Approximate p95 delay between scheduled and actual attempt, milliseconds | Activity freshness or parsing duration |
| Committed outcomes | Post-commit `imported`, `skipped`, `dead_lettered`, grouped by fixed provider | Unique lifetime activities or an audit ledger |
| Worker attempts/latency | Fixed outcome and whole-attempt latency, milliseconds | A successful import merely because `acknowledged` was returned |
| New dead letters | Newly committed moves, not retained `failed_jobs` count | Repeated tasks observing an already dead-lettered job |
| Dispatch failures | Failed scheduled invocations per provider | Individual failed enqueue totals |
| Eligible sample | Bounded eligible **undispatched** rows; a lower bound | Total pending work or already-dispatched retry backlog |
| Sample delay | Maximum age since the last queue write in that sample; conservative lower bound | Exact oldest queue age or original creation age |
| Unknown/failed observation | Missing identity/date, invalid timestamp or failed/timed-out read | Empty backlog or successful processing |

Native metric meanings come from [Cloud Tasks metrics](https://docs.cloud.google.com/monitoring/api/metrics_gcp_c#cloudtasks).
Log numeric samples use [distribution metrics](https://docs.cloud.google.com/logging/docs/logs-based-metrics/distribution-metrics),
not cumulative job counters. Hourly mean sample charts and approximate percentiles are
explicitly labelled; they are not current total counts.

One bounded probe piggybacks on each existing dispatcher, including idle/capacity-limited
runs. It queries the existing undispatched selection with a field mask and at most
**20 rows plus one look-ahead**. A read-only snapshot rechecks the unchanged queue write,
owner/deletion fence, connection state and exact provider-account credential presence.
Credentials, provider URLs and payloads are not fetched or logged. Active processing
leases, parked rows, missing users, active tombstones, disconnected/reconnect-required
connections and different pinned Wahoo/COROS accounts are excluded. Dispatched token-
refresh recoveries and ordinary future Cloud Task retries are not due in this probe.

Queue creation time is intentionally not the age source: stable IDs can be replaced or
reopened. Any revision/retry/recovery write resets the conservative age. A concurrent
replacement is excluded instead of borrowing the earlier sample's age. A truncated
known sample remains useful but cannot establish complete backlog coverage. Legacy
rows lacking safe owner identity are unknown, not guessed through global token scans.
If every sampled row is unknown, numeric count/age fields are omitted, never zero.
An inaccessible probe emits only `queue_sample_unavailable`; it cannot stop dispatch.
The dispatcher also isolates unexpected probe/client-initialization errors, retaining
its original result or error and emitting the same privacy-safe unavailable observation.
There is a five-second probe deadline and no new scheduler, persistent cursor or queue
write. At most 21 candidate documents plus 20 × (five masked documents + one token
lookup) are read per run: 141 document reads before query minimums/retries. Five 30-minute
dispatchers can read up to 33,840 documents per day under full samples. Idle
probes cost an empty query only. Watch actual billing/latency and sample saturation.
No full collection scan or count aggregation is introduced. Sampling can miss later
eligible rows behind excluded/unknown prefixes; the unknown alert and Admin Queue
Monitor must remain visible rather than claiming exhaustive coverage.

Committed outcome logs happen **after** transaction/batch completion, not inside callbacks
that Firestore can retry. Stale/deletion-denied transitions do not count as imports or
new failures. Wahoo explicitly marks the post-event persistence completion path; its
pre-persistence claim-release path is not an imported outcome. Legacy non-awaited
BulkWriter submissions are not counted before their commit. Logs are best effort,
so an invocation crash between commit and emission can undercount. Logger failure
must never undo an import or cause provider work to replay.

Verified Suunto copies of retained Garmin activities use that same committed `skipped` outcome with the
fixed queue reason `cross_provider_duplicate`. They preserve the saved recording and create no outbound send.
Monitoring coverage is **covered/unchanged**: existing Suunto skip, worker-attempt and newly committed dead-letter
signals apply; the saved-event reference stays outside telemetry labels. The explicit Running/Trail Running and
Virtual Running/Running copy checks reuse these outcomes and the existing bounded metadata reads. No worker, queue,
retry budget, metric/filter, dashboard or alert threshold changes. See the provider guide's identity rules.

Conflicting outdoor-running recordings from a different provider reuse that same committed `skipped` outcome after
the shared bounded provenance/window/stat checks. Coverage is **covered/unchanged**: the existing Garmin, Suunto,
COROS and Wahoo filters include these skips, and ambiguous recordings still produce the existing failure/dead-letter
outcomes. COROS and Wahoo completion retains revision/lease/deletion fencing; stale or denied completions emit no
committed skip. No new metric, alert, scheduler, ID scheme, Training completion or outbound send is introduced.

Garmin activity jobs skipped after a confirmed completed disconnect use the existing committed `skipped` outcome,
not `imported` or `dead_lettered`. Their INFO diagnostic contains the opaque queue ID and fixed
`service_disconnected` reason, without credentials or provider payloads. Stale/deletion-denied completions emit no
committed skip. Unknown connection state still uses the existing missing-token warning/DLQ path. Coverage decision:
the existing skip, new-dead-letter and worker-attempt metrics already cover this classification; no metric, policy,
threshold or dashboard change is required. See [Garmin lifecycle](garmin-integration.md#identity-and-lifecycle).

Garmin manual history restoration also has **covered/unchanged** coverage: an eligible completed receipt receives a new
queue revision and ordinary committed import/skip/retry/DLQ outcomes. Old revisionless tasks are stale acknowledgements;
history request submission and callback acknowledgement remain distinct from committed ingestion. Existing backlog,
failure and unknown-observation coverage applies; no metric, label, alert or scheduled probe change is needed.

Owned Suunto imports after a confirmed completed disconnect use that same committed `skipped` outcome and fixed INFO
diagnostic, not a new dead letter. Coverage is **covered/unchanged** by the existing `suunto` provider filters, skip,
worker-attempt and new-dead-letter signals. Unknown state or another retained account remains a failure; stale or
deletion-denied completion emits no committed skip. See [Suunto lifecycle](suunto-integration.md#queued-work-after-disconnect).

When account cleanup removes a workout while its task is running, the worker verifies both the cleanup marker
and the absent queue row before acknowledging the task. This uses the existing INFO-level
`cleanup_removed` attempt outcome, which the processing-failure metric already excludes. Missing rows
without a cleanup marker and failed verification retain the normal retry path. Monitoring coverage is **unchanged**.

## Google Health webhook coverage

The offline bundle adds `qs_import_webhook_failures_v1`, a dashboard chart and a policy for failures before
the workout queue. The Gen 2 receiver reports `intake_unavailable` for a 503. Discovery reports
`incomplete_window` after two consistency retries, `discovery_exhausted` after terminal failure or
`delete_unresolved` when the current event cannot safely be attributed to the deleted Google exercise.
Provider-side revocation checks also use `discovery_exhausted` if grant verification reaches its retry limit.
Confirmed revocation and superseded grants are expected lifecycle outcomes. Inspect the existing opaque
Google Health token-refresh and reconnect-required diagnostics before replaying a failed check.
During the first ten minutes, retrying an active workout lease does not count as a discovery failure.
Investigate ambiguous matches without deleting by timestamp. Check `cleanupEventFile` separately for failures
after a verified event deletion. Successful admission does not prove that the private original was removed. Use the fixed
`google_health` provider label. These outcomes can count redeliveries. They cannot prove end-to-end coverage or
detect a silent subscriber. Check subscriber status and verification, the discovery trigger and the approved
[recovery procedure](google-health-validation.md#exercise-notifications). Downstream dispatch, retry, queue
and committed outcomes use existing provider filters. No alert changes have been applied for the webhook pilot.

## Initial alert policies

All thresholds are initial operating values, not production volume guarantees. Tune
from normal traffic, history-import bursts and actual failure classifications.

| Policy | Initial threshold (per provider unless stated) |
| --- | --- |
| Sustained undispatched work | At least two samples with eligible work untouched for ≥1 hour within 90 minutes |
| Repeated dispatch failures | At least two failed dispatcher invocations within 90 minutes |
| Processing failure surge | At least ten retry/failure attempts within 15 minutes |
| New dead-letter surge | At least three committed DLQ moves within 30 minutes |
| Exercise webhook failures | At least three unavailable, incomplete or exhausted observations in 15 minutes |
| Task HTTP failures | At least twenty non-`ok` attempts within 15 minutes, shared queue |
| Observations unavailable | At least two failed/unknown samples within 90 minutes, or any provider heartbeat missing for two hours |

Threshold conditions remain breached for at least 60 seconds. Numeric missing data is
inactive, not synthesized as zero; the separate heartbeat absence condition monitors
telemetry outages. Absence detection needs an initial series and cannot certify initial
activation. Expected token-refresh contention, processed/stale tasks, lifecycle skips
and deferrals never enter the processing-failure metric. DLQ counts are not percentages
and exclude tasks that only find an existing dead letter.

Cloud Monitoring sends opened/closed notifications directly through the selected email
channel, **not** the Firebase email extension. Reuse #655's approved opened/closed
email proof when using the unchanged Alerts channel; do not inject customer/provider
failures or create/delete temporary test policies without exact separate approval.

## Diagnosis and release evidence

COROS manual activity-history lease hardening (#856) has **covered/unchanged** monitoring coverage. Reviewed
`tools/import-monitoring/definitions.mjs`: its metrics select versioned `[ActivityImport]` dispatcher/worker/commit
events, independently of callable admission. Expected `already-exists` contention, expired ownership and superseded
connections do not emit import-failure events or ERROR contention logs. Only typed callable contention is suppressed;
generic database failures carrying the same `already-exists` code remain ERROR diagnostics. Trusted admission
refusals retain their callable codes through COROS/Suunto wrappers without ERROR logs. Genuine provider/queue
failures remain observable through existing callable diagnostics; committed earlier batches retain their normal queue backlog,
dispatch, retry and newly committed DLQ signals. No metric/filter/threshold, queue, probe, scheduler or activation
change is needed. A lease/cooldown or successful scan is not evidence that workers completed ingestion.
Typed deletion/disconnect refusals raised during manual token lookup or refresh are lifecycle stops too; they return
callable precondition responses without ERROR import logs. The automatic coordinator keeps its existing retry policy.

Suunto/COROS automatic connection-history activity batches can promptly dispatch their own bounded children using
the same guarded workout path with a 60-second history-only spread. Scheduled recovery and manual bulk history
retain the shared 15-minute spread. Coverage is **covered/unchanged**: native task depth/delay and
committed worker outcomes still apply; failed prompt enqueues leave durable rows for the existing scheduled dispatcher
and its eligible-backlog/recovery observations. Service-only fallback warnings are diagnostic, not the versioned
scheduled-dispatch failure metric or successful ingestion. No new monitoring resources or labels are needed. Manual
bulk activity history, Wahoo/Garmin dispatch, retry policy and worker concurrency are unchanged. See
[connection-history coordination](connection-history-import.md#coordination-persistence-and-retries) for release scope.

Original-file checksum coverage is **unchanged** at the monitoring boundary. Explicit CRC32C upload
validation rejects corrupted bytes through the same Storage-error path already handled by activity
workers: retry/failure attempts and any newly committed dead letters retain their fixed provider,
event, and outcome labels. Existing processing-failure and dead-letter policies therefore cover these
failures without new queues, metrics, labels, or alert configuration. Staging cleanup and guarded
promotion remain unchanged. See [original-file upload integrity](provider-integration-guide.md#original-file-upload-integrity)
for the byte/checksum contract and local verification; no live rollout or monitoring activation is
claimed by those tests.

Wahoo FIT request diagnosis uses `jsonPayload.message="[WahooFITDownload] Request diagnostic."` and the
platform execution ID. See [field meanings and privacy bounds](wahoo-integration.md#fit-download-diagnostics).
These INFO/WARNING transport observations are not import outcomes. Monitoring coverage is **unchanged**:
the reviewed bundle selects `[ActivityImport]` commit/worker events, so diagnostics do not add failure counts,
metric labels or alerts. Retry policy, dispatchers, lifecycle guards and resource settings are unchanged.

1. Open **QS Activity Imports** in Cloud Monitoring and **Admin → Queue Monitor**.
   Separate native dispatched/retry work from the bounded Firestore sample.
2. Inspect fixed provider/outcome charts and dispatcher executions. An empty/unknown
   sample cannot prove there is no backlog. Missing scopes, disconnected accounts,
   retained DLQ records and HTTP acknowledgement are not successful imports.
3. In Logs Explorer use `jsonPayload.message="[ActivityImport]"` and
   `jsonPayload.telemetryVersion=1`, optionally with one fixed provider/event/outcome.
   Correlate platform execution traces, not identifiers copied into metric labels.
4. Use existing private admin diagnostics for individual records only when authorized.
   No blind replay, purge, rate-limit change or provider enablement is authorized by alerts.
5. After approved activation record API readback of all 12 metrics, dashboard filters,
   seven policies, existing channel, no duplicates/unrelated mutations, and query responses
   for the dashboard/conditions. Record each enabled provider’s idle/live heartbeats and genuine
   committed outcomes as available; absent traffic is not fabricated test proof.

Only fixed provider, event and outcome labels plus bounded numeric/boolean samples enter
these logs. No UIDs, job IDs, titles, emails, signed URLs, payloads, raw errors or credentials
enter metric/incident fields. This does not expose an account-data read API.

## Verification and product/MCP impact

```bash
npm run test:import-monitoring
npm run test:training-monitoring
npm run test:emulator-coverage
npm run test:workflows
npm --prefix functions test -- src/queue/import-monitoring.spec.ts src/tasks/workout-processor.spec.ts \
  src/queue-utils.spec.ts src/queue.spec.ts src/coros/queue-processing.spec.ts \
  src/wahoo/queue-store.spec.ts src/wahoo/processor.spec.ts
npm run test:functions-emulators -- mcp-data
npm --prefix functions run build
npm --prefix functions run entrypoint:check:compiled
npm --prefix functions run secrets:check:compiled
git diff --check
```

The new real-Firestore probe tests run in CI's existing isolated `mcp-data` group; that
group name does not make these probes MCP tools. Functions-only emulation can still
reach production Firestore: use the sanitized demo Firestore/Auth runner above, never
live credentials or actual provider calls for probe/lifecycle tests.

MCP impact review: no exposed tools, metrics, read/write schemas, consent, permissions,
proposals, completion projections, provider actions or bundled skills change. Existing
Training completion calls, event writes and activity sanitizer paths remain unchanged.
Help's import/service/troubleshooting articles were inspected; no user-facing behavior
changes, so no new product Help copy is required. Approved runtime/config activation and
dated production readback are recorded in #829 separately from local test results. The
API readback can add the default primary chart axis and an empty text style, or omit empty
grouping fields; compare their effective behavior rather than treating those defaults as
configuration changes. Natural idle/live
observations are operational evidence, not provider receipt, full backlog coverage or a
fabricated failure/email test. The unchanged Alerts channel's opened/closed email proof is
reused from completed #655.

## Recording identity review outcomes

Coverage decision: **covered**. `ACTIVITY_IDENTITY_CONFLICT` uses the existing committed `dead_lettered` outcome for
Suunto, COROS, Garmin and Wahoo. It is emitted after the guarded terminal transaction/batch commits, not once per
HTTP delivery or error log. The fixed failure context is diagnostic only; no identity, sport, source path or raw
error is added as a metric label. Existing actionable backlog-age, worker/dispatch failure and unknown-telemetry
checks remain applicable. No monitoring resources, retry schedules or probes change. A review conflict preserves the
saved recording and Training controls; inspect the authorized originals before any separately approved recovery.

`possible_duplicate_summary` uses that same committed outcome and alert coverage across all four providers.
The reason and the capture reference live in the existing admin-only failed job. The fixed error text appears in
the existing Queue Monitor error grouping. The follow-up debug upload can fail independently of the committed
outcome. Its warning contains fixed text and the existing import metric filters ignore it. No provider payload,
capture reference, filename or credential enters telemetry. See the [provider capture procedure](provider-integration-guide.md#possible-duplicate-workout-summaries).

Local verification covers the shared source test, the four worker paths, concurrent dead letters and the capture
authorization and create-if-absent storage checks. Help, public imports, Training and MCP contracts keep their
existing behavior. Live checks after a separately approved `processWorkoutTask` deployment include the next
naturally occurring qualified conflict, its committed outcome, and authorized readback of capture metadata and
the debug bucket's retention policy.
