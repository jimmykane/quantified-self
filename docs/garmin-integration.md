# Garmin Health Integration

This document is the source of truth for Garmin Health API 1.2.4 ingestion introduced by issue #613. Existing Garmin activity, route, Course Import, and Sleep history behavior remains in place.

## Scope

The production Garmin Health adapter uses Garmin Ping/Pull delivery and the shared Sleep & Health queue. One canonical public function accepts Sleep plus the ten supported Health summary families:

| Garmin family | Unified Health data |
| --- | --- |
| `dailies` | steps, wheelchair pushes and distances, floors, active/moderate/vigorous time, active/basal energy, heart rate, resting heart rate, stress summaries and durations, Garmin Body Battery change, 15-second heart-rate samples |
| `stressDetails` | three-minute stress samples and states, Garmin Body Battery samples/feedback/activity impacts |
| `hrv` | overnight RMSSD average, five-minute high, and five-minute samples |
| `userMetrics` | running/cycling VO2 max and fitness age, including algorithm qualifiers when supplied |
| `bodyComps` | weight, BMI, body fat/water, muscle mass, and bone mass |
| `pulseox` | continuous-average and on-demand SpO2 sample series, retained as distinct source identities |
| `allDayRespiration` | all-day respiration samples |
| `bloodPressures` | systolic, diastolic, and pulse point measurements with source method |
| `skinTemp` | average skin-temperature deviation for the sleep interval |
| `healthSnapshot` | snapshot heart rate, respiration, stress, SpO2, RMSSD HRV, and SDRR HRV aggregates/samples |

Garmin Body Battery is retained as provider-native because the provider score is not asserted to be interchangeable with another provider's energy/recovery score. Missing fields remain missing. Sleep continues to use the normalized `sleepSessions` model; the adapter does not copy Sleep sessions into unified Health records.

`epochs`, Women's Health, and enhanced beat-to-beat data are outside this phase. Epochs are tracked in issue #622 and Women's Health in issue #621. This phase does not add a new MCP, Training, or Health Hub surface.


## Nightly HRV in Sleep and reports

Garmin's `hrv.lastNightAvg` is stored as canonical overnight RMSSD in Health; the Sleep payload does not carry it.
Dashboard, Training readiness/recovery, and MCP Sleep/report reads now resolve that separate summary through
`shared/nightly-hrv.ts`, matching the same owner/account, calendar night, and overlapping sleep interval. Existing
Health and Sleep history needs no reimport or persistent copy. Native Sleep HRV from other providers remains preferred.
The five-minute high, samples, and Health Snapshot values cannot supply this nightly HRV average.

For missing Garmin sleep HR, `shared/nightly-heart-rate.ts` calculates a time-weighted average and the lowest recorded
representative HR value from existing Daily 15-second samples within the recorded main-sleep window. These are
**Calculated by QS**, not Garmin-reported Sleep aggregates or a reproduction of Garmin Connect. Exact owner and opaque
account matching, current parent/chunk revisions, at least 90% temporal coverage and no gap over five minutes are
required. Native Sleep HR wins independently for each field. The calculation does not fill gaps, use a reading after
sleep ends, substitute daily/resting/7-day HR, merge accounts or rewrite Sleep. Existing history needs no reimport.
Read-time windows are at most 93 provider dates, one date per existing bounded Health query, with a cumulative
512-chunk, 550,000-point and 16-MiB result budget. Only dates adjoining eligible missing nights are queried; empty
dates between isolated nights are skipped. App HRV and HR sample listeners run independently, so updates do not restart
the other source's read. Backend reads have at most four windows in flight. Failed or
incomplete optional app reads retain native Sleep evidence. See [Readiness today](training-workspace.md#readiness-today)
for current/history refresh and the deliberate MCP exposure boundary. MCP requires Health permission
in addition to the existing Sleep grant for this supplement. See the shared
[provider integration contract](provider-integration-guide.md#nightly-hrv-across-sleep-and-health).
## Delivery and trust boundary

- Configure Garmin for **Ping/Pull**. Garmin callbacks use a dedicated shared credential in the exact `/<secret>/API`
  suffix of each function URL, checked before payload inspection, account lookup, queue work, or lifecycle changes.
  This is credential possession, not a Garmin body signature. The separate OAuth-authenticated pull remains the
  authority for Health data. The public `garmin-client-id` header is not authentication.
- `receiveGarminAPIHealthData` is the sole Sleep and Health summary endpoint. Garmin deregistration and user-permission endpoints remain separate.
- The handler accepts at most 10 MiB, validates exact Garmin HTTPS callback hosts and mapped family paths (including `pulseOx` and `respiration` REST aliases), validates one bounded pull token and an upload window of at most 24 hours, deduplicates exact descriptors, and resolves unique provider accounts with bounded batched lookups. Before returning `200`, it stores at most 250 callbacks and 700 KiB per UID-scoped live batch row. A retryable Firestore trigger immediately dispatches each newly created or replacement batch revision outside the acknowledgement path. Retry-state writes for the same revision do not create a new task, so the existing Cloud Task retains its configured backoff.
- Direct Push summaries, malformed callbacks, unsupported `epochs`, and disabled families are acknowledged and dropped. Only a durable queue-write outage returns `5xx` so Garmin can retry.
- A batch worker immediately dispatches each per-callback child through Cloud Tasks; the scheduled dispatcher remains the recovery path for both trigger and child dispatch failures. Ambiguous provider-account bindings are dropped instead of choosing one Firebase user. The worker follows each Garmin callback with the connected user's OAuth bearer token, a 30-second timeout, a 10 MiB response bound, and a 10,000-summary collection bound.
- Normalized callback writes advance through deletion- and lifecycle-guarded checkpoints every 32 source records. The checkpoint stores only an opaque payload digest, stable receipt time, cursor, and cumulative outcomes. If processing reaches six minutes, the same live callback row moves to a new queue revision and is immediately dispatched; the scheduled dispatcher remains the recovery path if that enqueue fails. The next worker refetches the callback and resumes only when its normalized digest matches, otherwise it safely restarts from the beginning. The final partial batch is intentionally not checkpointed, so a crash can replay at most 32 idempotent replacements without falsely completing the callback.
- A terminally invalid callback response records `healthSyncState/GarminAPI` as failed through the current credential and connection lifecycle fence before the exact queue revision moves to the DLQ. If that fence is stale, the callback is skipped instead of overwriting a newer connection state.
- Daily `averageStressLevel` validation failures and unsupported Stress Details state codes attach bounded `validation` metadata to the existing WARNING: fixed family/field/reason, zero-based summary index, value type, and the first offending sample offset when applicable. Only finite numeric values with absolute value at most 1,000,000 are included; all other values are omitted with a disposition code. Strings, objects, raw summaries, provider identities, and credentials are never included. A later successful callback may restore `ready` without recovering an earlier failed batch; inspect the failed jobs separately.
- Skin Temperature `durationInSeconds` failures use that same bounded WARNING metadata, distinguishing
  `negative_duration`, `out_of_range`, `not_integer`, `non_finite` and `invalid_type`. The unchanged accepted range
  is an integer from zero through seven days; diagnostic bounds do not relax validation or change DLQ/retry behavior.
  Monitoring coverage is **unchanged**: #830 uses committed queue outcomes, not the extra diagnostic fields;
  no metric labels, alert definitions, frontend/Help or MCP contracts change. Release only `processSleepSyncTask`
  after separate deployment approval.
- Callback URLs contain short-lived pull credentials. Garmin workout, Sleep, and Health failures retain their original `callbackURL` or `garminCallbackURLs` in admin-only failed-job records under the existing 30-day expiry for bounded operator recovery; failure alone does not prove that the URL expired. Successful and skipped live rows still remove them. Keep them out of events, Health records, logs, and safe admin response projections; this retention change adds no logging or projection. Retention does not authorize automatic replay or bypass current account/connection/deletion checks.

Activity Files use the same callback guard, a 10 MiB ingress limit and a 10,000-file bound. Invalid authenticated
deliveries are acknowledged without account lookup or queue work; durable queue failures still return 500.
Before admission and again before token refresh/download, activity URLs must be HTTPS on exactly
`apis.garmin.com`, use the standard HTTPS port, have no userinfo/fragment, and target
`/wellness-api/rest/activityFile` with one nonempty ID and at most one nonempty pull token. Legacy URLs without a
pull token remain supported. The original URL and query encoding are retained, including opaque IDs. Arbitrary
hosts, other Garmin API resources and ambiguous ID/token parameters are rejected. Unsafe stored URLs move to the
existing DLQ without a download; this also covers records queued before the ingress guard was introduced.

Both the first activity download and the GPX-to-FIT fallback refuse redirects, use a 60-second deadline that covers
body reading, and stream-enforce a 128 MiB response bound. This is an explicit QS worker safety limit, not a claimed
Garmin contractual maximum. Files exceeding it move to `GARMIN_ACTIVITY_FILE_TOO_LARGE` for operator review without
repeated identical downloads; normal files retain their original bytes. Review any legitimate oversized file before
changing the limit and worker memory. Fetch failures retain only a fixed error message and status category, never
provider bodies or signed URL text. Parser work limits are a separate concern.

Activity download failures, including HTTP `400`, `429` and `5xx`, consume one application retry per failed
attempt through the shared provider budget/backoff. Both initial and GPX-to-FIT fallback downloads return the
actual guarded retry transition, including exhausted-DLQ or failed writes. HTTP `410`, unsafe callbacks and oversized
responses retain their explicit terminal handling. Only `processWorkoutTask` needs deployment for this correction;
existing failed jobs require a separately authorized replay. Monitoring is **covered/unchanged** by the existing
Garmin retry/failure, committed-DLQ and backlog signals in [recorded-import monitoring](activity-import-monitoring.md).

### Verified re-encoded Suunto hike copies

Only after an activity identity conflict, the shared FIT-copy helper can acknowledge a Garmin FIT as
`cross_provider_duplicate` of an existing Suunto recording. It supports one or two retained Hiking sessions
combined into one incoming Trekking session, with the same file identity/start, at most one second of end/timer
rounding, at most five metres of summary-distance change where declared on both sides, and exact timestamped GPS agreement (at most one
retained GPS point omitted). Distinct, incomplete, GPS-less or ambiguous recordings remain conflicts.

Verification reads one generation-pinned original from the same bucket and owner/event prefix, bounded to 8 MiB;
strict `fit-file-parser` decoding verifies both CRCs. No provider request or Storage read occurs on normal matching.
The final queue-only completion uses the existing deletion guard and atomically rechecks queue identity, parent,
activities, source/provider metadata and Garmin connection/root versions, including the existing history-import
lifecycle guard when present. Source/account changes remain retryable; superseded history follows its existing skip path.
No saved event, original, activity ID, edit, elevation correction, Training control or outbound delivery is rewritten.
Only `processWorkoutTask` needs approved deployment; replay/failed-job removal remain separate operational actions.
Monitoring is **covered/unchanged** by the existing committed skip and worker-attempt signals; no new resource or label.
The existing Help and already-imported outcome remain applicable; no frontend or MCP contract change is needed.

### Verified TCX copies of Suunto walks

After a Garmin activity identity conflict, the same verifier can recognize one Garmin Running TCX lap as a copy of
one saved Suunto Walking FIT session. It requires the already selected event and one generation-pinned original.
Both files must share the same start, complete ordered sample timestamps, varying identical heart rate, and closely
aligned GPS. The verifier allows one second of timer and end-time difference and up to 2% aggregate distance drift.
It requires at least 120 points, limits GPS deviation to 20 metres per point, and requires at least half the points
to agree within 0.1 metres. A same-start recording with insufficient evidence follows the existing conflict path.

A confirmed match commits `cross_provider_duplicate` and the latest reason shown in **Connections → Garmin** in one
transaction. The user sees the activity time and why QS kept the saved Suunto workout. Only the existing owner-readable
Garmin connection document receives the reason and time. The verifier reuses the event, activity, deletion, queue and
provider lifecycle checks, and reads one bounded original only for a conflict candidate. Ordinary imports add no
reads or writes. The saved source, activities, edits, Training controls and outbound sends are untouched.
Monitoring is **covered/unchanged** under the existing committed `skipped` and `dead_lettered` outcomes. Release
`processWorkoutTask` and the frontend after separate approval. No MCP or Training contract is affected.

### Health worker diagnostics

Daily heart-rate normalization keeps the inclusive sample interval from zero through the declared
`durationInSeconds`. Garmin can return later heart-rate offsets alongside otherwise valid daily data. After
validating the complete raw map, its sample count, offset syntax and numeric values, the mapper discards only
those later points and imports the remaining samples and scalar metrics. It does not extend the source interval,
clamp timestamps, fill gaps or reinterpret other summary families. Retained sample counts drive coverage; a
summary with no retained samples can still import its scalar metrics. Invalid sample values/shapes and input
limits retain their existing terminal validation behavior, including when the invalid value has a later offset.

`[HealthSync][Garmin] Discarded out-of-interval Daily heart-rate samples.` emits at most one WARNING per successfully
mapped callback. Its fixed `summaryType`, `field` and `reason` plus `affectedSummaryCount` and
`discardedSampleCount` contain no health values, dates, identifiers, raw offsets, payloads or credentials. Counts
are bounded by the existing 10,000-summary and 20,000-sample-per-summary caps. Logging failure cannot turn
successful mapping into a retry. Diagnostics and discarded points do not enter normalized records, revision
digests or checkpoints; a later interval expansion that admits new samples changes the content digest normally.

Monitoring coverage is **unchanged** after reviewing `tools/health-sleep-monitoring/definitions.mjs` and the
[Health/Sleep runbook](sleep-sync-operations.md#cloud-monitoring-830): the existing Garmin `sleep_sync` worker,
committed completion/retry/DLQ outcomes, actionable backlog and missing/unknown observations remain authoritative.
The normalization WARNING is an operator diagnostic, not a new failure metric or evidence of committed ingestion.
Malformed records still use the guarded failed-state/DLQ path. No queue, schedule, retry, lease, lifecycle, metric,
dashboard or alert-policy change is required. Existing Help coverage/gap guidance remains accurate; Health/MCP
metric semantics, schemas and consent are unchanged. Release only `processSleepSyncTask` after separate approval;
reverting that Function revision restores strict whole-summary rejection. Existing failed jobs are not replayed
or rewritten by deployment and require separately authorized, lifecycle-checked recovery.

Health worker ERROR diagnostics distinguish token refresh, legacy identity lookup, callback request/mapping,
Health writes, checkpoints and sync-state writes using `failureStage`. Only typed request errors can report a validated
`providerStatusCode`; internal failures retain allowlisted RPC/transport codes instead. Correlate by `queueItemId`
and platform trace, never by credentials or provider data. The separate failure-state write ERROR uses
`failureStage="failure_state_write"` and cannot replace the original failure or bypass its existing retry accounting.
These are logging-only changes; deploy only `processSleepSyncTask` after separate approval. #830 monitoring is unchanged.

The shared Health classifier retains allowlisted SDK error names, canonical numeric or named RPC codes, and
allowlisted transport codes from the error or its immediate cause. A busy or superseded refresh is identified as
`expected_contention` at `token_refresh`, without misreporting its local 503 as an upstream HTTP response.
Unknown names/codes remain opaque. Messages, stacks, raw causes, provider bodies, callback URLs and credentials
are never copied. Existing ERROR severity, retry accounting and lifecycle decisions are unchanged. Monitoring
coverage remains **unchanged**: #830 selects its existing worker/committed-transition events, not these diagnostic
fields. Existing Help and MCP contracts need no changes; this adds no provider calls or database reads/writes.

## Temporary webhook URL probe

`garminWebhookProbe` was a temporary public Gen 2 endpoint for checking Garmin's URL transport. It discarded
payloads, acknowledged POSTs with `200`, and logged only boolean marker/header facts. Its successful transport test
established path preservation, while the portal removed query parameters; it did not prove sender authentication or
production ingestion. PR #800 removes the probe source, export, isolated loader and probe-only tests/checks.

Source removal or deployment of only the four callback receivers does not delete the existing cloud Function.
Retire the deployed probe after the [production cutover](#production-configuration):

1. Check saved endpoint URLs in every Garmin app used for this test, including evaluation and On Hold entries.
   Replace probe URLs intended for ingestion with their correct protected receiver. Do not leave a payload-discarding
   probe configured as an ingestion endpoint.
2. Verify protected POST delivery and actual Health/activity processing on the real receivers; a probe `200` is not
   ingestion evidence. Deploy and verify the four strict cleanup receivers before removing the live probe.
3. With separate explicit approval for this exact deletion, remove only `garminWebhookProbe` in `europe-west2` from
   project `quantified-self-io`:

```bash
firebase functions:delete garminWebhookProbe --region europe-west2 --project quantified-self-io
```

4. Confirm the Function is absent from the deployed inventory and protected ingestion remains healthy. Do not delete
   any other Function, queue, secret or provider data. Do not redeploy the probe as a rollback step.

Preparing or merging #800 performs no cloud deletion. The existing product Help remains accurate: this operator-only
retirement changes no supported integration, user flow, OAuth permission, entitlement or MCP surface.

## Identity and lifecycle

New OAuth callbacks pin the Garmin provider user ID in server-owned service metadata. A retryable backend projection copies only the connected account identity, connection time, and bounded permission names/timestamp to the owner-readable service metadata used by the connection and route-permission UI; credentials and lifecycle generations never enter that projection. The production projection backfill completed and converged in September 2026. The frontend reads connection accounts exclusively from service metadata, an explicit empty projection is authoritative, and Firestore Rules deny every browser read and write against the Garmin token root and descendants.

Queue admission resolves the callback account to a token owned by the Firebase user, captures the token credential generation, current token-root OAuth generation, and connection generation, and atomically checks those documents with the queue write. The worker rechecks the same lifecycle before provider I/O, after token refresh, after the callback, and inside every normalized Health/state write. A disconnect or reconnect therefore prevents in-flight work from adopting a different account lifecycle.

Legacy active connections without a pinned provider ID or generation fields remain supported. Before following a Health callback for such a connection, the worker calls Garmin's authenticated user-ID endpoint and requires the returned account to match the ping. A normal reconnect pins the identity for future work; no bulk credential migration or mandatory reconnect is required.

Disconnecting Garmin stops future imports and retains imported Sleep and Health history. Recursive account deletion removes the user-scoped Health records, sample chunks, sync state, Sleep sessions, and queue work. Queue and lifecycle writes recheck the deletion guard so delayed work cannot recreate user data.

Recorded-activity jobs with a saved Firebase owner look up credentials only beneath that owner; they never adopt
another owner's connection to the same Garmin account. If no matching credential exists, a cleared connection
lifecycle with a nonempty generation and an explicit, revisioned empty `connectionAccounts` projection confirms
disconnect completion. The worker then commits `processed=true`, `resultStatus=skipped` and
`skippedReason=service_disconnected`, removes the callback URL, and logs INFO with the opaque queue ID. Completion
rechecks user deletion and the original queue identity transactionally; removed, completed or replaced rows are not
written. The guard also compares the captured download credentials, callback URL, file type and start timestamp:
duplicate Garmin webhooks can refresh those fields without changing the creation time or queue revision.
If only that payload changed, the current attempt fails retryably so Cloud Tasks rereads it; acknowledging the
still-dispatched row would otherwise leave it unprocessed outside the dispatcher's undispatched-only query.
Unknown/legacy metadata and connected, reconnect-required or disconnect-pending states retain the existing
`NO_TOKEN_FOUND` warning/DLQ behavior. Firestore failures remain retryable. Closed skips do not reopen on reconnect;
this classification does not replay or delete historical failed jobs. It uses existing import-skip monitoring and
requires no new index, metric, frontend or MCP change. An approved rollout needs only `processWorkoutTask`;
the scheduled `parseGarminAPIActivityQueue` dispatcher and all Function runtime options remain unchanged.

## Revision and replacement rules

The callback `uploadEndTimeInSeconds` is the ordered revision watermark. Source identities use the stable provider interval, calendar date, or measurement timestamp rather than `summaryId`, because Garmin can update a record with a new summary ID. Recognized normalized content alone is hashed into the revision token, so replacing only the summary ID remains unchanged. Fractional provider timestamps are rounded to the Health model's millisecond precision. A higher identical delivery advances the maximum-observed watermark; a later distinct but older delivery is stale and cannot overwrite it.

Garmin Health Snapshot epoch maps use an inclusive final endpoint: when the documented final sample is one second beyond `durationInSeconds`, the normalized source-record end and coverage extend to that epoch. Stress Details keeps Body Battery activity `eventStartTimeInSeconds` as a bounded signed provider value rather than interpreting negative values as invalid Unix timestamps. Provider event arrays remain input-bounded, and emitted event metrics are deterministically capped to the unified Health record's 128-metric budget; the last retained event records the provider count when truncation occurs.

Stress Details accepts numeric zero samples (the API 1.2.4 table describes rest as below 26), separately from its documented negative measurement-state codes. Garmin also emits daily `averageStressLevel: -2`, although the daily field description only documents -1 as unavailable. Preserve -2 as a native-only `stress_state` with `daily_average_availability`; do not treat it as a negative stress score or infer the Stress Details meaning of large motion for a daily average. The existing -1/0 daily availability behavior remains unchanged. Other out-of-range daily values and unsupported fractional negative sample codes still fail validation. A mapper fix alone does not recover already-dead-lettered callbacks. A retained callback may support separately authorized, lifecycle-checked recovery while its pull credentials remain valid; legacy failed jobs with removed credentials or expired URLs require a bounded Summary Resender delivery. Verify actual ingestion before considering the failure recovered.

## Availability and history

Recorded-activity history uses a fixed automatic-send cutoff. Before requesting Garmin, the existing guarded lease
transaction monotonically advances `users/{uid}/meta/GarminAPI.activitySyncCutoffMs` to the coordinator's original
admission time, or the legacy request's start time. Later windows/retries cannot move that run's cutoff forward.
Activity-file ingress reads it once per distinct Garmin user in a callback batch and stamps newly created queue rows
with `suppressAutomaticActivitySync: true` for earlier recording times, including missing/invalid recording timestamps
while a cutoff is active. Duplicate callbacks preserve their first queue decision. The workout worker imports normally
but omits automatic outbound admission for suppressed rows; explicit saved sends remain independent. A delayed ordinary
workout before the cutoff also needs an explicit send. Existing queue rows, already admitted outbound deliveries and
retries retain their decisions; Sleep/Health requests do not advance the cutoff. This is a sending policy, not proof of
provider history origin. No old-request reconstruction or migration is performed. Release needs separate approval for
`backfillGarminAPIActivities`, `processConnectionHistoryTask`, `insertGarminAPIActivityFileToQueue` and
`processWorkoutTask`, with Help in a separate frontend release. Monitoring remains **covered/unchanged** under #829,
#832 and #847: suppressed fan-out is a successful inbound import, not a delivery failure or a skipped import.

Garmin Health is available to every valid connected Garmin account while the independent operational switch in `functions/src/garmin/health-flags.ts` is enabled. There is no Garmin Health UID allowlist. Sleep remains governed by the existing Sleep provider/user controls.

Garmin activity history remains a separate user-selected flow. Its picker defaults to the latest two calendar years through today; users can expand the selection up to the available rolling five-year limit or choose a shorter range before submitting. Updated clients send `background: true` to `backfillGarminAPIActivities`. For a versioned connection, it atomically admits an activity-only coordinator run and returns its safe progress without contacting Garmin. The existing adapter submits one bounded 30-day window per step, respects a stricter provider-reported minimum and resumes a failed window using the existing retry policy. The first successful/already-requested window records the fixed 30-day cooldown anchored to run admission; activity counts never determine Garmin's cooldown. Final **History requested** confirms submission, not that callbacks or activities arrived. The exact selected dates remain in the coordinator projection. Omitted/false `background` and unversioned connections retain the legacy synchronous implementation, 89-day batching and void response.

Explicit manual activity requests now store `activityHistoryRestoration` alongside the existing lease, before provider I/O.
It binds the selected/requested windows to one request ID, provider account, current connection generation and OAuth-root
credential generation. Coordinator windows reuse the actual run ID and accumulate their requested range; older foreground
clients use their existing server-generated lease ID without inventing a coordinator run. A current versioned connection
is required for this additional restoration permission. Automatic connection history grants no new permission.

Activity callbacks reuse their existing metadata lookup. Matching completed successes or verified cross-provider copy skips
can reopen once per request, using the existing queue revision and canonical writer. Retained workouts keep their activity
IDs and edits; deleted workouts can be restored from the new export. Pending work/retries, authorization/echo/uncertain skips,
unowned/other-owner receipts and active worker leases stay protected. The replacement transaction rechecks the exact current
request, account, connection, OAuth root and deletion guard; failures remain retryable. Restored work is excluded from
automatic forwarding and new-activity notifications. New callbacks within that permission carry the same revision so their
later redelivery cannot reopen a newly completed row. Existing coordinator lifecycle guards apply to linked workers.
New recordings keep their existing notification and forwarding classification; the request ID on their queue row only
prevents that same manual request from reopening them after completion.

This is bounded permission to refetch a selected range, not exact callback-origin detection: a delayed ordinary recording
can match the same range. Existing conservative notification cutoffs and **History requested** semantics remain intact.
Garmin must still deliver the file; `409`/request acceptance does not prove redelivery. No existing jobs are bulk reset or replayed.
The marker shares the existing metadata write; manual windows add one OAuth-root read, and matching duplicate callbacks add
bounded queue/authority transaction reads. Reopened recordings incur normal download, parsing and persistence work.
Garmin dispatch markers and changed duplicate callback URLs now also read the exact queue revision before updating it,
including legacy rows, so a stale dispatcher cannot strand a restored row. These checks add bounded queue-document reads.
There is no saved-workout query, new scanner, scheduler, collection, index, secret or TTL policy. The marker stays under
existing user cleanup, and a connection-generation change invalidates it.

Restoration release order, after separate approval: deploy `processWorkoutTask` and `parseGarminAPIActivityQueue` first
(worker and dispatcher revision fences), then `insertGarminAPIActivityFileToQueue`, then `processConnectionHistoryTask`
and `backfillGarminAPIActivities`.
For rollback, first restore the previous ingress revision to stop new restorations; retain worker revision fencing while
accepted work drains. Other providers and the existing Garmin dispatch schedule are unchanged. Monitoring is
**covered/unchanged** under #829/#847: committed outcomes and task attempts retain their existing meanings. Existing Help
already describes asynchronous manual imports; no frontend, MCP/Assistant or Training contract change is required.

After build/verification and explicit deployment approval, run from the repository root using the pinned Firebase CLI:

```bash
npm run firebase -- deploy --only functions:processWorkoutTask,functions:parseGarminAPIActivityQueue --project quantified-self-io
npm run firebase -- deploy --only functions:insertGarminAPIActivityFileToQueue --project quantified-self-io
npm run firebase -- deploy --only functions:processConnectionHistoryTask,functions:backfillGarminAPIActivities --project quantified-self-io
```

The activity-history dialog honors both the existing server-owned `historyImportLeaseExpiresAt` and any active coordinator projection, including automatic imports. An optimistic admission receipt survives reopening and is discarded when the connection generation changes. Background acceptance does not emit the legacy scan-result event or overwrite live cooldown metadata. **Requesting Garmin history** changes to **History requested** only after submission finishes; the form explains that Garmin sends available records separately and request acceptance does not confirm delivery. Finished failures link to the existing Connections retry controls. Closing the dialog does not cancel accepted server work. Metadata is a UI hint, and the callable transaction remains authoritative. Garmin `functions/already-exists` (or `already-exists`) is a normal wait status without a false success, error haptic or frontend Sentry report. Permission, service and unexpected failures remain logged, including after teardown; closed dialogs receive no late feedback. This status is separate from Sleep/Health history progress.

Release the compatible `backfillGarminAPIActivities` backend before the frontend. No new function, queue, scheduler, secret, Rules, index or migration is required. Existing connection-history (#847) and recorded-import (#829) monitoring already covers Garmin requests, retries, terminal outcomes and downstream ingestion with fixed `garmin` labels; coverage is **covered/unchanged**. MCP/Assistant and Training contracts are unaffected. Verify concurrent admission and aborted/deleted-account transactions in the emulator, fixed cooldown with missing/zero activity counts, legacy responses, bounded-window retry and requested completion, reopened dialogs and connection changes. Rollback the frontend to stop new opt-in requests while leaving the coordinator in place to drain accepted runs. Deployment requires separate approval.

`backfillGarminAPIHealth` is the user-facing Garmin history callable. It requests the existing Sleep history and creates one durable `garmin_health_backfill` cursor spanning all ten supported Health families for every eligible connected Pro user while Garmin Health is enabled. The UI checks the server-owned operational switch before presenting the action and reports the scope returned by the callable. If the emergency switch is disabled, Sleep-only history remains available.

Sleep minimum-start recovery allows at most three provider attempts per window. Garmin's reported cutoff can move while requests and state writes are in flight, so an overlapping retry rounds the minimum upward to a whole second and adds up to 30 seconds of headroom, capped to preserve a non-empty whole-second request window. Windows entirely before the provider minimum are skipped without the extra headroom. The adjusted start is remembered for the same provider account; it is not a fixed, app-wide history-retention limit. Normal cutoff adjustments and unavailable-window skips log at INFO with the fixed Sleep family, status, attempt and requested/provider-minimum/next timestamps, never raw provider errors, account identifiers or credentials. An unreadable minimum or exhausted three-attempt recovery still logs WARNING; exhaustion still fails the callable and clears its cooldown. Health work is queued only after Sleep request submission succeeds. Monitoring coverage is unchanged: the existing Health/Sleep worker outcomes, durable retry and terminal signals remain authoritative.

Sleep and Health use the shared provider policy to request up to the latest rolling five calendar years, with leap-day clamping in UTC and whole-second upward rounding at admission. Five years is our requested maximum, not a guarantee of Garmin account entitlement or data availability; stricter provider-reported cutoffs still win. The Health cursor advances one inclusive window of at most 90 days at a time. A dedicated Cloud Tasks worker runs with one concurrent dispatch, at most one dispatch per second, a matching 30-minute worker timeout and HTTP task deadline, and at least 1.5 seconds between Garmin calls. Scheduled recovery scans this task class independently from regular Sleep work so capacity pressure in either Cloud Tasks queue cannot starve the other. Every successful 2xx response advances the cursor, `409` is treated as an already-requested window, and Garmin's documented `400` minimum-start response clips only the affected family. Network errors, `429`, and `5xx` retry from the durable cursor; authorization, permission, and other permanent `4xx` responses fail closed without exposing provider response bodies. Before every provider call, the worker re-reads the exact token and performs an expiry-aware refresh while remaining pinned to the backfill's original OAuth and connection generations. Queue revision, deletion, provider identity, connection generation, and the operational switch are also rechecked immediately before every provider call and again when progress is committed. Disabling Garmin Health marks matching live backfill progress `skipped` without affecting Sleep. Every terminal DLQ path, including invalid ranges/requests, authorization failures, and exhausted transient retries, marks the matching progress state `failed` in the same transaction as the exact queue-revision move so newer progress cannot be overwritten.

Health minimum-start clipping independently adds up to 30 seconds of headroom after rounding upward, capped at the inclusive range end so the final valid second is preserved. Three consecutive minimum-start failures in the same family per invocation persist the adjusted cursor and yield to the existing queue retry/exhaustion path instead of looping until the 30-minute deadline. Cutoff-only updates preserve the durable retry count, even when they credit older, unavailable windows; accepted/already-requested windows or advancing past an entirely unavailable family reset it. Normal cutoff adjustments log at INFO with the queue ID, fixed summary-family name, requested/provider-minimum/next timestamps, recovery attempt, outcome, and window counters. Reaching the recovery limit logs WARNING with the actual queue transition result; terminal exhaustion uses the existing failed-progress/DLQ path. Completion logs at INFO and means backfill request processing finished, not that Garmin callbacks have all been ingested. Never infer healthy progress from a fresh `updatedAtMs`, `running` status, or zero retry count alone: verify that completed-window/family counters advance. No provider response body, callback URL, or credential belongs in this telemetry.

Connection-history Health children remember parsed `400` minimum-start responses privately on their existing import run,
separately for each Health family. Later children can advance an entire remaining family range without a provider call
only when its inclusive end precedes a confirmed minimum observed less than one hour ago. Observation time is captured
at the provider response and retained through transaction retries; delayed older observations cannot overwrite newer
evidence. Equal-time observations prefer the earlier cutoff to request more history. Ranges touching or crossing
that minimum retain the existing provider request and clipping path; the cache adds no boundary headroom. Evidence and
cursor progress commit together under the existing queue revision and connection/deletion/Pro guards. Reuse rechecks the
current run evidence in that transaction, does not renew its age, and cannot cross runs, accounts or credential/connection
generations. Each cutoff also binds the permission list and Garmin permission-change timestamp seen before its provider
request, stored as a private hash. Changed grants/events invalidate reuse even when OAuth generations stay the same;
an in-flight permission change prevents publishing that request's cutoff. The existing transactional token read checks
permission revocation without adding database reads. Missing, invalid, expired or legacy evidence falls back to normal requests. Coordinator checkpoints preserve
child discoveries without changing task revisions or public progress projections. The existing completion log adds
`unavailableFamiliesReused` beside actual `requestCount`; completion still means request processing, not callback ingestion.
A deterministic 61-child, ten-family replay reduces 620 calls to 40 and pacing from 838.5 to 55.5 seconds with identical
accepted windows. This models stable provider cutoffs; actual savings depend on availability, run duration and retries.

Sleep and Health share the existing 30-day Garmin history cooldown, but their ranges are independent: a provider-discovered Sleep minimum does not shorten another Health family's range. The callable reports `sleepQueued` and `healthQueued` separately while retaining `queued` as the number of Sleep date-range requests. Garmin Summary Resender remains an operational recovery option for a deliberately bounded family/range after live delivery is healthy; it is not the normal user history flow, and no local credential migration script is required.

## Permission visibility and management

Connections → Garmin shows compact permission rows from the existing backend-owned connection-account projection.
Each account keeps its own grants: `Granted`, `Not granted` for an explicitly absent grant, or `Not reported` when the
saved permissions array is missing/malformed. The view includes the five supported permission families and extra
provider-reported scope names without implying QS feature availability. `MCT_EXPORT` remains deferred under #621:
it is excluded from the catalog and display, even when an existing account reports that grant. It is not required by QS.
The OAuth adapter still sends the generic `PARTNER_WRITE PARTNER_READ CONNECT_READ CONNECT_WRITE` scopes, not the
permission catalog; this display/catalog change does not alter Garmin-hosted consent or remove saved grants.
The view never reads OAuth documents or writes grants.
User-facing labels, help and delivery errors call `WORKOUT_IMPORT` **Training**, matching Garmin's permission name;
the API identifier and authorization checks remain unchanged.
Unknown legacy permissions do not hide the known account behind a permanent loading message.
History and route-upload tools also distinguish unknown permissions from an active load, and direct users to Garmin
permission management or support when details remain unavailable. Their checks use the same trimmed grant names as the displayed rows;
malformed arrays remain unknown. Pro prompts are focusable Material buttons with a single selection haptic.

**Manage in Garmin** opens Garmin Connect's account/Connected Apps management; choose Quantified Self and manage the
permissions Garmin exposes there. Healthy connections have no **Reconnect** or reauthorization upsell action, even
when individual grants are missing or unreported. **Reconnect** is reserved for reconnect-required and manual-review
disconnect recovery; disconnected users retain **Connect**. Permission callbacks update the saved grants automatically.
Viewing grants and opening Garmin's management UI do not require Pro. A pending OAuth start disables Disconnect and
other connection actions; disconnect-pending still blocks ordinary reconnect. Loading a new account hides the prior
permission snapshot. Permission callbacks and successful OAuth continue to update the safe projection; there is no
new callable, live polling, browser token access, or frontend grant mutation. Backend delivery readiness/consent checks
remain authoritative. Garmin's [account preferences guidance](https://support.garmin.com/en-SG/?faq=JwIU2Sofyy6ThtzhH8ENX6)
describes connected-app management.

Shared connection UI results are pinned to the originating user and view lifetime. Switching accounts/signing out
clears prior connection details immediately, and pending OAuth redirects/callbacks or disconnect results cannot update
a replacement view. Disconnect confirmation is locked against duplicate actions, dismissed on account change/teardown,
and rechecked before dispatch. Server-side connection authority and operations already in flight remain unchanged.
OAuth-start and disconnect dispatch/retries also check the original Firebase auth user after App Check waits, stopping
unsent work when the account or view changes instead of letting a delayed retry use a replacement account.

## Refined route sport profiles

The manual route picker accepts GPX routes/tracks and FIT courses; recorded workout FITs belong in activity upload.
`importRouteToGarminAPI` rejects invalid inputs before delivery and emits the fixed, privacy-safe
`[importRouteToGarminAPI] File rejected.` diagnostic described in the
[provider guide](provider-integration-guide.md#failed-file-debug-captures). The existing response and validation
remain unchanged; no queue, retry, provider request or monitoring configuration changes are introduced.

The course uploader uses existing Garmin profiles for the separately approved expanded sport names: BMX and
LES MILLS RPM / SPRINT / THE TRIP use `ROAD_CYCLING`; Obstacle Racing uses `RUNNING`; Vertical Running uses
`TRAIL_RUNNING`. Enduro MTB and E-Enduro MTB retain `MOUNTAIN_BIKING`. These are course metadata aliases, separate
from Training Workout mappings. QS retains each source route sport and original file. Course Import permission,
account/revision guards, route identity, retry and lifecycle rules stay unchanged. The existing Garmin route delivery
worker/outcome labels cover these sends, so monitoring coverage is unchanged. Exact overrides run before substring
checks: Motorcycling, Motorcycle Enduro, Hard Enduro, Ski Mountaineering, Offroad Duathlon and Offroad Triathlon
use `OTHER`; Mountaineering uses `HIKING`. Enduro MTB and E-Enduro MTB keep `MOUNTAIN_BIKING`. No provider
profile is inferred from the cycling, enduro, mountain or road fragments in those unrelated canonical names.

## Training-planning proof boundary

The ignored local Garmin Training API V2 version 1.0 partner contract is available for development, but it is never
committed. `shared/planned-workout-providers.ts` and the pure serializer under
`functions/src/training-plans/providers/` record redacted running/cycling, pool-swim, native-strength and disclosed
Generic fallback fixtures. Fixture coverage alone is not live provider or device evidence.
Workout content and date-only Workout Schedule payloads are deliberately separate because Garmin assigns and manages
their lifecycles independently. The proof covers fixed repeats, time/distance/manual steps, and absolute
heart-rate/power/speed/pace/cadence ranges.
Yoga, Pilates and Cardio Training additionally use the native `YOGA`, `PILATES` and `CARDIO_TRAINING` values in the
partner contract. Their canonical prescriptions remain unchanged, with no inferred pose/exercise identifiers. Local
serializer and MCP tests establish these mappings; account-side and device behavior have not been newly tested.

Training API V2 accepts only broad `RUNNING` and `CYCLING` values for supported running/cycling planned workouts and does
not define a sub-sport field. The adapter keeps the authored QS sport unchanged and maps Trail Running, Treadmill, Indoor Running and
Virtual Running to `RUNNING`, then Mountain Biking, Indoor Cycling, Virtual Cycling, E-Biking, Hand Cycle, Velomobile,
Enduro MTB and Downhill Cycling to `CYCLING`. These are explicit QS Training profiles; it does not infer a family for
unrelated Sports Lib activity types. Running and Cycling remain exact; every subtype fold is a visible degradation that
requires approval because Garmin does not receive the exact profile.
Cycling-family folds retain the existing cycling-only secondary-target rule and device-support warning.
The #733 extension maps pool Swimming exactly to `LAP_SWIMMING` with optional explicit pool length and
target-free swim steps. Its synthetic fixture covers a 25 m pool and four 25 m repetitions with final-rest skipping;
an owner-account cloud test on 23 September 2026 also completed create, edit, date move, positive retained-record checks
and Stop/withdrawal without retries. Later #733 evidence includes owner-confirmed Garmin Connect and watch visibility
for the 25 m standalone workout; cloud acceptance alone is never watch receipt or completed-activity correlation.
Unspecified pool size is contract-valid but may not work on older devices. Completed #734 covers the additive MCP
pool-length contract. Swim targets remain unsupported. Walking, Hiking, Rowing, Indoor Rowing and Open Water Swimming
use the disclosed `GENERIC` fallback, not native sport profiles; QS preserves the authored sport and requires mapping
approval. The owner accepted the remaining Generic/device and target/manual/relative/secondary-target matrix in #655
on 2 October. This records owner sign-off, not newly executed individual device observations.

Native Strength delivery for the verified exercise-name allowlist is complete in #782: deployed cloud
create/update/reschedule/withdrawal and owner-confirmed Garmin Connect/watch checks. Reps or timed sets, load and rest
are preserved for supported names; QS does not guess exercise equipment. These results do not establish support for
every exercise or device, native tracking for Generic fallback sports, or a completed Strength activity.

Garmin planned-workout delivery is available to eligible connected Pro users through the app's explicit Send/plan
consent flow; see the [public delivery boundary](training-workspace.md#garmin-public-delivery-boundary). There is no
per-UID allowlist. Public admission does not bypass Pro, current connection generations or `WORKOUT_IMPORT`; older
connections must reconnect. It does not prove behavior on every compatible device or activity profile.
Relative targets require explicit degradation approval because
the provider percentage fields do not transmit Quantified Self's stored reference snapshot. Secondary targets are
rejected outside cycling and remain device-dependent for cycling. The #647 adapter now has synthetic HTTP and real
Firestore worker tests for separate CRUD, Long IDs, partial recovery, permission repair, reconnect and deletion races.
It reuses existing Garmin OAuth refresh/connection authority and binds existing OAuth secrets only to the Training task
worker. Missing `WORKOUT_IMPORT` requires reconnect; it never grants permission from a browser-supplied account.
The private ledger retains workout, schedule and workout-owner IDs independently of authored documents. The documented
first-create endpoint has no idempotency key or external-ID lookup, so an unknown first-create outcome stays blocked for
attention rather than being posted again. Provider responses and credentials never enter browser status or diagnostics.
Past/completed copies remain protected, and provider-held copies may remain after disconnect/account deletion.

The detailed implementation and production-verification checklist lives in the
[Training source of truth](training-workspace.md#garmin-workoutcalendar-adapter-647). Completed request/response,
schedule-list/404 and device evidence are retained in completed #645/#647/#733/#782. Schedule-only missing-copy repair
is complete in #703. Missing Workout remains inconclusive under the limit recorded in closed #769; QS does not
automatically recreate it from a 404. Remaining operational monitoring stays in #655, which no longer requires code
rollback work or disabled-by-default staging for the approved live rollout. Availability flags and runtime behavior
are unchanged; COROS remains disabled. The retired #698 issue is not a launch gate.

Completed #651 implements exact-marker completion and duplicate/ambiguity handling. Newly imported Garmin FIT
activities may link only when the workout-file reference resolves unambiguously to a same-account delivered Workout
and the applicable dated Schedule. The first committed activity link wins: another recording of the same workout can
confirm completion without replacing that link. Missing, reused or ambiguous references remain unlinked; fallback/manual
matching and audited unlink/relink are out of scope. This is exact local correlation, not a Garmin completion hook,
watch receipt or proof of prescribed-step execution. Documentation and offline proof authorize no new provider call,
deployment or data deletion.

## Production configuration

Deployment of [#800](https://github.com/jimmykane/quantified-self/pull/800) closes the legacy bare URLs. Update and
verify the Garmin portal URLs first, then deploy the receivers with one plain `GARMINAPI_WEBHOOK_SECRET` value.
There is no cutoff timestamp, JSON configuration or compatibility switch. Code or PR completion alone does not
change production behavior. Existing Garmin OAuth credentials still authorize pulls. Provision the callback secret through the approved
[secret-management workflow](function-secret-management.md#garmin-callback-credential-and-migration) before deploying
the four callback receivers. They retain their existing names, regions and memory. No additional Function is required.

1. Inventory the actual deployed callbacks and saved Garmin URLs. The deployed deregistration name is
   `deauthorizeGarminAPIUsers`; `receiveGarminAPIDeregistration` is its internal handler name, not a separate exported
   deployment. Include any genuinely deployed older aliases in the retirement review instead of assuming an alias
   exists from old documentation.
2. Provision `GARMINAPI_WEBHOOK_SECRET` as exactly 64 lowercase hexadecimal characters, without JSON or whitespace.
   If the value was already stored as JSON, publish the same underlying secret as a plain value through the approved
   secret-version workflow before deployment. Running receivers retain their injected version until redeployed.
   First deploy the initial rollout revision's four receivers and `processWorkoutTask` under separate deployment
   approval. That version accepts protected and exact legacy URLs using the same plain secret, without a timed cutoff,
   while the portal is migrated. Skip this initial deployment only if protected delivery is already supported and
   the activity download protections are already deployed.
3. In Garmin's Endpoint Configuration Tool, update and confirm the saved URL for **every enabled** endpoint ends in
   the correct `/<secret>/API` suffix on its production receiver. Replace stale or temporary probe URLs before
   deploying the cleanup:

   | Garmin endpoint | Production receiver |
   | --- | --- |
   | Sleep and enabled Health Ping families | `receiveGarminAPIHealthData` |
   | Activity Files | `insertGarminAPIActivityFileToQueue` |
   | Deregistrations | `deauthorizeGarminAPIUsers` |
   | User Permissions Change | `receiveGarminAPIUserPermissions` |

   Leave `epochs` and out-of-scope families disabled. The probe discards payloads even when it reports successful
   delivery, so it cannot serve as a production receiver. No query parameter is required;
   the portal removed query parameters in the operator's transport test while preserving the path.
4. Before deploying, verify POST delivery to the updated URLs and normal Health/activity processing with safe
   test-account evidence on the current receivers. A 200 alone does not prove ingestion. Validate lifecycle behavior
   with synthetic tests, or separately approved exact account-side actions; do not disconnect a live account merely
   to test routing. Confirm accepted-route logs show `authenticated: true, legacy: false` for the protected deliveries.
   The initial rollout's bare deliveries show `authenticated: false, legacy: true`; those URLs stay open until cleanup.
5. Separately approve and deploy the four receivers from this revision together. Each updated receiver closes its
   bare URL immediately and authenticates before account/queue work. The activity URL/redirect/download protections
   from #798 remain in `processWorkoutTask`; include that worker if those protections have not yet been deployed.
   Do not redirect old URLs. The removed probe export needs the explicit retirement step below; deploying only these
   four receivers leaves the existing cloud probe active.
6. After deployment, recheck protected delivery and queue/worker/import outcomes. `[GarminWebhook] Accepted callback
   route` reports only `functionName`, `authenticated`, and `legacy`; confirm `authenticated: true, legacy: false`.
   Bare and wrong-secret paths must return 403 without side effects; GET returns 405. Watch for stale deliveries.
7. Retire the deployed `garminWebhookProbe` using the [probe retirement procedure](#temporary-webhook-url-probe),
   after confirming no saved Garmin endpoint still targets it. The PR removes its code; the exact cloud deletion
   requires separate explicit approval and must not remove any other resource.
8. For a connected Pro account with Historical Data Export and Health Export permission, the existing in-app history
   action still reports **Sleep & Health history**. Summary Resender remains bounded operational recovery after the
   protected receiver is healthy.

The initial rollout retains bare-path compatibility until these cleanup receivers are deployed. Preparing or merging
this PR does not change the currently running receivers or retire legacy URLs.

For separately approved maintenance, Garmin's **On Hold** control can retain notifications while a receiver is being
changed. Resume only after the protected receiver is healthy. A rollback must retain callback authentication; reopening
bare URLs restores the reported boundary failure, so do not roll back to the initial compatibility revision.
When rolling back to #798, retain the same plain secret and redeploy
the four receivers through the approved workflow so bare paths remain closed; do not restore its JSON migration format.
Use Summary Resender only for a bounded recovery window.

The application's Help, OAuth scopes, connection UI, entitlements and MCP contracts need no change for this
operator-managed callback migration. No provider calls, cloud configuration, secret values or deployment are performed
by the implementation PR. A leaked path credential can still admit requests;
the shared secret does not provide body integrity, replay prevention or account-wide resource quotas.

Monitor non-2xx responses, `processGarminHealthBackfillTask` depth/state in the admin queue view, `sleepSyncQueue` retry/DLQ counts, `users/{uid}/sleepSyncState/GarminAPI` Health cursor fields, `users/{uid}/healthSyncState/GarminAPI`, and the expected source-record/sample-chunk families. Each accepted or durably failed ingress log includes non-zero per-family counts for received and valid Ping descriptors, direct-summary/Push-shaped descriptors, invalid Ping descriptors, queued work, skipped accounts, disabled families, and received/direct-summary `epochs` descriptors that remain unsupported. These counters contain only fixed summary-family names and integer counts. Do not log or export callback URLs, OAuth credentials, raw payloads, or raw provider account IDs.

## Optional history on connection

Connections offers **Import history from this service**, selected by default for eligible Pro connections and reconnections, with **30 days** selected initially. Users can choose 90 days, 1 year, 2 years, or **Maximum available (up to 5 years)**. The connection option explains that availability varies by data type and Garmin account; this wording does not change requested ranges or impose a fixed Sleep cutoff. Clearing the checkbox connects without starting history. The server accepts a durable run only after successful authorization; users can keep using the app or close the page. Progress and recoverable retries appear on Connections, independently of connection status. Existing cooldowns and permissions apply, and no automatic import continues earlier than the selected boundary.

Garmin requests activities, Sleep and all registered Health families through the existing backfill operations and paced Health cursor. The run snapshots its family inventory and reports **History requested**, explaining that Garmin sends available records separately. Request acceptance is not proof of delivery.

Expanded status separately shows the requested dates and the first retained Garmin Sleep/Health records. Stored dates
can include earlier imports/accounts and do not imply complete coverage or eligible readings for every metric. The
existing saved Sleep minimum is displayed only as **Last reported Garmin Sleep history cutoff**, never as a current-account
guarantee or a minimum for Health families. This read-only presentation changes no provider requests, queue lifecycle,
monitoring or MCP contract; its shared Sleep provider/date index must be released before the frontend. See the
[stored-history contract](connection-history-import.md#requested-range-versus-stored-history).

See [connection history import](connection-history-import.md) for the shared architecture, capability-registration requirements, manual activity admission compatibility and backend-first release order. Independent manual Sleep/Health tools keep their existing contracts.
