# Recorded-activity delivery monitoring (#832)

This bundle monitors **outbound recorded activities** in `activitySyncQueue`,
`processActivitySyncTask` and `dispatchActivitySyncQueue`. Automatic cross-provider
routes, historical sends, retained manual FIT uploads and private temporary direct-file sends are included. Suunto, Wahoo
and COROS are delivery destinations; Garmin is a source, not a recorded-activity
upload destination. This is neither inbound import monitoring (#829), Health/Sleep
ingestion (#830), route delivery (#833), nor Training planned-workout delivery (#655).

The two affected Functions were deployed with separate approval on 8 October 2026.
The twelve log metrics, dashboard and seven enabled alert policies were subsequently
activated with separate approval using the existing Alerts email channel. Configuration
readback and positive post-creation heartbeat time series for all three destinations
passed. This completes #832's operational activation evidence, distinct from the
successful deployment/apply alone.
The durable-workspace extension was applied with owner approval on 15 October 2026,
expanding this same bundle to fourteen metrics and nine enabled policies. Configuration,
query and serial-reapplication checks passed. The first natural hourly cleanup and
positive post-creation heartbeat/sample series were verified, satisfying #876's
operational activation requirements.
Monitoring adds no scheduler, paid warm instance or email Function. The workspace's
existing hourly source cleanup is observed without invoking an extra cleanup run. Cloud
Monitoring sends opening/closing notifications to the existing enabled Alerts email
channel, independently of the Firebase mail extension.

## Retained unresolved outcomes (14 November 2026)

The same dispatcher also observes retained outcomes separately from its pending/retry sample. It reads at most
20 records plus one look-ahead from each of `activitySyncQueue` (`manual_reconciliation_required`) and
`failed_jobs` (`originalCollection == activitySyncQueue`). Queries are field-masked and use the new composite
indexes in `firestore.indexes.json`; deploy those indexes before the dispatcher. The five-second probe deadline
reports unavailable and suppresses late success. One read-only transaction per sample checks each revision, owner and deletion
tombstone; active leases, resumed manual-review records and parked lifecycle work are excluded. Destination token-root
and connection metadata are checked in the same read-only transaction, along with field-masked token presence. Disconnected,
reconnecting or missing-credential accounts are excluded. Accepted outcomes do not require a source connection, an enabled
automatic route or new-send entitlement. A failed-job receipt with a live queue peer is
excluded, including previously recovered deliveries. Ordinary provider polls and retry backoff are not failures.
Repeated owner, tombstone, connection and token-presence reads are reused only within that consistent transaction
snapshot, never between observations. Two full 20-record samples sharing one owner/destination need 110 reads
instead of 300, including their candidate queries. Distinct owners can still reach the original 302-read bound with
both look-ahead records. Empty samples still need only the two queries. The 30-minute cadence, five-second deadline,
read caps, metric labels and alert thresholds remain unchanged; this optimization adds no cache writes or scheduler.

Age is the conservative lower bound since the later of the failure marker and latest write. A sample containing
an unresolved outcome at least 24 hours old emits `overdue_review_samples`. The overdue warning requires two such
observations for the same destination and review kind within 90 minutes, with the threshold met for 60 seconds.
A separate coverage warning counts two unavailable or unknown observations or truncated retained-review samples
per destination within 90 minutes. Recovered receipts can saturate the sample and hide later failures. Use a
scoped operator audit when coverage is incomplete.
Unknown or truncated samples omit zero-valued overdue counts and age observations, so incomplete coverage cannot
draw a healthy zero on the age chart. Confirmed positive lower bounds remain visible alongside the coverage warning.
Complete idle samples still emit zeroes. Unavailable samples also emit a heartbeat, so verify the natural
successful observation separately.

The source-controlled bundle defines 18 metrics and 12 policies, with retained-review age and overdue dashboard
charts (retained-age buckets extend through 90 days) and six independent two-hour observation-absence checks,
one per destination and review kind. Existing pending-work,
new-failure, native-queue and cleanup coverage is unchanged. Labels contain no account/job IDs or provider payloads.
There is no new scheduler, scanner, queue mutation or product analytics.

Monitoring coverage for [#1052](https://github.com/jimmykane/quantified-self/issues/1052) is **active and
verified in production** as of 17 December 2026. The 14 November readback
found ten enabled delivery policies and neither new review policy. For a future release of this runtime,
wait for both indexes to become READY before releasing the dispatcher and verify the backend before Hosting.
Use the [Firebase tooling guide](firebase-tooling.md) and [Functions release checks](function-secret-management.md#complete-production-deployment)
for any separately authorized deployment.

The review probe samples unresolved queue records while they exist. Operators have 30 days from the review decision to investigate before the queue marker is eligible for TTL deletion. A later eligible send can reach the provider again. The worker records the original transition when it commits.

### Retained-review readback before activation — 17 December 2026

Both ascending collection indexes, `activitySyncQueue(resultStatus, dateCreated)` and
`failed_jobs(originalCollection, failedAt)`, were READY. All 115 live composite indexes matched the
checked-in inventory after accounting for the implicit document-name sort. The 179 declared single-field
index overrides also matched. The only extra single-field entry was the project default. Audit logs show
both creation requests at 09:45 UTC on 14 November, then successful updates for the five Functions at 10:04–10:06 UTC,
before the first verified production Hosting release containing [#1053](https://github.com/jimmykane/quantified-self/pull/1053)
at 11:19 UTC. The audit entries establish request order. The exact historical transition to READY was unavailable.

On 17 December, the four Gen 2 Functions were ACTIVE with 100% of traffic on the latest ready revisions
created on 16 December at 11:47–11:49 UTC. The Gen 1 dispatcher was ACTIVE on version 171. The latest updates
preceded the 16 December 13:41:59 UTC production Hosting release of `8e049cb7f`. Natural review logs confirm
that the active dispatcher runs the probe.

| Function | Active version or latest ready revision |
| --- | --- |
| `activitySendCommand` | `activitysendcommand-00049-ter` |
| `admitActivitySend` | `admitactivitysend-00044-doc` |
| `projectActivitySendDelivery` | `projectactivitysenddelivery-00048-tab` |
| `cleanupActivitySends` | `cleanupactivitysends-00044-hud` |
| `dispatchActivitySyncQueue` | Gen 1 version 171 |

Before the apply, production had **15 metrics, 10 valid enabled policies and one owned dashboard** from the earlier
configuration. The exact existing enabled **Alerts** email channel was verified privately and was the sole
target of all ten. The 17 live dashboard chart queries and 11 metric-based policy condition queries passed
API validation. The three retained-review metrics, two review policies and two retained-review charts
were absent. The existing `probe_failures` metric still had its older filter, and the observation-failure
policy still had its older instructions. The inventory showed no ownership collision or incompatible
metric schema.

The bounded window was **16 December 14:52 to 17 December 14:52 UTC** (16:52 to 16:52 Helsinki time,
end exclusive). Logging returned all 48 natural Scheduler completions and the corresponding dispatcher
completions. Each pair had 48 successful, complete observations. Unavailable, unknown and truncated
counts were zero for all six pairs in this window. The maximum gap between retained observations was
about 30 minutes per pair.

| Destination | Review kind | Successful observations | Excluded rows summed across observations | Observations with a confirmed unresolved outcome aged ≥24 hours |
| --- | --- | ---: | ---: | ---: |
| Suunto | `manual_reconciliation` | 48 | 0 | 0 |
| Suunto | `dead_letter` | 48 | 96 | 0 |
| Wahoo | `manual_reconciliation` | 48 | 0 | 0 |
| Wahoo | `dead_letter` | 48 | 0 | 0 |
| COROS | `manual_reconciliation` | 48 | 0 | 0 |
| COROS | `dead_letter` | 48 | 0 | 48 |

The COROS dead-letter probe confirmed a lower bound of one overdue row in each of 48 observations,
including two within 90 minutes. Repeated observations can cover the same retained row. The aggregate
Suunto exclusions may include recovered receipts and other lifecycle exclusions. They provide no
per-reason or distinct-row count. These are counts from a bounded probe, with no conclusion about rows
outside its coverage or after the window.

The `review_samples` metric was absent during this window, and the old `probe_failures` query returned
no series. The natural logs showed no repeated coverage failures or two-hour gap. The COROS observations
met the retained-age rule's sample criterion in the logs, before the retained-review policies were enabled.

### Retained-review activation — 17 December 2026

The single approved production Monitoring apply ran from 17:28:47 to 17:29:35 UTC. Independent readback at
17:32–17:33 UTC matched the source definitions for **18 managed metrics, 12 valid enabled policies with
19 conditions, and one dashboard with 19 charts**. All 19 chart queries and 18 metric-condition queries
passed, and the log-match condition matched source. Existing policy, condition and dashboard identities,
the enabled email channel and unrelated resources were preserved.

The offline repeat test simulates an inventory that already contains the bundle. It asserts that there are
no `POST` or `DELETE` requests and no writes to fixture URLs containing `other-`. It also checks that the
dashboard patch carries the existing etag and that the first policy patch carries the existing name of its
first condition. A second production apply and live idempotence remain unverified.

Complete logs from the natural 17:30 UTC dispatcher run corroborated positive `review_samples` deltas of
1 and matching `review_age` observations for each of Suunto, Wahoo and COROS across
`manual_reconciliation` and `dead_letter`. The 17:29:44–17:30:44 UTC metric interval fell wholly after
`review_samples` creation at 17:29:07.652 UTC. Zero samples were missing, unknown, truncated or unavailable.

The Suunto dead-letter sample excluded two rows. The COROS dead-letter sample contained one qualifying
observation with an age lower bound of 1,227,593,262 ms. The other five pairs had no confirmed overdue
observation. This bounded sample verifies monitoring coverage. Distinct job counts, global backlog health,
successful delivery, alert firing and email delivery were outside this readback.

### Recovery of earlier Suunto blob-URL rejections

The existing worker already retries the specific Suunto blob PUT 404 rejection. Older manual-reconciliation
records require evidence, not a blanket replay: verify the exact rejected upload in logs, a current provider
status of NEW with no workout key, no accepted-blob evidence, the retained original's exact bucket/path/generation,
and current destination account, credential generation, entitlement, open confirmed sending window and deletion
guards. Use the bucket stored on the original, or the configured app bucket; do not infer an appspot bucket name.

Recheck those guards and the queue revision transactionally before reopening only the proven unaccepted attempt.
Keep a restricted local journal before enqueueing the existing deterministic task version. A queue creation
failure must resume from that journal/current state, never reset the upload twice. Preserve retention and retry
budgets, original source identity and account pin. Read back the durable result; queued is not delivered. A rejected
credential refresh remains blocked for reconnection. Accepted/uncertain operations retain their identifiers and
status/review path. Recovery does not delete retained receipts, create a second QS workout, or contact customers.
Keep operational identifiers, originals and exports outside the repository and PR.

## Outcome semantics and privacy

Suunto, COROS and Wahoo activity-history imports no longer enter automatic outbound delivery. They keep their normal
inbound import outcome; suppressing fan-out is not a delivery failure or a skipped import. Explicit historical sends
still use this bundle's existing historical mode. Ordinary feed imports, already queued sends, retries and
accepted operations are unchanged. Coverage is **covered/unchanged** across #829, #832 and #847: only admission volume
changes, with no new worker outcome, telemetry label, probe, queue, schedule or alert resource.

Garmin's history-start cutoff likewise changes only new automatic-send eligibility. Earlier recordings still complete
their normal inbound import, and explicit sending remains available. Suppression is neither a skipped import nor an
attempted/failed delivery. The callback queue keeps its first admission decision through duplicates/retries, including
after later history requests advance the cutoff. Existing #829/#832/#847 coverage remains **covered/unchanged**.

The versioned `[ActivityDelivery]` structured events contain fixed source,
destination, mode and outcome categories only. They never include user/account/event
IDs, titles, original files, provider upload IDs, signed continuation URLs,
credentials or raw exceptions. Unknown/contradictory routes use `unknown`, not an
untrusted label. All twelve current automatic/manual route contracts are tested.

| Observation | Meaning |
| --- | --- |
| Committed `delivered` | Guarded queue finalization persisted explicit `resultStatus: success` |
| Committed `processing_failed` | Guarded workspace terminal result confirms provider processing failed; not a pending poll or acceptance uncertainty |
| Committed `skipped` | An explicit terminal skip, not delivered |
| `provider_pending` | Accepted Wahoo/COROS status-only polling or recognized Suunto `NEW`/`PROCESSING` wait, not delivered or a failure |
| `retry` | A real committed retry, excluding normal pending polls and expected contention |
| `expected_contention` | A known provider-operation/token-refresh or Wahoo application-quota wait, not an outage |
| `dead_lettered` | A newly committed guarded DLQ transition, not retained failed-job totals |
| `manual_reconciliation` | A newly durable unresolved-provider outcome; automatic upload replay is unsafe |
| Worker `acknowledged` | The task returned normally; it does **not** prove delivery |

DLQ and manual-reconciliation observations may overlap for the same transition.
Stale writes, deleted-user refusals and failed persistence emit no successful commit.
A failed finalization can resume the accepted provider operation without uploading
again. Normal retries are counted once via the committed transition, not again by
the worker's intentionally thrown retry response. Queue polling latency and native
HTTP attempts include expected waits and are diagnostic rather than success rates.
Suunto retains its existing Cloud Task retry/backoff flow and resume identifiers;
its explicit `NEW`/`PROCESSING` results emit pending instead of failure telemetry.
Unknown/malformed status, transport failures and exhausted retries still emit actual
failure/DLQ observations. This classification does not change polling or retry budgets.

Confirmed COROS processing-failure restarts are covered by the existing committed
`retry` outcome and per-destination processing-failure policy. Pending status checks
remain `provider_pending`; budget exhaustion retains the failed upload identifiers
and emits the existing DLQ/manual-reconciliation outcomes only after commit.
Monitoring definitions, labels, thresholds and native queue scope are unchanged.

Malformed successful Suunto initialization replies are also **covered/unchanged**: before FIT delivery they use the
existing committed `retry` outcome and bounded retry budget, with the provider-specific invalid-response DLQ context
at exhaustion. A diagnostic HTTP 200 is neither initialization validity nor delivery success. Already accepted uploads
keep their continuation/status-only guards; no monitoring resources, thresholds or labels change.

COROS's #600 upload-copy mappings use these same workers, destination labels and committed outcomes.
This includes Fitness Equipment / Strength Training (`4/20`) to Training / Strength Training (`10/20`).
Coverage is unchanged when Snorkeling, Diving, Ice Skating, Mobility, Indoor Rowing, Strength Training and single-session
Multisport permit GPS-less files and Fishing uses the existing GPS Cardio conversion; Sailing and
Fishing retain their GPS requirement. Other fitness sub-types and true multi-session
recordings remain outside these fallbacks. A mapping INFO is not provider acceptance or delivery. Confirm
status `2` and the guarded success write, not the preparation log or task ACK.
Already accepted uploads remain status-only; this change adds no probe, metric or
alert-policy dimension and does not authorize replaying old failed records.

### COROS automatic Generic fallback (#1135)

Coverage is **covered/unchanged** for automatic delivery and confirmed saved-activity Send batches. The COROS worker commits the Generic selection as an existing `retry`. A future due marker keeps the restart out of eligible backlog without treating it as an accepted upload. Accepted Generic attempts reuse the existing status-only `provider_pending` and overdue-poll checks. Only guarded finalization can emit `delivered`. Automatic terminal failures retain their DLQ/reconciliation outcomes. Confirmed terminal failures in a Send batch retain `processing_failed` with the existing explicit retry recovery. Closed, unaccepted sends use `skipped`, and uncertain outcomes require reconciliation. The dispatcher, probes, queue/lease and retry limits, monitoring filters, labels, charts and alert thresholds do not change.

The best-effort `[COROSActivityUpload] Generic fallback.` INFO has only a version, bounded original FIT sport/sub-sport codes, a fixed rejection class and a fixed result (`selected`, `delivered`, `duplicate`, `rejected`, `reconciliation_required` or `failed`). It contains no account, workout, request/upload or file identifiers, locations, hashes, credentials or provider response bodies. It is not a new metric or alert and does not change the separate original-category WARNING. `selected` is authorization for a queued retry, not a provider acknowledgement or proof of delivery. Use the existing operational signals and the [separate release and rollback checks](coros-integration.md#automatic-generic-retry-after-confirmed-processing-failure-1135).

COROS's outgoing zero-byte Event `data` / Lap `total_cycles` definition repair has
the same **covered/unchanged** monitoring scope. Its count-only INFO log describes
file preparation, not delivery. Existing COROS failure, pending, DLQ and committed
success observations remain authoritative; no new labels or thresholds are added.

The shared missing-Session upload-copy repair has the same **covered/unchanged**
scope: only COROS's existing direct and fresh/restarted sends opt in, before the
existing fingerprint/transport boundary. Its count-only preparation INFO is not
delivery. Accepted uploads still poll their retained ID; worker, scheduler, retry,
DLQ, metrics, dashboard and policy contracts are unchanged. Confirm final provider
status and guarded queue success separately; an operator's own-account test does
not complete another user's queued job.

Telemetry is best-effort after existing commits, not an audit ledger or an exactly-once
counter: logging can fail, and a committed write followed by container loss can omit
an observation. Logging failures never change delivery/acknowledgement behavior.
Existing private operational logs and retained jobs remain the investigation source;
do not copy their sensitive contents into issues, email or metric labels.

The 28 approved expanded sport-name aliases for recorded Wahoo uploads retain the existing type-correction and
status-only resume flow. Monitoring coverage is **unchanged**: Wahoo destination/worker/outcome filters already
cover these sends, and sport names are not labels. Accepted uploads retain their durable selected ID; this table
change does not authorize historical replay, new telemetry or production monitoring changes.

## Bounded read-only observation

### COROS sport discovery warning — 1 November 2026

`[COROSActivityUpload] Processing failed.` is a best-effort WARNING emitted only
after COROS returns its confirmed processing status `-1` for the requested upload.
Its entire diagnostic payload is `telemetryVersion: 1`, `fit_sport` and
`fit_sub_sport`: original FIT enum codes 0–254 or `unknown`. No user/workout/upload
identities, names, filenames, samples, URLs, credentials or raw errors are added.
This is an observed failed attempt, not proof that the sport is unsupported or that
the job exhausted its retry budget. Pending, success, malformed status, wrong-upload
responses and HTTP/auth/quota failures do not emit this observation.

Fresh queued sends retain the two original codes in `corosSourceFIT` alongside the
existing guarded outbound fingerprint marker, before conversion/provider work. No
extra database read/write, original-file download, scheduler or retry is introduced.
Accepted uploads keep status-only reconciliation. Legacy cached receipts, unreadable
or multi-session files and the separate legacy direct-status endpoint can report
`unknown`; diagnostics never reopen those operations or fetch a file to fill the gap.
Logging failure cannot change the provider result. Existing queue/account cleanup
and retention cover these optional private fields; event/activity data is unchanged.

The new `coros_sport_failures` counter and **Review COROS FIT category** WARNING
policy use the existing Alerts email channel. A log-match condition extracts the
original codes into the email and groups notifications by their pair, with a
24-hour notification limit per pair and one-day autoclose. It sends only opening
notifications. The first confirmed failure qualifies without waiting for a metric
threshold. The dashboard counter groups failed attempts, including retries—not
distinct workouts. A warning can remain open after the upload recovers.
Google's log-metric labels are not supported in documentation templates, so the
email uses documented `log.extracted_label` variables, not `metric.label` guesses.
The notification includes both codes and investigation/count-dashboard links.
Review a representative original and verify a mapping before adding one; this diagnostic
does not select a fallback. The separately guarded #1135 path uses exact terminal
evidence, not a sport alert. Existing delivery/retry/DLQ policies remain unchanged.

Coverage is **extended** by one metric, one policy and one dashboard chart. Unit and
offline provisioning tests cover field bounds/privacy, asynchronous original-code
retention, unchanged upload/retry behavior, exclusions, email grouping and ownership.
No user-facing Help, frontend, MCP or Training contract change is needed for this
operator diagnostic. Runtime and Monitoring activation require their own readback;
offline tests alone do not prove email delivery or a positive metric series.

The owner-approved activation completed on 1 November 2026. Configuration readback
at 15:57 UTC verified fifteen owned metrics, ten enabled policies, the matching
log-match extractors/rate limit, the new chart and the same enabled email channel.
All unrelated metrics, policies, dashboards and notification-channel configuration
were unchanged. The new counter query returned HTTP 200 at 16:06 UTC with no series;
no qualifying post-creation failure, notification or synthetic email test is claimed.

The approved five-function deployment completed at approximately 16:06 UTC:
`processActivitySyncTask`, `importActivityToCOROSAPI`,
`getCOROSAPIWorkoutFileUploadStatus`, `activitySendCommand` and
`uploadActivitySendFile`. This also releases the previously verified mapping/preview
changes. Readback at 16:06–16:08 UTC verified ACTIVE Functions, fresh ready revisions
and 100% traffic, unchanged runtime memory/CPU/concurrency/timeouts/secret bindings,
unchanged task retry/rate limits and zero ERROR logs in those new revisions.
The source build, 385 backend tests, six monitoring checks, lint, all 191 isolated
entrypoint contracts and 75 secret-bound endpoint checks passed. No Hosting, Rules,
index, provider replay, queue reset or new provider request was performed for this
diagnostic rollout. Existing classifications and retry behavior remain authoritative.

Historical-send preview performance has **unchanged** delivery coverage. Its existing callable batches bounded exact
Firestore reads and emits `[HistoricalActivitySend] Preview page checked.` with only fixed destination, source count,
checked/failure counts, continuation presence and elapsed milliseconds. These diagnostics describe read-only eligibility
checks, not queue admission or provider success; they intentionally do not match this bundle's `[ActivityDelivery]`
metric filters. Workers, dispatchers, retry/lease policy and committed outcome signals remain unchanged.

The existing **30-minute** dispatcher emits three destination observations, even when
idle. Its probe reads at most **20 unprocessed records plus one look-ahead**, ordered
by creation time, with a field mask. It does not read original files, errors, secrets
or continuation payloads, write records, or call providers.

New undispatched candidates require zero retries, no active operation/lease, current
Pro access (cached per user for this invocation), an existing non-deleting user,
connected token roots/token presence and the applicable enabled automatic route.
Historical/manual/direct sends need only their destination connection and do not require
an automatic-route setting or the source connection. These are conservative lifecycle
checks, not proof that a token is refreshable or a provider will accept the file.

Ordinary retries/backoff, future dates, parked disconnect/reconnect work, active
claims and lifecycle skips are excluded. Accepted Wahoo/COROS status polls qualify
only when their saved due marker is **at least two hours overdue**, the dispatcher
successfully observed **zero native tasks**, and no active operation remains. COROS
also requires its saved provider-account resume ID. Already accepted polls do not
require renewed new-upload entitlement, new-send allowlisting or the automatic route
setting. They are observed, never reset or resent. Missing native depth/resume
information is unknown.

Wahoo application-quota cooldowns are **covered/unchanged**: early guarded wait commits and later API-quota retry commits reuse
`expected_contention`, scheduled workers emit `deferred` (or `provider_pending` for an existing accepted poll), and
future dispatch markers stay outside actionable backlog samples. The dispatcher pages past these waits even before
an upload ID exists. Existing failure filters exclude these outcomes; exhausted budgets still commit new-DLQ or
manual-reconciliation failures, and enqueue/storage failures remain visible. Actual upstream 429s retain numeric-only
WARNING diagnostics. No metric/filter/label, dashboard, alert threshold or production Monitoring apply changes.
Early known waits consume no business retry/error entry and perform no processing-metadata, source-file or fingerprint
work. They still start a worker; its existing latency/attempt signals measure that remaining work. Compare those
signals, committed retries, actual 429s, native queue depth and confirmed deliveries after deployment, rather than
treating fewer retries or HTTP acknowledgements as completed sends or a measured euro saving. Cooldown read/marker
and delayed-handoff failures (including a refused handoff to the current active task) remain failed worker attempts;
accepted IDs and status-only reconciliation remain intact. No task identity enters metric labels.

Each eligible row is re-read in a read-only transaction with owner, deletion,
settings and connection snapshots; a changed queue revision is excluded. Token
subqueries select only service metadata. Age is measured from the later of the
queue's last write and creation/due time, not the source recording's date. Unknown
data/read failure emits unknown/unavailable, never healthy zero. A five-second probe
deadline prevents further iterations or late healthy samples; an already-started
Firestore read cannot be cancelled and may finish after the deadline.

The shared oldest-prefix sample is a **lower bound**, not a complete count or global
health guarantee. A saturated prefix (including intentionally excluded rows) can
hide later destinations/work. `truncated`, unknown/excluded counts and native queue
charts expose this limitation; inspect Queue Monitor privately when diagnosing.
Legacy records without the ordered field cannot appear in this query. No new index
is required: the existing `processed`/`dateCreated` query is reused.

## Dashboard and nine initial policies

`tools/activity-delivery-monitoring/definitions.mjs` owns one **QS Activity Delivery**
dashboard, 18 log metrics and 12 enabled-policy definitions. The table preserves the
nine initial policies from the October workspace extension. The native
charts select only `processActivitySyncTask` in `europe-west3`: depth, HTTP attempts
and dispatch delay. Other charts distinguish fixed source/destination/mode outcomes,
whole-worker latency, actual failures, new DLQ/manual cases and bounded observations.
The sample distributions are presented as hourly means of lower-bound observations,
not sums of a backlog. Distribution alignment/reduction follows the
[Cloud Monitoring aggregation contract](https://docs.cloud.google.com/monitoring/api/ref_v3/rest/v3/projects.alertPolicies#Aggregation).

| Policy | Initial condition, per destination unless noted |
| --- | --- |
| Sustained eligible work | Two samples with eligible work at least one hour old within 90 minutes |
| Repeated dispatch failures | Three dispatch/deletion-guard read failures within 90 minutes, globally |
| Repeated processing failures | Ten failed attempts/actual committed retries within 15 minutes |
| New permanent failures | Three new DLQ commits within 30 minutes |
| New unresolved provider outcomes | Three new durable manual-reconciliation cases within 30 minutes |
| Observations unavailable | Two unknown/unavailable observations within 90 minutes |
| Required observation heartbeat missing | No observation for two hours, independently for each destination |
| Temporary source cleanup failures | Two failed hourly cleanup observations within three hours, globally |
| Temporary source cleanup heartbeat missing | No hourly cleanup observation for three hours, including idle runs |

Threshold violations require 60 seconds of persistence and treat missing data as
inactive. The separate absence policy detects operational observation loss, never
the absence of athlete uploads. Absence detection requires an initial series, so
positive heartbeat proof is part of activation. Thresholds are starting values to
tune against volume; an existing backlog alone does not emit new-failure metrics.
The enqueue helper returns `false` only for deterministic-name deduplication;
actual transport failures throw. Deduplication and stale marker refusals do not
feed the dispatch-failure metric, nor do normal worker poll acknowledgements.
Correlate dispatch errors with native transport and persisted markers before
taking action; a dispatch failure is not a provider rejection.

When activity-sync reconciliation finds a stale item or a deduplicated undispatched item,
it checks the current task identity (including any persisted poll deadline) for liveness.
A missing task is replaced using a new, transactionally reserved dispatch generation.
A genuine live task retains its retry chain. The generation guards stale deliveries and
is carried through COROS and Wahoo delayed polls. The executing delayed task timestamp
is recorded in existing guarded provider and retry transitions, independently of its
next poll deadline. Reconciliation checks this identity when a transient error clears
the deadline and leaves the task on native transport backoff. New queue admissions bind
the creation timestamp and an initial generation. Explicit Send reopening and queue
replacement advance the generation, fencing legacy task deliveries even after recreation.
Recovery reservations and dispatch markers also compare both observed retry counters,
so an initial task that commits a retry during a liveness lookup or before the marker
is written retains its native backoff. Failed recovery enqueues restore the prior dispatch
eligibility while preserving the newer generation and provider claim.
The existing 30-minute schedule, two-hour stale threshold, retry budgets and monitoring
metrics cover the recovery path. The `Recovered missing task` operational log identifies
successful recovery enqueues; a recovery enqueue with no live task contributes to the
existing dispatch-failure signal. For release ordering, activate the generation-aware
worker and admission callers before enabling the updated reconciliation dispatcher.

Incident response: inspect the aggregate dashboard/native task transport, then the
affected persisted job privately. Pending processing, ambiguous acceptance and DLQ
are different states. Do not blindly replay an upload, clear a claim, purge a queue,
change retries/concurrency or grant credentials to make an alert disappear. Any such
mutation needs its own authorization and the existing lifecycle-safe workflow.

## Workspace contention and initialization retries

Recorded-provider retry budgets now allow 20 application failures and 20 native task attempts, with the same
15-minute-to-four-hour backoff. See [provider retry budgets](provider-integration-guide.md#provider-retry-budgets)
for scope, independent counters and rollout. Monitoring remains **covered/unchanged**: short processing-failure
windows, native queue charts and all alert thresholds stay as defined above, without waiting for exhaustion.
Only the point at which retryable work exhausts its budget moves later. Accepted/uncertain upload identities,
terminal classifications, Stop and the sending window remain protected; no automatic replay is added.
The admin Queue Monitor now counts retries 10-19 as pending, rather than stuck, and includes a separate histogram
bucket for them. This aligns the existing admin view with the budget; Cloud Monitoring policies remain unchanged.

Coverage decision: **covered/unchanged**. The existing bundle's fixed route/mode filters include workspace sends.
An upload-start HTTP 401 after successful same-account refresh uses the existing Suunto initialization retry path.
The worker emits a committed `retry` observation, which the repeated processing-failures policy already counts.
Use the provider operation and HTTP status in the private logs to isolate the incident. Look for committed `delivered`
outcomes and verify the corresponding queue records before reporting recovery. Exhausted workspace attempts retain
terminal review. Accepted uploads and ambiguous blob outcomes keep their existing handling. Native queue depth and
delay show the effect of the ten-task global concurrency cap across all destinations and accounts. Dispatch continues
with the 250-starts/second ceiling, 15-minute-to-four-hour task backoff, and existing dispatcher cadence and alert thresholds.

Suunto OAuth SDK timeouts reported as nested HTTP 504 use the same committed retry and backoff. Before upload
initialization, the worker can retry the send. After Suunto issues an upload ID, the existing resume path checks
that upload's status before taking further upload action. Existing retry and dead-letter monitoring covers both cases.

Admission ignores operation writes changing only delivery progress. Projection suppresses unchanged row/aggregate
writes without suppressing source-cleanup retries. Diagnose admission/projection failures through their native
Function errors/latency, not delivery ACK metrics. Compare their invocation/error volume against actual worker
attempts and committed outcomes after deployment; fewer retries must not be interpreted as additional deliveries.
Existing monitoring definitions, low-cardinality labels and policies need no reapply. Local tests do not prove live
recovery. Separately approve deployment of `admitActivitySend`, `projectActivitySendDelivery` and
`processActivitySyncTask`, then read back task concurrency and natural outcomes. No Rules/index/Hosting change or
provider replay is required for the backend fix. Previously terminal review items remain unchanged and require
separate reconciliation/replay authorization.

## Cost bounds and verification

No new recurring invocation is added. Idle observation costs one query and three
logs every 30 minutes (48 times/day). A busy probe reads at most 21 queue snapshots,
then up to 20 read-only transactions (at most eight guarded documents plus two
single-token subqueries each) and 20 cached Auth lookups per run. Transaction retries
can add reads. This is bounded, but not free: ordinary Firestore reads, extra runtime,
structured logs and user-defined Monitoring metric ingestion/time-series costs apply.
Fixed dimensions avoid per-user cardinality; keep provider payloads out of labels.
The existing task-depth lookup is reused, not fetched a second time by the probe.
Source-cleanup monitoring adds one fixed outcome log to the workspace's existing
hourly run; it does not schedule another run or introduce monitoring reads/writes.

Local checks:

```sh
npm run test:activity-delivery-monitoring
npm run test:emulator-coverage
npm run test:workflows
npm --prefix functions test -- src/activity-sync src/tasks/activity-sync-worker.spec.ts src/queue-utils.spec.ts src/function-target-loader.spec.ts
npm run test:functions-emulators -- mcp-data
npm --prefix functions run entrypoint:check
npm --prefix functions run secrets:check
npm --prefix functions run deploy:safety:compiled
git diff --check
```

The isolated demo Firestore suite covers idle samples, all three destinations,
historical/manual routes, entitlement, deletion/disconnect/route exclusion, pending
polls, overdue polls after new-send allowlist changes, malformed scheduling metadata,
changed revisions, field masking and twenty-row saturation.
Unit tests protect post-commit success/manual/DLQ semantics, failure/no-replay paths,
expected task deduplication, timeouts and logging isolation. Offline provisioning tests exercise create/reapply,
ownership/immutable-schema rejection and preservation of all other monitoring bundles.
These tests run in CI; no production fault injection or test upload is required.

## Approved deployment and activation steps

The original #832 runtime rollout affected the two handlers below. For the workspace
extension, first confirm its separately approved Functions, Rules and cleanup-index
release described in [Activity sending workspace](activity-sending-workspace.md).
Applying monitoring does not itself authorize deploying or invoking those Functions.
Future deployment of the original two handlers still requires separate approval:

```sh
npm --prefix functions run build
npm run firebase -- deploy --only functions:processActivitySyncTask,functions:dispatchActivitySyncQueue --project quantified-self-io
```

Both use direct owner-module target loading. The worker retains Gen 2, 1 GiB, 540
seconds, its existing secrets/retries/rate limits; the dispatcher retains Gen 1,
256 MiB, 300 seconds, maximum one instance, no secrets and its 30-minute schedule.
See [entrypoint verification](functions-entrypoint-loading.md#recorded-activity-delivery-dispatcher-isolation).
The original #832 change introduced no generation migration, schema/Rules/TTL change
or new deployment export. The separately deployed workspace has its own release scope.

The approved deployment from commit `66bc89cb2` completed on 8 October 2026 at
06:29 UTC. Readback confirmed both Functions active on Node.js 22 with the above
resources, the worker's latest Cloud Run revision ready, and unchanged task-queue
retry/rate limits. The existing enabled scheduler remains every 30 minutes with
its `America/Los_Angeles` time zone; its job is in `europe-west3`, while the Function
and Pub/Sub topic remain in `europe-west2`. No manual invocation, direct provider QA request,
test email or monitoring-bundle apply was performed. This is deployment/configuration
evidence, not post-creation metric-series or provider-delivery proof.

Preview is offline and needs no credentials or network:

```sh
node tools/activity-delivery-monitoring/cli.mjs --project=quantified-self-io
```

After separate approval to apply the eighteen metrics, one dashboard and twelve
policies using the existing enabled email channel, supply its exact resource name:

```sh
node tools/activity-delivery-monitoring/cli.mjs --project=quantified-self-io --notification-channel=projects/quantified-self-io/notificationChannels/EXISTING_CHANNEL_ID --apply --confirm-project=quantified-self-io
```

The shared provisioner checks inventories and ownership before writes, refuses
title-only adoption or incompatible metric schemas, preserves condition IDs and
dashboard etags, updates serially, and never deletes resources or creates email
channels. It preserves the Training, import and Health/Sleep bundles. Reapplying
does not duplicate this bundle. Private API errors/channel labels are not printed.

After any future approved apply, read back exactly one owned dashboard with 19
charts, 18 owned log metrics and 12 enabled policies with 19 conditions. Verify the
unchanged channel, ownership, schema, filters, policy validity and queries. After
the next normal dispatcher run, verify positive post-creation `review_samples`
**time series** and corroborating successful observations for Suunto, Wahoo and COROS
across both review kinds. Check the existing pending-work and hourly
`send_cleanup_runs` heartbeats as well. Record dated aggregate evidence in this runbook.
Alert email exercises, manual invocations or production data changes need separate approval.

### Production activation readback — 8 October 2026

The approved apply completed at approximately 06:49 UTC. Readback at 06:49:54 UTC
confirmed exactly one owned dashboard, twelve owned log metrics and seven enabled,
valid policies, matching the source-controlled definitions. API default omission of
zero tile positions and default STRING label types, and label-descriptor ordering,
were normalized for comparison; no semantic configuration difference was accepted.
All fourteen dashboard time-series queries passed API validation. Baseline hashes
confirmed that all four notification channels and the unrelated four dashboards,
nineteen policies and thirty-six log metrics remained unchanged. No channel was
created, no resource deleted, and no test email, provider request or manual dispatcher
invocation was performed.

The dashboard is [QS Activity Delivery](https://console.cloud.google.com/monitoring/dashboards/builder/0511b72f-0b84-4d20-9daf-022f6f354eae?project=quantified-self-io).
It uses the existing enabled **Alerts** email channel, whose prior opening/closing
notification proof from completed #655 is reused rather than sending a new test email.

The deployed dispatcher naturally completed at 06:30 UTC and emitted idle observations
for all three destinations, with no unknown or truncated sample. Those logs preceded
the heartbeat metric's creation at 06:48:09 UTC and are **not** post-creation time-series
proof. At the initial configuration readback, the new heartbeat metric had no series yet.

The next normal run completed at 07:00:07 UTC (10:00 Helsinki). Read-only Monitoring
API verification at 07:01:16 UTC confirmed one positive heartbeat count for each of
Suunto, Wahoo and COROS, in the 07:00:16–07:01:16 UTC interval, after metric creation.
The corresponding logs reported an idle bounded sample with no unknown, excluded or
truncated records for every destination. These are genuine metric series, not inferred
from raw logs or synthesized zeroes. A natural automatic Garmin-to-Suunto delivery also
produced a positive committed `delivered` series after activation, separately from the
worker acknowledgement and latency series. No production fault or manual upload was
introduced to obtain this evidence.

The deployment, configuration/query readback, live heartbeat and reused same-channel
email proof complete #832. Idle lower-bound samples do not establish global backlog
coverage or receipt on a provider's app/watch, and absence of failure series is not a
fabricated failure test. Future tuning, cloud changes, email exercises and queue/data
mutations continue to require their own authorization.

## MCP, Assistant and Help impact

This is operational-only telemetry: no MCP tools, metrics exposed to athlete-data
reads, schemas, scopes, consent, Assistant permissions, provider actions, activity
data projections or bundled skills change. Training planning is untouched. Existing
Activity sync Help/status explanations were reviewed and remain accurate; an admin
Cloud Monitoring dashboard changes no user action or public provider capability.

## Activity workspace extension

Deletion-surviving temporary upload reservations are **covered/unchanged** by this extension: the existing hourly cleanup job reconciles them in bounded pages and includes retained Storage/Firestore failures in the same fixed `send_cleanup` failure/heartbeat observation. Account-prefix cleanup also invokes the same reconciler, with native retry-enabled trigger errors for failures. Active upload/cleanup leases and resumable previews are expected waits, not processing failures. No new scheduler, metric, label, dashboard or threshold is required; #876 records deployment/apply/readback evidence. Exact paths and digests remain backend-only and never enter telemetry.

The fixed mode allowlist includes `direct` only for `manualUpload` routes. This labels private staged recordings without identifying their owners or objects. Confirmed workspace processing failures emit `processing_failed` after a guarded terminal write and contribute to processing-failure alerts; uncertain acceptance contributes to unresolved-outcome alerts and cannot authorize replay. The existing bounded probe treats direct files as destination-only manual sends.

The hourly cleanup function emits a fixed `send_cleanup` completion/failure observation. `qs_activity_delivery_send_cleanup_failures_v1` alerts on two failed runs in three hours, avoiding the delivery-attempt threshold designed for higher volume. The fixed hourly `send_cleanup_runs` heartbeat also alerts after three hours without a sample, including idle runs; activation requires proof of its first positive series. The expanded bundle has 14 metrics and nine policies, with idempotent ownership-preserving application. Retention/source expiry is covered by isolated emulator tests and the private account/generation guards.
These are emitted outcome observations, not an audit ledger of every invocation.
A sweep that reaches its four-minute work cutoff reports `completed` if the work it started succeeded. Due work left for the next sweep keeps its existing expiry marker. A failed cleanup still reports `failed`.
A query/runtime failure before outcome emission is diagnosed through native Function
errors and the missing-heartbeat policy after its initial series exists.

Activation requires separately approved runtime deployment and monitoring reapplication/readback. Offline definition/provisioning tests prove filtering, ownership, thresholds and no duplicate writes; they do not establish live coverage. Activation is tracked in [#876](https://github.com/jimmykane/quantified-self/issues/876), linked from the feature PR. No provider calls, emails, queue replays, data purges or production configuration changes are part of local verification.

### Extension activation readback — 15 October 2026

The owner confirmed the merged workspace release and deployment. Read-only cloud
verification found all six workspace Functions and both existing delivery handlers
ACTIVE, the `activitySendOperations.cleanupAfter` collection-group index READY, and
the enabled hourly cleanup scheduler unchanged. Deployed Firestore Rules matched the
repository. Rules API reads require the explicit `quantified-self-io` quota-project
header with the operator's gcloud credentials; a default-client SERVICE_DISABLED
response does not establish that the project Rules deployment is missing.

The approved monitoring apply updated the existing dashboard and twelve metrics,
added two cleanup metrics and two policies, and retained all seven pre-existing
policy/condition identities. Readback verified fourteen owned metrics, nine enabled
policies/eleven conditions, the same independent Alerts channel, and matching source
filters, thresholds and severities. All sixteen chart and eleven condition queries
were accepted. Serial reapplication preserved every owned identity with no duplicates;
the unrelated 78 metrics, 40 policies, seven dashboards and all four channels were
unchanged. No Function, Rules, index or Hosting deployment was performed by this
monitoring activation, and no provider upload, replay, test email, manual job run or
data/resource deletion was initiated.

PR #877's successful build, unit, Rules, emulator and CodeQL checks supply the merged
feature evidence. Fresh focused telemetry tests and all seven offline monitoring
bundles passed. Direct manual-upload dimensions and committed processing failures
are covered by fixture/unit evidence, not a fabricated production upload or outage.
Existing same-channel opened/closed email evidence from #655 is reused.

The first natural cleanup completed at 09:23:07 UTC (12:23 Helsinki) on 15 October.
The approved read-only follow-up at approximately 09:31 UTC verified a positive
`qs_activity_delivery_send_cleanup_runs_v1` count in the 09:22:52–09:23:52 UTC
interval, after metric creation. The unchanged hourly scheduler recorded its natural
09:23 attempt successfully; no manual invocation was used.

Suunto, Wahoo and COROS each had a positive post-creation queue-heartbeat count and
real due/age distribution observations in the 08:59:52–09:00:52 UTC interval. Each
distribution had one observation with mean zero, rather than an inferred empty series.
The corresponding 09:00 logs and next natural 09:30 samples reported zero due, age,
unknown and excluded values without truncation. No cleanup-failure or probe-failure
series appeared in the checked window; this is not production failure-injection proof
or a complete global-backlog guarantee.

Final readback retained the same dashboard, fourteen metrics, nine enabled policies
and all eleven condition identities; all twenty-seven chart/condition queries passed.
Every metric, policy, dashboard and notification-channel configuration hash was
unchanged from the successful serial reapplication. Combined with the separately
verified runtime, Rules/index release and reused email evidence above, these live
observations complete #876's activation verification without another deployment,
configuration apply, provider call, replay, test email or operator-initiated deletion.
