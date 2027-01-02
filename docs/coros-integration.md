# COROS Integration

COROS is a Pro-only activity, daily Health and sleep, activity-delivery, and route-delivery integration. Quantified Self imports COROS activity/history data, polls supported daily Health and sleep data, sends retained FIT activities in explicitly configured provider directions, uploads selected FIT activities, and implements direct or saved GPX/FIT route delivery to COROS. Activity upload, activity-sync routes, and route delivery are available production-wide to eligible connected users.

This is the COROS-specific architecture and release record. For shared provider requirements, see the [provider integration implementation guide](provider-integration-guide.md).

## Supported scope

- OAuth 2.0 connection and refresh using the COROS `openId` as the stable provider identity.
- Server-side binding-state verification when a connected account is shown in the Services connection grid.
- One active COROS account per Quantified Self user. New OAuth connects pin the account in safe service metadata. Older unpinned multi-token roots select the most recently refreshed token deterministically and pin it on first server use; a missing pinned token fails closed and requires reconnect.
- Recent COROS activity-history import with the provider's full rolling three-month limit selected by default; users can choose a shorter range before submitting.
- Daily Health and sleep polling plus a user-requested three-month replay in 30-day windows, subject to the existing cooldown. It stores steps, the native COROS calorie value, resting/sleep heart rate, overnight HRV, and bounded detailed HRV/interval-heart-rate samples when supplied. COROS does not supply sleep stages through this integration.
- Direct FIT activity delivery with asynchronous provider status polling.
- Automatic FIT activity delivery from Garmin, Suunto, or Wahoo, plus one-time paged preview/send of retained FIT imports and manual FIT/FIT.gz uploads to COROS through the shared activity-sync queue.
- Existing COROS-to-Suunto and COROS-to-Wahoo automatic/date-range activity routes.
- Direct GPX/FIT route delivery from COROS Services without creating a saved Quantified Self route.
- Saved-route delivery from the Routes row action, selected-row bulk toolbar, and route detail.
- Opt-in automatic and backfill delivery of Suunto routes already saved in Quantified Self to COROS through the shared route-delivery queue.

Every automatic activity and saved-route direction is off by default. Empty rollout allowlists make the corresponding routes available to all eligible Pro users; a user must still connect the required services and explicitly enable each direction. COROS direct/saved route upload and Suunto-to-COROS route delivery reuse the same empty production allowlist in `shared/coros-rollout.ts`; populating it provides a narrow emergency rollback. A date-range or saved-route backfill does not turn on future delivery.

The Connections overview exposes the daily replay as a dedicated **Sleep & daily Health history** card with an **Import history** action, separate from the COROS activity-history card. Both cards open the shared History import tool, where activity ranges and the three-month Sleep/Health replay remain distinct controls.

The tool locks each request immediately and keeps its pending/result state across dialog reopenings in the same app, separately for the current user's COROS activities and Sleep/Health. Sleep/Health stays disabled until its cooldown status is read successfully; failed reads show **Retry status check**. Existing callable cooldown timestamps are shown as normal next-available dates, retained on reopening, without a frontend error report or error haptic. Closing a dispatched request leaves it running; late responses update shared status without notifying a destroyed or changed account/provider view. Activity history also reads the finite future server lease and treats `already-exists` as normal **Import already running** feedback across clients.

### Manual activity-history admission

The synchronous/legacy COROS callable reserves one activity-history import per Firebase user across all date ranges.
The shared `withActivityHistoryImportReservation` transaction checks deletion, active manual/connection-history
reservations and cooldown before provider work. Active contention returns `already-exists`; cooldown returns
`permission-denied` with its exact next-allowed ISO timestamp. The random owner holds a bounded 30-minute lease,
longer than this callable's 300-second runtime. No lease renewal or new queue is needed.

Missing credentials at admission return `unauthenticated` with reconnect guidance; pending disconnect or account
deletion returns `failed-precondition`. These trusted admission errors remain callable-safe through the shared
COROS/Suunto wrappers, including the exact cooldown deadline. Expired or superseded imports return
`failed-precondition` with retry guidance. A generic database error carrying an `already-exists` code remains an
observable failure; only typed callable contention receives normal **Import already running** treatment.
The manual reservation also translates typed deletion/disconnect refusals from token lookup, refresh or the active-account
recheck, including inactive credential generations, before the callable classifies failures. These refusals stop provider reads and
queue/history writes without producing an internal-error response or an ERROR import log.

The owner, finite future expiry and captured connection generation fence provider reads, every queue/metadata
commit and successful finalization. The captured COROS token-root credential generation and pending disconnect
state are rechecked too; ordinary token refresh within the same credential generation remains valid. Existing
active-account checks, rolling three-month calendar windows and queue revision/processing-lease protections remain.
Expired ownership can recover, but an older response cannot write against its replacement. Cleanup removes only
the matching owner's lease, including after failure, and never recreates a missing/deleting user's metadata.

Every committed batch retains its count and cooldown if a later batch/window fails. Empty trailing windows retain
the cumulative count; an entirely empty scan records zero without imposing a cooldown. None of these counts,
lease removal or callable success implies completed activity ingestion. The newer durable background path keeps
its separate coordinator reservations and execution fences.

Regression coverage includes real Firestore concurrent calls for equal/different ranges, independent users,
cooldown/lease ordering, expiry/takeover, owner-only cleanup, stale reads/writes/finalization, account/credential
replacement, legacy absent generations, ordinary token refresh, disconnect/deletion races, callable error contracts,
token-resolution refusals, provider/queue failures and partial/empty windows. The suite is registered once in the
isolated `mcp-data` emulator
group; existing frontend tests cover COROS lease reopen/removal/expiry and
silent expected contention. Monitoring is **covered/unchanged** by the existing import bundle: contention and stale
admission are not worker failures, while committed queued work retains normal backlog/retry/DLQ coverage.
No MCP/Training contract, Rule, index, migration, scheduler or provider scope changes. After separate approval,
deploy compatible Functions before Hosting. Because the reservation helper is shared, include both existing
`addCOROSAPIHistoryToQueue` and `addSuuntoAppHistoryToQueue` callables; rollback restores their prior revisions.

## Account identity

All COROS imports and deliveries resolve the same active token through `functions/src/coros/account.ts`.

1. If `users/{uid}/meta/COROS API.providerUserId` exists, only that exact `openId` token is accepted.
2. If existing metadata is not pinned, tokens are ordered by `dateRefreshed`, then `dateCreated`, then document ID, all descending.
3. The selected `openId` is persisted through the deletion-safe service-metadata writer before it is used.
4. Once pinned, a missing or mismatched token never falls back to another COROS account.

A multi-window activity-history request resolves that account once and passes the expected `openId` through every 30-day window; each provider request revalidates the pin, while persisted range and activity-count metadata remain cumulative across successful windows, including windows with no activities. Daily sleep polling deduplicates candidate users and resolves active accounts with bounded concurrency rather than fanning out an unbounded number of metadata/token reads.

When the connected COROS card is opened, the authenticated `getCOROSAPIBindingState` callable checks `GET /coros/bindState` with the active server-side token. A bound response records only the safe binding status and check timestamp. An unbound response atomically marks the connection and Health Sources reconnect-required, clears pending Health retries, and disables every COROS activity-sync and route-delivery setting. The transaction proves the token, pinned `openId`, connection lifecycle, and account-deletion state are still current; a stale response is ignored. Before returning a stale result, the callable atomically replaces only its own lease with a per-account cooldown and gives the browser the retry time. Provider outages and malformed responses show a retry state and do not mark an account disconnected.

Binding checks are protected on the server rather than relying on one browser's request coalescing. A result is reused for five minutes, each account can hold only one 45-second provider-call lease, and a recent result can be served while that lease is active. Uncached calls also consume a transactionally enforced shared COROS budget of 60 checks per fixed minute. Exhausting either control returns a retryable callable error before contacting COROS, while structured budget-exhaustion logs provide aggregate monitoring. The decoded provider response is capped at 16 KiB before JSON parsing. A handled provider failure or stale result atomically replaces only that request's lease with a 15-second per-account cooldown; the cooldown is checked before the shared budget is read or debited. The callable returns `retryAt`, the Services grid coalesces state changes while waiting, and at most one delayed automatic retry is attempted for a stale result. The upstream attempt still consumes the shared budget, and many distinct accounts remain bounded by the global limit. Reconnect and disconnect cleanup remove obsolete lease and cooldown state.

The Services card pauses binding checks during connect/disconnect actions and treats a retained connection-state generation with a cleared lifecycle state as disconnected, even before the asynchronous account projection empties. A successful local disconnect also keeps that exact user/account/generation disconnected while metadata catches up; a new connection generation resumes checks. Existing connections without a lifecycle generation retain their legacy account-selection behavior. Local request coalescing includes the connection generation, so a same-account reconnect cannot reuse an earlier in-flight request. A per-check revision and current user/account/generation check discard obsolete successes and failures before updating retry state or reporting to Sentry; an older request cannot clear a newer request's loading state. Starting disconnect confirmation invalidates the earlier check immediately. Cancelling confirmation resumes an eligible check; a successful disconnect does not restart it. Current-connection failures still show Retry and remain reportable. Manual Retry gives selection feedback; background checks and discarded failures are silent.

OAuth callback parameters also pause checks before the metadata subscription locks connection processing. After callback navigation removes those parameters, the component reevaluates the current metadata so an eligible check resumes even if no further snapshot arrives. Completing an earlier disconnect similarly reevaluates a newer connection generation while keeping the disconnected generation ineligible. Completion does not emit UI state after view teardown.

These guards change only frontend state and local coalescing. Callable input, server authorization/cleanup, provider requests, stored metadata, and MCP contracts are unchanged. Release through the normal Hosting workflow after approval; no Functions deployment, migration, or data cleanup is required. Reverting the frontend change restores the prior UI behavior.

COROS route multipart requests require a partner-platform `openUserId`. Quantified Self derives a stable 128-bit, provider-scoped digest from the Firebase UID rather than sending the UID itself. The value is stable for a Quantified Self account but cannot be used as a browser credential.

## Inbound activity ingestion

### Webhook acknowledgement

The COROS webhook supports unauthenticated `GET` health checks and credential-verified `POST` deliveries. A POST receives result `0000` only after every valid workout component has been durably queued, or when the delivery is a known non-retryable skip such as an unknown local account. Authentication, malformed payload, and transient queue failures return distinct non-zero result codes; transient failures also use a retryable HTTP status so COROS can deliver the message again. The handler caps the raw body at 8 MiB, bounds the batch and string fields, queues items with concurrency limited to 10, preserves integer-shaped 64-bit identifiers as strings, and never logs the raw body or signed FIT URL.

Regular and multisport webhook records share the same queue and worker. Queue identity uses `openId`, `labelId`, and a stable component key rather than the ephemeral signed download URL. Each newly stored or history-replaced payload also receives an opaque queue revision. That revision is carried in the Cloud Task name and payload, and dispatch recovery, dispatch markers, FIT-detail updates, retries, deferrals, DLQ moves, and completion all require the stored revision to remain current. At queue-wrapper entry, the worker transactionally claims revisioned work before token lookup, provider access, download or FIT-detail recovery, parsing, echo detection, or any revision-sensitive retry, deferral, DLQ, or completion transition. The revision-bound lease lasts longer than the worker timeout and remains held through event identity resolution, original-file persistence, and activity-sync fan-out. A racing history transaction may install the newer payload only while preserving that active lease; its worker remains retryable until those older-revision writes finish. Completion then releases the replacement as unprocessed and undispatched, so the newer revision necessarily persists last. A crashed owner is reclaimable after the lease expires and the Cloud Task retry backoff has elapsed. Already-queued pre-revision COROS rows use their original creation time as a rollout-generation guard, so they cannot mark a new revision dispatched, retried, or complete. Duplicate webhook deliveries preserve the active revision and update the latest bounded workout metadata and URL without resetting lifecycle state. Event-ID migration first honors the current stable reservation, then positively matching primary-event metadata, and only then an exact or unambiguous legacy URL-derived reservation; ambiguous multisport collisions stay separate rather than guessing and overwriting an event.

### History ranges and FIT-detail recovery

COROS activity and sleep dates are provider calendar dates, inclusive at both boundaries. Server helpers validate real UTC dates, clamp history to the rolling three-month limit, reject end dates beyond a one-day UTC allowance for the user's local calendar, and split requests into non-overlapping windows of at most 30 calendar dates. The browser sends `YYYY-MM-DD` values for COROS so local timezone conversion cannot shift the selected date.

Webhook/history records may omit a FIT URL, and signed URLs may expire before a worker downloads them. The worker recovers a fresh URL from `GET /v2/coros/sport/detail/fit` using the stable `labelId`, parent `mode`/`subMode`, and multisport component identity. It validates the returned workout and component before a deletion-guarded queue update. A detail-auth response gets one forced OAuth refresh; a signed-URL 401/403/404/410 by itself does not incorrectly mark the account disconnected. Retryable detail failures stay retryable, while unusable detail responses enter the existing DLQ with a sanitized reason.

## Daily Health and sleep ingestion

The February 2026 COROS OpenAPI v2.0.6 partner reference does not provide a daily-data webhook. `scheduleCOROSSleepSync` retains its deployed name and runs hourly, admitting routine `coros_poll` work through the existing immediate-dispatch path. The user callable `backfillCorosAPISleep` retains its compatibility name and its separate three-month Sleep/Health replay and seven-day cooldown. Both paths call `GET /coros/daily/query` with the existing inclusive UTC calendar-date contract and maximum of 30 calendar dates per request.

Routine polling overlaps the last successful observation date by one UTC calendar day. Its inclusive end is the UTC date at the observation time plus 14 hours, covering every current provider-local date without storing an assumed user timezone. Normal requests span yesterday and today in UTC, adding tomorrow only from 10:00 UTC when UTC+14 users need it; the first hour across UTC midnight can include one additional prior date. The first poll and the first eligible poll at least 24 hours after a successful reconciliation retain the rolling seven-day past horizon plus that local-date allowance. Recovery never expands automatic consent into the three-month manual history range. The observation time is rounded down to the hour so duplicate deliveries reserve the same immutable range. Mapping still applies each record's provider timezone to its sleep timestamps. Missing records do not establish a final or gap-free day.

The backend-only `users/{uid}/system/corosDailyPolling` document binds coverage and one outstanding queue ID to the current account, OAuth credential generation and connection generation. A later scheduler transaction advances coverage only after reading the exact queue row's committed `processed=true` / `resultStatus=success` receipt with matching owner, provider, type and range. The worker commits success after both Sleep and Health writes and sync states finish. Coverage advances to the reserved hourly observation time (`pending.pollAtMs`), never to the timezone-adjusted request end; legacy pending receipts without that field use their reserved slot. `lastPollAtMs`, queue admission, partial writes, failed/skipped jobs and missing/expired receipts never advance coverage. Reconnect resets this private coverage; recursive user cleanup removes it. Browser reads and writes remain denied, and no cursor fields enter MCP or Assistant responses.

Pending rows retain their revision, lease and retry backoff; scheduler retries do not create a parallel poll. Routine admissions use `preserveExisting`: the queue write transaction retains both a live row and a dead-letter receipt, even if either appeared after its duplicate preflight read. A delayed duplicate cannot replace dispatched/completed work, accelerate a retry or recreate a dead letter. A missing queue row after failed admission can be recreated with the same deterministic identity within its hour; a retained dead letter cannot. Failed immediate dispatch leaves the durable row for the existing 30-minute reconciler. Lifecycle/deletion guards fence both the reservation and queue write. The scheduler relies on the reservation transaction for COROS deletion/connection checks instead of repeating best-effort reads that could hide backend failures. Legacy account lookup skips during deletion remain expected lifecycle outcomes. New routine jobs also retain explicit token, root OAuth and connection-generation fences (including null legacy generations); the worker skips superseded work before provider I/O. Existing unfenced history jobs retain their compatibility behavior. Other accounts continue if account discovery or admission fails; unexpected lookup failures fail the whole run, while expected disconnect/reconnect-required skips remain healthy observations. The scheduler reports whole-run outcomes through fixed-label Health/Sleep dispatch telemetry. Unchanged Sleep payloads are not rewritten, and Health's revision watermark and source-change filtering preserve correction ordering without rebuilding readiness for bookkeeping-only updates.

Monitoring is **active in production**. The Health & Sleep dashboard shows hourly COROS poll failures and scheduler heartbeats. Alerts cover three failed admission or dispatch runs in four hours and three hours without a scheduler heartbeat. The 30-minute queue scanner runs independently and excludes superseded routine jobs. Existing backlog, processing, dead-letter and unknown-observation alerts still apply. See the [activation evidence for #1024](sleep-sync-operations.md#hourly-coros-activation-1024). MCP and Assistant contracts are unchanged.

The [hourly polling release](https://github.com/jimmykane/quantified-self/issues/1024) deployed `scheduleCOROSSleepSync`, `processSleepSyncTask`, `dispatchSleepSyncQueue` and `processConnectionHistoryTask` on 4 November 2026. The history worker shares the duplicate-admission and dead-letter guard. The separate monitoring activation required no further deployment, migration, replay or history-cooldown reset. Hosting changes require their own approval. Rollback can restore daily scheduling while retaining the private successful-coverage state.

The response is decoded only within a 4 MiB limit. A request accepts at most 30 daily rows and each row at most 1,440 `hrvList` entries. A provider-confirmed success may return an exact empty `data` object when the requested range has no daily records; the worker treats only that empty object as an empty result. A non-empty unrecognized data object, missing success result, or malformed `dailyList` still fails closed. Calendar dates and local sleep timestamps are validated strictly; COROS timezone integers are interpreted in the documented 15-minute units. Duplicate daily rows use the final row for that provider date, and duplicate HRV timestamps use the final point. Missing or invalid measurements remain unavailable rather than becoming zero.

When COROS provides local wall-clock timestamps without an offset, the stored nominal times retain a null
`timezoneOffsetSeconds` and the existing provider date/session identity. Current-day Sleep, Training and Readiness readers
can interpret a completed same-day record in the viewer's explicit IANA timezone when its original local timestamps match
the stored nominal values and the interpreted end precedes the provider receipt. Ambiguous DST times, intervals crossing
an offset transition, future explicit-offset sessions and historical records retain their original timing. The read-time
projection is not a provider-confirmed offset and is never written back. `shared/coros-sleep-time.ts` owns this policy;
current MCP Readiness and Daily Report query COROS records for the current provider date through the existing provider/date
index, independently of the completed-sleep window. Up to 512 candidate documents can be scanned with a final lookahead
row to detect overflow. Nominally future candidates within 18 hours are interpreted, and only those that resolve as
completed enter the deduplicated 256-session evidence budget.

For an explicitly confirmed owner, provider date and timezone, preview a historical correction using the read-only command:

```sh
npm --prefix functions run audit-coros-sleep-timezones -- --project=PROJECT_ID --uid=OWNER_UID --date=YYYY-MM-DD --time-zone=IANA_ZONE
```

The preview counts records with resolvable local times, unresolved records and referencing Health documents without emitting
account or document identifiers. A repair must preserve the existing Sleep identity, reconcile the linked Health record
boundaries and revisions, retain provider attribution, and refresh affected derived metrics. Historical timezone evidence
must be confirmed for each date; applying such a repair requires separate approval. This command supports no write mode.

For daily request failures, filter the `processSleepSyncTask` logs on `jsonPayload.errorCode="coros_daily_request_failed"`.
The diagnostic includes a fixed failure category, the HTTP status if a response arrived, and a bounded COROS result
code when available. URLs, credentials, account IDs and response bodies are excluded. Existing Health/Sleep monitoring
continues to count retries and terminal failures through the same worker and queue events.

A daily request rejected with HTTP 401 or COROS result `5006` checks `bindState` for the exact credential and connection
that were rejected. This bypasses the cached binding result and shares the Connections check's lease, cooldown and
provider budget. An explicit unbound result sets **Reconnect required** and ends the Health retry state in the same
transaction as the existing automatic-route disablement. That job settles as an authorization skip, without advancing
the import watermark. A freshly confirmed bound account gets one guarded refresh and one repeat read. An unavailable
check, rejected refresh or second authorization failure follows the existing retry policy. If a concurrent refresh of the
same grant invalidates the worker's token recheck or guarded failure write, Cloud Tasks retries the pending poll and the
worker checks the full lifecycle again. Both the worker and the Connections callable discard a binding result if the
credential, token root or connection changed during the check. See the
[Sleep operations runbook](sleep-sync-operations.md#queued-coros-polls-after-disconnect).

The shared response is deliberately split across existing domains:

| Native daily field | Storage contract |
| --- | --- |
| sleep start/end and compatibility aggregates `rhr`, `ppgHrv`, `sleepAvgHr` | Normalized `sleepSessions`; Health holds typed references for duration and populated aggregate vitals while retaining each native field's stable semantic variant |
| `step` | Canonical Health `steps` daily total in count |
| `calorie` | Health `total_energy` as native-only unit `calorie`; the API does not define enough unit semantics for a kcal conversion |
| `hrvList[].hrv` | Bounded canonical Health HRV sample series in milliseconds, `overnight_interval` |
| optional `hrvList[].hr` | Bounded canonical Health heart-rate sample series in bpm, `hrv_interval_mean` |

Detailed `hrvList` data is not written into `sleepSessions.hrvSamples` for new responses. Existing legacy copies remain recoverable until the guarded migration has written their Health record and removed the moved fields. Existing Sleep consumers continue to use the aggregate vitals, while the unified Health layer retains detailed samples and exact provider/native semantics. Coverage remains `unknown` because COROS does not declare daily or series completeness.

Each provider date becomes `coros_daily` / `daily_summary` with raw `happenDay` used only inside the writer's identity calculation. The persisted account key, source key, and revision token are opaque hashes. Response receipt time orders revisions; a SHA-256 token covers only recognized normalized content. The daily record uses the wake-date fixed offset and may extend at most 24 hours earlier for overnight samples. Sleep writes finish before Health replacements; every Sleep/Health record write and both final ready-state transitions transactionally require the same COROS token document, token-root credential generation, and exact in-memory credential revision plus the poll's original provider account, connection state, and connection generation to remain current. A refresh may update expiry metadata only within the original credential generation; an old queue task never adopts a same-account OAuth reconnect. Credential values are used only for equality checks and are never added to normalized records, state, or logs. User-scoped terminal queue transitions recheck account deletion and the exact queue revision in the same transaction as any failed-job copy. The queue reaches success only after both sync states are updated.

Connecting COROS marks Health ready, a current terminal authentication loss marks reconnect required with an opaque error code, and deleting the COROS token root marks Health disconnected unless the service state read in the guarded transaction is reconnect-required. Browser clients can read their existing connection for compatibility but cannot create, update, or delete the root; server-owned OAuth and disconnect callables create it and remove token children before deleting it. This prevents an empty client-created root from reviving a legacy orphaned child, while every active-account lookup and downstream daily write also fails closed if the root is absent or owns a different credential generation. Pre-generation COROS connections remain compatible only while the existing root and selected token child both omit generation metadata; a generation on only one side or unequal generations fails closed. They do not require a credential migration or reconnect solely because both fields are absent. Connect and terminal-auth mirrors require the exact current service-connection generation and pending projection claim, while the delete trigger transactionally supersedes any pending claim only while the token root remains absent before selecting its Health state from current service metadata. Each connect or terminal-auth transition also commits a generation-keyed projection marker with the authoritative service state; the bounded lifecycle scheduler retries a failed Health mirror and clears only the exact marker after success. Clearing the claim invalidates an in-flight stale projection, and a concurrent reconnect preserves its newer claim. Delayed lifecycle work therefore cannot overwrite a newer reconnect or a completed disconnect. Disconnect never deletes imported Sleep or Health history. Recursive account deletion removes both domains and all Health sample chunks below `users/{uid}`.

An owned `coros_poll` that finds no active token after a completed disconnect becomes a terminal
`processed=true`, `resultStatus=skipped`, `skippedReason=service_disconnected` through the existing guarded Sleep
completion helper. This requires a cleared connection state with a nonempty generation, an explicit revisioned empty
account projection, and an absent token root for that same owner. A present root, unknown/legacy metadata, connected,
reconnect-required or disconnect-pending state retains the existing `NO_TOKEN_FOUND` warning/DLQ behavior; account and
credential mismatches are not inferred to be disconnects. No token from another owner is tried, and no Sleep/Health
failure state is written for a confirmed disconnect. The INFO diagnostic contains only the opaque queue ID and fixed
reason; skipped telemetry is emitted only after the existing deletion/revision/lease-guarded completion commits.
Firestore reads or failed completion remain retryable. Reconnect does not reopen completed skips, and this change
neither replays nor cleans up historical failed jobs. Only `processSleepSyncTask` needs an approved deployment;
provider requests, retry policy, runtime options, schedulers, Rules, indexes and other providers are unchanged.

The supported operator replay command is `npm --prefix functions run backfill-coros-daily-health`. Its dedupe generation ensures an older sleep-only operator run does not suppress the Health replay. The completed one-off legacy Sleep-to-Health migration tooling has been retired after a full production dry run found no remaining candidates.

### Imported event metadata

Imported COROS events preserve bounded provider attribution when supplied: effective `mode` and `subMode`, device name, start/end timezone, `planWorkoutId`, and stable multisport component identity. New events do not retain the provider's expiring FIT URL; the owned original file remains the durable source for export, reprocessing, and downstream delivery.

## Activity delivery

### Direct upload protocol

`importActivityToCOROSAPI` accepts one bounded base64 FIT file from the authenticated browser. It enforces App Check, Pro access, account-deletion state, disconnect-pending state, the active COROS account, and the common activity upload byte limit before calling `POST /coros/file/upload` as multipart form data.

A successful initialization must return an integer-shaped upload ID. JavaScript parsing protects 64-bit `uploadId` and `labelId` values from numeric precision loss. The browser stores only the opaque upload ID and provider account ID in its temporary upload row.

`getCOROSAPIWorkoutFileUploadStatus` calls `GET /coros/file/upload/get` for that same account and upload ID:

- provider status `1` remains pending;
- provider status `2` is success;
- provider status `-1` confirms that this upload failed; direct clients retain their explicit failed-file restart action;
- duplicate result `5082` is completed duplicate-as-success;
- an unknown or non-scalar status, or a mismatched upload ID, fails closed as a provider-contract error. Numeric-string statuses remain compatible; arrays/booleans cannot authorize a restart or completion.

After COROS issues an upload ID, pending status retries resume that operation and do not post the FIT again. A completed upload increments the COROS upload counter through an idempotency record keyed by the provider operation or queue item.

### Shared automatic and backfill delivery

The following FIT-only routes use `shared/activity-sync-routes.ts`, the common historical send callable, and the same COROS upload/status helpers:

| Source | Destination |
| --- | --- |
| Garmin | COROS |
| Suunto | COROS |
| Wahoo | COROS |
| COROS | Suunto |
| COROS | Wahoo |

The destination card in Services offers a server-owned preview/send scan over a selected date range and sources, including manual uploads. This one-time path does not enable automatic routes or require a saved import's source connection to remain active. It verifies upload provenance and original file generation before queueing and again before delivery; a changed or unavailable file is skipped. The older single-source backfill request remains compatible.

If the event or retained original changes or disappears after scheduling, the worker completes that COROS-bound historical row as skipped before upload. Temporary Storage failures retry, and an already accepted COROS upload remains subject to provider-status reconciliation.

The worker downloads the retained original FIT, verifies entitlement, both connection states, the active destination account, pending disconnect, and account deletion, then persists resume state before provider continuation. It never derives a replacement activity from event statistics.

For COROS-bound shared rows, provider status `1` is an expected asynchronous wait rather than a Cloud Task failure. The worker retains the upload ID, consumes the bounded polling budget, durably records the next poll's due time, acknowledges the current task, and schedules the next status-only poll using the configured Cloud Tasks backoff (15 minutes through four hours). The queue reconciler respects that due time instead of bypassing it with an immediate task, pages past future scheduled polls so they cannot hide newer work, and an early retry re-enqueues the same planned task rather than polling COROS ahead of schedule. It emits an info-level structured poll-scheduled log; the next worker never posts the FIT again. Scheduler/transport failures, exhausted polling, and status `-1` remain warning/error paths.

A matching status response with result `0000` and status `-1` is a confirmed processing failure, not a diagnosis of unsupported sport. The existing queued restart retains the original account in `destinationRestartProviderUserID`; a later task may send only to that still-active account. The one-time Generic variant below replaces that next resend for eligible automatic work and confirmed saved-activity Send batches. Pending polls and restart failures share the same configured provider retry budget; they do not reset it. At exhaustion the last failed upload/account identifiers remain available for DLQ reconciliation. Explicit unsupported-file result `5096`, unknown status, and mismatched operation IDs remain terminal; a pending or uncertain operation is not blindly resent. Direct callable retry controls are unchanged.

### Automatic Generic retry after confirmed processing failure (#1135)

Garmin, Suunto and Wahoo automatic delivery to COROS, and explicitly confirmed **Send activities** batches of saved provider imports or manual FIT/FIT.gz uploads, can try one Generic copy after a confirmed `-1` for the exact persisted upload and same account. The existing provider claim records `original_v1` and a private SHA-256 only when the actual upload bytes equal the retained original. Accepted rows without that proof retain the old handling. The worker checks the same source bytes on the failure path, requires a valid activity with a single consistently classified Session, and excludes Generic, ambiguous/mixed/multi-session/malformed files and the existing #600 mappings and exclusions. The adapter changes only the outgoing Session/Lap/Sport classification, adding missing classification fields where needed and updating the FIT length and CRCs. The retained FIT, measurements, QS identity, edits and sport are not rewritten.

The guarded retry transaction pins the same account, clears the rejected upload receipt, consumes one existing retry and durably chooses `generic_v1` plus its due time. A delayed or repeated task must use this decision and obtain the provider claim before sending; it cannot switch back to another variant. The worker checks the unchanged source and fingerprints the actual Generic bytes, then rechecks the claim, entitlement, disconnect/deletion and active account before the POST. Automatic delivery additionally requires the enabled route and connected source. Saved-activity Send uses its confirmed, unexpired, unstopped operation and pinned destination account. The original is checked against the saved event provenance and Storage generation, with the decompressed FIT used for manual FIT.gz. The source provider can be disconnected. The same Send window is checked inside the replacement selection and provider-claim transactions and again at multipart dispatch, after the adapter rechecks the credential and deletion state. Stop or expiry prevents a new replacement, while an accepted replacement remains status-only. Acceptance is journaled and only the retained upload is polled. A definitive `429` can retry the same unaccepted variant within the existing backoff and budget; a transport timeout, ambiguous reply or lost acceptance receipt goes to reconciliation without another POST. A terminal Generic rejection in a saved Send batch preserves the receipt and projects the existing confirmed-failure recovery. An explicit **Retry sending** in the open window starts a new attempt from the retained original and refreshes the exact outgoing fingerprint marker. The user can also stop further sending. Legacy historical queues without the confirmed batch, row and pinned account, directly selected local-file Send, direct upload callables and `5096` on initiation do not enter this fallback. Previously accepted historical receipts without `original_v1` proof retain their existing handling. The successful original path adds no database reads or writes.

**Release and rollback.** For the saved-activity Send extension, release `activitySendCommand` before the extended `processActivitySyncTask` worker after explicit approval. This ensures an explicit retry can retire a terminal Generic attempt as soon as the worker selects it. The separate controlled acceptance check must verify COROS status `2`, `processed=true` in QS and exactly one destination workout; synthetic tests do not establish this. Publish the Help copy through the separate approved Hosting release. To stop new selections, set `COROS_GENERIC_FALLBACK_SELECTION_ENABLED` to `false` and redeploy the worker with its variant support intact. Already selected work retains its variant and accepted uploads continue polling by ID. Do not roll back to a revision that does not understand persisted variants while those rows are live. No new runtime configuration, migration, access grant, replay or production monitoring apply is required. See [delivery monitoring](activity-delivery-monitoring.md#coros-automatic-generic-fallback-1135).

### Empty FIT field compatibility

Direct uploads and new/restarted queued uploads use the same COROS-only outgoing
copy repair in `functions/src/coros/activity-fit.ts`. It removes **zero-byte native
definitions only** for Event `data` (message 21, field 3) and Lap `total_cycles`
(message 19, field 10), both with base type `0x86`. These definitions contain no
data bytes. Definition counts, file length and CRCs are updated; every nonempty
native field, developer field, data record and timestamp header retains its bytes.
Populated values are never removed, and the retained original is not modified.

The original header, length and CRCs must pass the strict reader first. Repair
requires one activity File ID and one existing Session, bounded input and a
strictly valid result. Unknown empty fields, duplicate definitions, corrupt files,
multisession files and files missing a Session pass through unchanged. No summary,
GPS, sport mapping or sensor value is reconstructed.

A separately authorized synthetic A/B test on 10 October 2026 reproduced terminal
COROS status `-1` with these two empty definitions and status `2` after removing
them from the otherwise identical file. This establishes the tested defect, not
universal acceptance or Walking support. Regression fixtures are entirely synthetic.

Fingerprints use the actual sent copy, including the existing guarded replacement
of an old exact-file marker on fresh/restarted queue uploads. Accepted uploads keep
their receipts and status-only reconciliation. The repair emits INFO with only the
removed-definition count; it is not evidence of provider acceptance. Existing
delivery monitoring is **covered/unchanged**: the same COROS worker, destination,
retry, pending and committed outcomes remain in the #832 metrics and policies.
There are no new functions, schedules, retries, credentials or persistence paths.
Help/category contracts are unchanged; this is binary compatibility, not a new
supported activity type. Deployment and any replay require separate approval.

### Missing FIT Session compatibility

`functions/src/shared/fit-activity-session-repair.ts` owns the provider-neutral
`FitActivitySessionRepair` class. COROS's existing shared preparation boundary
uses it only when a strictly valid activity FIT has no Session messages. Direct
and fresh/restarted queue uploads therefore send and fingerprint the same copy;
already accepted uploads remain status-only. Other providers are not opted in.

Recovery requires one manual Activity footer, one complete start/stop timer,
contiguous same-sport laps with complete start/end/elapsed/timer/distance evidence,
and timestamped samples inside that interval. Any supplied lap indexes must be
sequential. The footer must declare one session or the lap count; explicit
multisport, inconsistent times/totals, missing required evidence, corrupt CRCs and
ambiguous files pass through unchanged. No existing Session is ever replaced.

The copy adds one Session with the lap-derived totals and lap association, and
corrects only the footer's session count to one. Optional calories are summed
only when every lap supplies them. No GPS, sensor samples, sport fallback or
average is invented. The original native/developer messages remain byte-for-byte
apart from that footer count; the retained Storage original is never overwritten.
`fit-file-parser` supplies strict validation, summary encoding, profile lookup
and CRC calculation; binary span handling stays inside the shared repair class.
The resulting summary follows the required fields in the official
[FIT Activity specification](https://developer.garmin.com/fit/articles/file-types/activity.html).

A separately authorized real-account test on 10 October 2026 reached final COROS
status `2` on the first repaired swimming upload. That proves this repair case,
not universal acceptance or watch/app visibility. Regression fixtures use invented
data only, including big-endian fields, compressed records and developer bytes.
The INFO log contains only the restored-session count, not files or identifiers.
Existing #832 delivery monitoring is **covered/unchanged**: the same COROS
pending/failure/DLQ/committed outcomes remain authoritative. Help/supported sports,
MCP, Training, retries, credentials, queues and runtime options are unchanged.
Deployment and recovery of the original user's queue job require separate approval.

### Recorded-activity category fallbacks (#600)

Both direct FIT uploads and new/restarted queued uploads call
`functions/src/coros/activity-fit.ts` before writing the outbound fingerprint and
sending the file. The fixed mappings are:

| Source FIT sport | Sent FIT sport / sub_sport | COROS category |
| --- | --- | --- |
| Snorkeling (`82`) | Swimming / Open Water (`5` / `18`) | Open Water Swim |
| Sailing (`32`) | Generic / Generic (`0` / `0`) | GPS Cardio |
| Fishing (`29`) | Generic / Generic (`0` / `0`) | GPS Cardio |
| Diving (`53`) | Generic / Generic (`0` / `0`) | Generic workout; app label unverified |
| Ice Skating (`33`, sub_sport absent or `0`) | Generic / Generic (`0` / `0`) | Generic workout; app label unverified |
| Mobility (`86`, sub_sport absent or `0`) | Generic / Generic (`0` / `0`) | Generic workout; app label unverified |
| Indoor Rowing (`4` / sub_sport `14`) | Generic / Generic (`0` / `0`) | Generic workout; app label unverified |
| Fitness Equipment / Strength Training (`4` / `20`) | Training / Strength Training (`10` / `20`) | Strength Training FIT encoding. App label unverified. |
| Single-session Multisport (`18`, sub_sport absent or `0`) | Generic / Generic (`0` / `0`) | Generic workout; app label unverified |

The adapter only converts structurally valid, single-session activity FITs with
consistent category fields. Snorkeling, Diving, Ice Skating, Mobility, Indoor Rowing, Strength Training and
single-session Multisport convert with or without recorded GPS.
Sailing and Fishing require at least one valid recorded latitude/longitude pair.
Fitness Equipment mappings require the exact Indoor Rowing (`4` / `14`) or Strength Training
(`4` / `20`) sub-sport. Multisport requires exactly one
Session with absent or Generic sub_sport, and explicit conflicting Lap/Sport sub-types
prevent conversion. Ice Skating and Mobility likewise require absent or Generic sub_sport,
including any explicit Lap/Sport sub-types. Genuine multi-session recordings are not flattened.
Apart from the empty-field repair above, GPS-less Sailing or Fishing, mixed/multi-session,
malformed and unrelated files pass through unchanged for the existing provider
inference/rejection behavior; no support for those cases is claimed.
FIT sub_sport `17` is pool swimming, not open water.
COROS's API `mode=18/subMode=1` is not a FIT sport enum or an upload parameter.

Only Session, Lap and optional Sport classification fields change, with missing
enum fields inserted and header/file CRCs recalculated. Original files and QS
activity types stay unchanged. Recorded timing, distance, GPS, depth, sensor,
unknown/vendor and developer fields retain their bytes; no metrics are fabricated.
COROS may not display every retained field. Synthetic regression fixtures contain
no private exports.

On 9 October 2026, separately authorized controlled imports of one retained
Snorkeling and one Sailing activity both reached status `2`. The owner confirmed
Open Water Swim and matching snorkeling details, then GPS Cardio, matching sailing
summary and its visible route. Sailing took about two hours and an explicitly
authorized single same-copy resend returned the same upload ID while pending.
Neither imported copy appeared in the inspected history API responses, so category
confirmation came from the owner's app checks, not inferred API readback.
This proves the two tested files, not universal COROS acceptance. No test identifiers,
files, screenshots or credentials belong in this repository.

On 10 October 2026, a separately authorized owner-account test of one GPS-less
Snorkeling copy reached terminal status `2`. Its sport/sub_sport were changed to
swimming/open-water without adding GPS or changing timing, duration, distance or
the retained original. This extends the tested mapping to GPS-less Snorkeling,
not Sailing or universal acceptance; app category confirmation is separate.

On 28 October 2026, a separately authorized controlled Fishing copy reached
terminal status `2` after changing only its outgoing category to generic/generic.
All non-category native/developer fields, timing, distance and recorded GPS were
verified unchanged, as were the saved QS event and activity. This proves the tested
file, not universal acceptance; its visible app category has not yet been confirmed.
Fishing uses the existing helper and GPS requirement, with a fixed
`fishing_to_gps_cardio` INFO label.

Separate controlled Diving copies, including recorded depth without GPS, also
reached terminal status `2`. A matched control with explicit sub_sport and unchanged
Diving sport `53` failed with status `-1`; the same-sized generic copy succeeded.
The matched pair differed only in the sport field and file CRC. This supports the
explicit Diving-to-Generic fallback without requiring GPS, not other sports or
universal acceptance. Depth, sensor and developer fields remain in the outgoing
file; COROS app category and dive-profile/depth display are not established by
terminal success. The fixed INFO label is `diving_to_generic`.

On 1 November 2026, separately authorized owner-account tests of Indoor Rowing
and single-session Multisport copies reached terminal status `2` as FIT
generic/generic (`0` / `0`), including summary-only Multisport with no Record samples.
The attempted fitness-equipment/generic (`4` / `0`) encoding failed on tested files;
it is not the implemented fallback and does not establish Gym Cardio support.
Only classification fields and CRCs changed; every other native/developer field
was compared with its retained original. No GPS, samples or metrics were added.
This validates the tested copies, not universal acceptance or the app's visible
category. New fixed INFO labels are `indoor_rowing_to_generic` and
`single_session_multisport_to_generic`.

On 2 November 2026, a separately authorized owner-account Ice Skating copy without
GPS reached terminal status `2` after changing sport `33` to generic/generic (`0` / `0`).
Every non-category native/developer field was compared unchanged with the retained
original. This proves the tested copy, not universal acceptance or the app's visible
category. The fixed INFO label is `ice_skating_to_generic`. Private files and test
identifiers remain outside the repository; the original queued job is not completed
by this separate test. Deployment and queue recovery require separate approval.

On 4 December 2026, an authorized retry of a summary-only Garmin Strength Training recording
reached COROS status `2` and a guarded QS success after changing only its FIT category from
`4/20` to `10/20`. The conversion requires a single Session with compatible Lap and Sport
classifications. The COROS app label remains unverified. The fixed INFO label is
`fitness_equipment_strength_to_training`.

Fingerprint receipts are computed from the actual sent copy. A converted fresh
send/restart replaces a legacy original-file queue fingerprint marker through the
existing guarded update; previously accepted operations keep their receipt and
status-only reconciliation without conversion or another POST. Same-account
pinning, Pro, deletion/disconnect checks, polling, duplicates and bounded retries
are unchanged. INFO `[COROS] Applied activity FIT category fallback.` logs only one
fixed mapping label, never files, coordinates or account identifiers. App Help
discloses the category change and unsupported cases.

Send previews expose the Fishing, Diving, Ice Skating, Mobility, Indoor Rowing and single-session Multisport category changes through the existing
row `warnings` field for both saved activities and local files. Fishing names the
GPS eligibility requirement; Diving names the Generic fallback, optional GPS and
unverified COROS depth/profile display. Ice Skating, Mobility, Indoor Rowing and Multisport name Generic
and optional GPS. Their notices use the single FIT Session's sport/sub_sport,
leaving the original preview sport and file unchanged. The existing renderer needs
no new response field; Help and the public integration page also describe the mappings.
Monitoring coverage remains **unchanged** because
these are preview descriptions, not queue transitions or provider outcomes.

Monitoring coverage is **unchanged**: the #832 bundle/runbook already includes
COROS, committed delivery/pending/retry/DLQ outcomes and overdue status-only polls.
No metric dimensions, scheduler, queue policy, Rules, indexes, secrets, persistent
schema, Training or MCP contracts change. Functions deployment and any historical
replay require separate explicit approval; this implementation does not deploy,
replay or complete old queue records. Roll back by reverting the adapter wiring,
preserving all accepted operation IDs and their polling state.

Confirmed COROS processing failures also emit the privacy-safe original-sport
diagnostic and grouped email warning described in
[COROS sport discovery](activity-delivery-monitoring.md#coros-sport-discovery-warning--1-november-2026).
Fresh queued sends preserve only original sport/sub_sport codes with their existing
guarded fingerprint marker; accepted legacy operations remain status-only and can
report unknown codes. This adds no mapping, automatic Generic conversion, provider
request or retry policy. A failure is not proof that a sport is unsupported.

## Echo suppression

Provider-to-provider activity delivery can otherwise return through a destination's import feed and start a loop. The shared outbound fingerprint mechanism runs for every activity destination, not only COROS:

1. Before provider delivery, compute an exact SHA-256 file fingerprint.
2. When the FIT can be parsed, also compute a semantic fingerprint from bounded event/activity start, end, type, duration, and distance fields. This tolerates provider re-encoding that changes file bytes without changing the activity.
3. Persist both receipts under `users/{uid}/activitySyncOutboundFingerprints`, namespaced by destination so the same FIT can be sent to multiple providers without one receipt overwriting another.
4. Abort provider delivery if the deletion-guarded receipt transaction fails.
5. During COROS, Suunto, or Wahoo queue processing, check the downloaded original before event persistence. A matching, unexpired receipt for that source provider marks the inbound queue item processed without writing an event or starting another fan-out.

Receipts contain hashes, destination identity, timestamps, and TTL metadata—not the activity file. Browser access is denied. They expire after 120 days through Firestore TTL and are also removed by recursive account deletion. Wahoo independently omits third-party-app workouts from its import API, while the shared receipt still protects outbound deliveries consistently.

Inbound COROS FIT URLs are treated as untrusted provider input. The worker accepts only HTTPS downloads and redirects on `oss.coros.com` or a `*.cloudfront.net` distribution. Provider-returned paths are opaque: production includes additional directories, and neither folder depth nor filename shape proves origin or FIT content. COROS's API reference describes `fitUrl` as a provider-returned download URL and uses `oss.coros.com` in examples without defining a fixed-host contract; production also returns rotating CloudFront distribution hosts. The existing shared-CDN suffix policy does not by itself prove COROS ownership; this compatibility fix does not broaden it. Credentials/custom ports and IP/local destinations remain rejected, every redirect is checked, and the worker retains its 60-second deadline, shared 30 MB activity limit, FIT-signature validation and signed-URL error redaction.

The path-only compatibility fix is consumed by `processWorkoutTask`; the COROS scheduled dispatcher only enqueues tasks and needs no deployment. Monitoring is **covered/unchanged** by #829's existing COROS commit, worker-failure, DLQ and queue-health filters. No retry, lifecycle, entitlement, persistence, Help, MCP/Training, host-list or monitoring configuration changes are required. Deploy only the workout worker after verification; reverting that worker revision restores the earlier validator. A retained failed job does not replay automatically on deployment, and any approved replay must verify actual queue completion and the saved event rather than a task acknowledgement.

## Route delivery

Route controls, the direct callable, saved-route sends, and Suunto route automatic/backfill delivery all enforce the same shared server-backed rollout gate. Its empty allowlist makes route delivery production-wide while preserving a narrow operational rollback; frontend visibility is not the authorization boundary. Authentication, App Check, Pro entitlement, active connection, account deletion, and pending-disconnect checks remain mandatory.

All COROS route entry points share `functions/src/coros/routes.ts` through the common route-send and route-delivery adapters:

- direct GPX/FIT upload in COROS Services;
- a saved-route row, bulk, or detail send;
- automatic or existing saved Suunto route delivery.

The server accepts at most 20 MB of source data, validates the filename and base64 encoding, parses GPX/FIT through the shared route parser, and exports fresh GPX in memory. The destination request uses `POST /coros/route/push` with the active COROS `openId`, opaque partner user ID, signed-positive 63-bit route ID, GPX file, route name, distance, creation time, language, and optional duration/ascent.

Route type inference is intentionally broad because COROS accepts only two types:

- cycling-family types—including bike, MTB, road cycling, gravel, cycling, velo, and spin—map to bike (`1`);
- every other or missing activity type maps to running (`2`).

The explicit refined-name route aliases additionally send BMX and LES MILLS RPM / SPRINT / THE TRIP as Bike (`1`).
Obstacle Racing and Vertical Running retain Running (`2`); Enduro MTB and E-Enduro MTB retain Bike (`1`). These are
route metadata profiles, not activity-upload or planned-workout modes. QS keeps the original route sport and file.
Monitoring coverage is unchanged because these sends use the same COROS route worker, outcome labels and lifecycle.

Direct selected-file route IDs are deterministic digests of the Quantified Self user, active COROS account, stable source key and exact generated GPX revision. Saved routes reuse the provider route ID recorded for the active COROS account, including existing revision-derived IDs. First sends derive a stable ID from the saved route and provider account; the saved QS name is used in the provider request. Repeating a route push uses the same provider ID. In #529, a live same-ID name change returned success twice and the maintainer confirmed the renamed route replaced the original in COROS. Geometry replacement has not been separately verified. COROS result `13001` retains the existing duplicate-as-success behavior. Direct selected-file delivery creates no Quantified Self route, while saved delivery persists provider route/account metadata before a multi-route batch continues.

HTTP 408, 429, 5xx, and transient transport failures are retryable. Authentication failures require reconnect, and HTTP 403 or provider code `30009` is a permission-required failure. Invalid parameters, missing required distance, invalid provider responses, and rejected content are terminal and sanitized before reaching the browser or DLQ.

## Training delivery

The capability matrix lives in `shared/planned-workout-providers.ts`; the serializer and transport live under
`functions/src/training-plans/`. COROS Training delivery uses the shared frontend/backend rollout switch, with eligible
connected Pro members able to opt in from active plans or send standalone workouts. The worker rechecks consent and
account authority. COROS confirmed Training Plan API access for the existing application on December 1, 2026.
Activity/history, Sleep, Health, FIT activity upload, activity sync and route delivery use separate workflows.
In Membership, **Check what you can sync** reads the shared planned-workout flag for the selected destination.
Its planned-workout row describes QS-authored workouts sent to the COROS training calendar. The source selector
applies to the activity and route directions. Users sync their watch in the COROS app.

The adapter sends form-encoded requests only to `POST /coros/tp/list/push` and
`POST /coros/tp/workout/deleteById`, using the existing COROS OAuth client ID/secret and canonical pinned account.
The existing dispatcher groups due work for the same destination and operation, while the shared worker keeps one ledger,
lease, consent and status per workout. Its bounded recovery scan pages past same-group leaves instead of letting them
consume task capacity or hide another due provider/destination. It claims at most 30 workouts and journals batch start
plus per-item acceptance below the existing private delivery state. A timeout, malformed acknowledgement, incomplete
accepted range or conflicting delete result is uncertain and is not resent blindly.

One collision-checked positive partner AthleteId is bound to the QS user and never derived from `openId`. Each
destination/workout receives a separate stable positive ID that survives edits, reschedules and plan transfers. The
mapping remains available after workout deletion for withdrawal/completion correlation and is recursively deleted with
the account. Today-through-365-day scheduling uses the saved delivery time zone and deterministic LastModifiedDate.
Running, Trail Running and Cycling use the native wire values `run`, `trailRun` and `bike`. Treadmill, Indoor Running
and Virtual Running fold to broad `run`; Mountain Biking, Indoor Cycling, Virtual Cycling, E-Biking, Hand Cycle,
Velomobile, Enduro MTB and Downhill Cycling fold to broad `bike`. The authored QS sport stays intact. A subtype
fold, an omitted second target, recovery-to-rest mapping, rounding and frozen relative references are visible warnings
under normal Send or Enable plan sync consent. Compatible edits reconcile automatically; cycling cadence remains
unsupported.

The partner Training Plan contract (§6.1.3, pp. 45–49) supports only `run`, `trailRun`, `bike`, `swim` (pool) and
`strength`. Walking, Hiking, Rowing, Indoor Rowing and Open Water Swimming remain unsupported, with no Generic fallback.
The broader inbound activity `mode`/`subMode` catalog is not an outbound workout contract. COROS's
[custom-workout help](https://support.coros.com/hc/en-us/articles/47285577958932-Create-Custom-Workouts-in-Your-COROS-App)
also lists newer native app modes, but does not supply partner `WorkoutType` mappings for them. Serializer compatibility,
mixed-batch payload and strict MCP read tests cover the six new running/cycling subtype folds. They do not prove
app/watch receipt or completion for those individual mappings.

Push acceptance requires a returned date range covering the submitted batch. Documented and legacy date fields must
agree if both occur. If the [§6.1 response](https://github.com/coroslab/coros-open-api/blob/main/api-reference.md#61-receiving-the-training-schedule-from-the-third-party-platform)
reports a submitted ID in `deletedIds`, the worker leaves that workout unresolved and can accept unaffected entries.
Malformed, duplicate or out-of-batch IDs make the acknowledgement uncertain and block automatic replay. Retained
artifacts and prior accepted revisions remain evidence. The sync dialog directs users to their COROS calendar when
a send or withdrawal is uncertain. Retry is available for known failures. Explicit delete success/failure lists resolve
per workout. Result `30009` reports unavailable COROS Training access without asking for reconnect. `5006` requires
reconnect. Actual retry delays are honored only when COROS returns them; the Training adapter adds no speculative quota
or throttling layer. Existing connections with both credential-generation fields absent remain valid, as do equal
present generations; one-sided or conflicting generations fail closed.

Inbound webhook and history queue items preserve `planWorkoutId`. When it equals exactly one stable ID under the same
active account and credential authority, the root imported event writes the existing safe completion projection and a
private reverse link, then marks that artifact completed/protected. After an uncertain edit or removal, the marker can
still link the earlier accepted occurrence once the lease clears. The original delivery outcome remains on hold,
including after event deletion. Duplicates are idempotent. Multisport components, collisions, account changes and
conflicting links remain unlinked. Event deletion removes its own link and requeues reconciliation. #651 completed
exact-marker matching and sanitized MCP completion reads. Fallback/manual
matching is outside that contract.

COROS documents no planned-workout read/list endpoint. There is no Check COROS action or automatic recreation.
Initial Send, same-ID update, overlapping-window preservation, reschedule and eligible deletion passed on a connected
COROS calendar in [PR #1082](https://github.com/jimmykane/quantified-self/pull/1082). Callback/history correlation and
app/watch behavior remain in #648, with strength-specific verification in #741. See
[COROS release readiness](training-workspace.md#coros-release-readiness-648) for deployment order and alert coverage. The user-facing watch behavior follows
[COROS's Training Plan guidance](https://support.coros.com/hc/en-us/articles/360048955151-Creating-and-Using-Training-Plans).

## Security and lifecycle controls

- Access/refresh tokens remain in the existing `COROSAPIAccessTokens` tree. The production projection backfill completed and converged in September 2026. The frontend reads the bounded owner-readable connection-account projection exclusively, containing the account identity and connection time needed by existing connection and route UX; an explicit empty projection remains authoritative. OAuth exchange, refresh, disconnect, and projection writes use the Admin SDK. Firestore Rules deny every browser read and write against the COROS token root and descendants. The delivery callables and workers do not return credentials; their browser responses contain only bounded upload/status identifiers and messages.
- User-triggered import and delivery callables require authentication, App Check, and Pro access. Binding verification requires authentication and App Check but intentionally remains available after entitlement ends, as does disconnect.
- Activity, route and Training providers are called only after account-deletion and disconnect-pending checks; Training additionally rechecks current consent, entitlement, exact destination and per-workout leases immediately before the provider request.
- Token refresh extends the same COROS access token for 30 days from successful refresh completion and stores an expiry five minutes early as an operational buffer. The refresh token is retained because COROS documents it as non-expiring. A provider operation retries refresh once after a terminal COROS authentication signal; a changed or missing active account fails closed.
- Activity initialization/status and route-push requests have a 30-second provider deadline. Training requests have a 10-second deadline and treat a request with unknown acceptance as attention-required rather than safe to repeat.
- Multipart values remove CR/LF characters, names are bounded, source/generated files and provider payloads are never logged, and provider errors are reduced to allowlisted messages and typed dispositions.
- Activity fingerprints, queue state, service metadata, and provider tokens live under existing recursive account-deletion ownership. Browser Rules explicitly deny fingerprint access.

## Firestore and deployment dependencies

The implementation adds no new COROS credential secret. It reuses `COROSAPI_CLIENT_ID` and `COROSAPI_CLIENT_SECRET`.

`activitySyncOutboundFingerprints.expireAt` requires the Firestore TTL field override in `firestore.indexes.json`; the collection's hash/routing fields have automatic indexes disabled. COROS Training batching adds the delivery-queue composite index over kind, uid, provider, destination, operation and due time. Deploy indexes and Rules before Functions and Hosting so receipt writes, bounded grouping and browser denial are active before users can start delivery.

The affected callable exports are:

- `getCOROSAPIBindingState`;
- `importActivityToCOROSAPI` (updated asynchronous contract);
- `getCOROSAPIWorkoutFileUploadStatus`;
- `importRouteToCOROSAPI`.

The inbound COROS webhook (`insertCOROSAPIWorkoutDataToQueue`), activity-history callable (`addCOROSAPIHistoryToQueue`), activity worker (`parseCOROSAPIWorkoutQueue`), COROS sleep polling/backfill paths, token refresh scheduler, and existing shared activity-sync/route-delivery functions also contain changed behavior. Include those affected exports in the normal Functions deployment rather than deploying only the callable names above.

Training delivery also affects `previewTrainingProviderDelivery`, `mutateTrainingProviderDelivery`,
`processTrainingDeliveryTask`, `onTrainingDeliveryQueued`, and `dispatchTrainingDelivery`. Only the task worker binds the
existing COROS OAuth secrets. `parseCOROSAPIWorkoutQueue` owns exact completion correlation for both webhook and history
imports. Deployment remains a separate explicitly approved operation.

## Release checklist

1. Confirm the production COROS partner application has activity-file upload and route-push entitlement. A controlled non-destructive activity probe on 2026-08-13 reached COROS application-level validation (`5096`, unsupported file) rather than permission denial (`30009`), confirming activity-upload access at that time. The shared route rollout is configured for general availability; stop the release if the route smoke test below returns HTTP 403 or result `30009`.
2. With a dedicated test account, send one valid FIT activity and poll the same upload ID to terminal success; repeat it and verify duplicate-as-success without a second event.
3. From a dedicated test account, send one small valid GPX route and verify it appears in COROS. Repeat the same saved-route revision and verify duplicate-safe success. Stop the release if COROS returns HTTP 403 or result `30009`.
4. Deploy Firestore indexes/TTL and Rules, then Functions, then Hosting through the normal release workflow. Do not use implementation work as deployment approval.
5. Exercise webhook GET health and POST acknowledgement, missing/expired FIT URL recovery, regular and multisport metadata, direct FIT activity upload/status, each source-to-COROS automatic route, inclusive 1/30/31-day history windows, all date-range backfills, COROS-to-Suunto/Wahoo routes, direct GPX/FIT route upload, saved-route row/bulk/detail sends, Suunto route automatic/backfill delivery, duplicate handling, reconnect, disconnect-pending, expired-Pro, deletion races, and a history replacement while its prior Cloud Task is live.
6. Revoke the dedicated COROS account at the provider, open the Services connection grid, and verify the card becomes reconnect-required while every COROS activity and saved-route automatic setting turns off. Repeat with a simulated provider outage and verify it shows Retry without changing connection state. Verify repeated grid requests reuse the five-minute server cache, overlapping uncached requests make only one provider call, and the shared request budget rejects excess calls before the COROS API.
7. Send the same test FIT to both COROS and Suunto, then import provider-returned copies and verify both destination-namespaced echo receipts remain effective and no duplicate event or fan-out is created.
8. Monitor provider permission/auth/binding errors, binding-check budget exhaustion, upload pending age, unknown/mismatched statuses, FIT-detail recovery, stale queue-revision skips, queue retries/DLQ, route rejection and duplicate codes, echo-suppression counts, fingerprint-write failures, disconnect-pending age, and account-cleanup failures.

## Rollback

Automatic routes remain user-opt-in. If provider errors rise after release, populate the shared COROS route allowlist with approved internal accounts and deploy that narrow rollback while preserving disconnect and status reconciliation for already accepted uploads. A route-entitlement failure should roll back the COROS route UI/callable and Suunto-to-COROS route availability without disabling COROS activity import, sleep, or confirmed activity delivery. Never delete accepted upload IDs or live queue state as a rollback mechanism.

## Optional history on connection

For eligible Pro connections and reconnections, **Import history from this service** defaults to **Maximum available (3 months)**. Users can shorten the range to 30 or 60 days. Clearing the checkbox connects without starting history. The server accepts a durable run only after successful authorization; users can keep using the app or close the page. Progress and recoverable retries appear on Connections, independently of connection status. Existing cooldowns and permissions apply, and no automatic import continues earlier than the selected boundary.

COROS imports activities and uses one combined daily operation for Sleep and Health. The run binds the single newly authorized active account and stays within the provider’s existing date limits.

See [connection history import](connection-history-import.md) for the shared architecture, capability-registration requirements and backend-first release order. Manual History Import retains its existing range and response contract.

## Activity sending workspace

One-time recorded-activity sending now links from Connections to the dedicated, owner-only `/send-activities` workspace. It supports reviewed local FIT/FIT.gz and eligible retained QS originals, enforces Pro before new preparation/delivery, and retains results across navigation/reload. Existing automatic delivery and route tools keep their separate settings and contracts. See [the activity workspace lifecycle](activity-sending-workspace.md) for account pinning, bounded staging, recovery, stopping, deletion and release verification.
