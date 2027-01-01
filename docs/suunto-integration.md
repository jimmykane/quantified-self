# Suunto 24/7 Health Integration

This document is the source of truth for the Suunto 24/7 Health ingestion added by issue #612. It supplements the repository-wide [provider integration guide](provider-integration-guide.md), [unified Health model](unified-health-data.md), and [Sleep sync operations](sleep-sync-operations.md).

Suunto 24/7 Health is available production-wide for active connected Suunto accounts. `functions/src/suunto/health-flags.ts` remains the source-controlled kill switch, independent from Suunto Sleep enablement. An authenticated App Check-protected callable returns the current Health availability so the History Import UI follows that switch without treating retained Health sync state as authorization.

New Suunto connection/reconnection history can also import the complete saved route library when the displayed history option is selected. The additive route-consent flag is bound to the expiring OAuth flow; old requests and retained runs never acquire route access implicitly. Routes use their own progress step, account-bound batches and the existing guarded route worker; the activity/Sleep/Health date range does not filter the route library. **Import existing routes** remains available separately. See [connection route history](connection-history-import.md#suunto-saved-route-library) for limits, lifecycle, monitoring and backend-first rollout.

The separate Suunto activity-history picker defaults to the latest two calendar years through today. Users can select a longer or shorter range before submitting; this default does not change the Sleep and 24/7 Health history range policies below.

Queued workout FIT downloads retain their 60-second deadline and apply a QS response limit of 128 MiB with redirects
disabled. This application limit can reject a valid larger file; oversized downloads stop in the existing failed-job
flow under `SUUNTO_ACTIVITY_FILE_TOO_LARGE` for operator review, including after token refresh. It does not alter
Sleep or 24/7 Health pulls. See [download handling and rollout](provider-integration-guide.md#downloading-provider-files-safely).

The Suunto destination card in Services also offers **Send past activities**. Its paged server preview/send path can deliver retained Garmin, COROS, or Wahoo FIT imports and manual FIT/FIT.gz uploads using the shared activity-sync queue. The source account may be disconnected after import; the Suunto destination must remain connected. The server verifies manual-upload origin and saved file generation before queueing, and the worker repeats the check before upload. This one-time action leaves automatic routes off. See [outbound activity delivery](provider-integration-guide.md#outbound-activity-delivery) for queue and retry behavior.

If a saved activity or original becomes permanently ineligible before Suunto upload, the shared worker records a skipped queue result. Temporary Storage failures retry; an already accepted Suunto upload keeps its reconciliation state.

## Provider contract

### Authorization recovery

An initial Suunto authorization-code exchange returning `400 invalid_grant` keeps the existing recoverable
`failed-precondition` response and adds the fixed `suunto_oauth_restart_required` reason. The message asks the user
to restart with Suunto email/password rather than claiming the code expired or was reused. The frontend reports
only this marked Suunto rejection to Sentry at WARNING; unexpected errors keep their existing level. This does
not refresh, remove or replace credentials. Monitoring coverage is **unchanged**: backend WARNING diagnostics,
provider requests, queue outcomes and alert filters are unchanged.

Queued workout FIT downloads, activity-history listing, and Health pulls retry a rejected HTTP 401/403 read once after
forcing refresh through the existing guarded `getTokenData()` coordinator, against the same token document and Suunto
account identity only. Missing credentials, deletion, pending disconnect, and Health lifecycle changes still stop or
defer work; another newly connected account is never substituted. A 403 can be an account-access or resource-specific
rejection, so this recovery neither proves the resource was deleted nor authorizes global credential removal.

A workout whose refreshed read still returns 403 moves to the existing failed-job store with
`SUUNTO_WORKOUT_ACCESS_DENIED`, a fixed safe message and the actual retry count, rather than manufacturing 20 retries.
Only a 403 from the retried workout read qualifies for this access-denied category. A 403 from OAuth refresh remains
subject to the existing credential-failure retry/terminal policy, not a claim that workout access was tested.
Legacy shared-account jobs still consider every matching owner: success wins, and a transient sibling failure or token
refresh contention prevents premature access-denied finalization. Transient refresh/read failures keep existing backoff.
History propagates the second failure without another read or queue write. Health allows at most one authorization
refresh across all feeds and adaptive subrequests per invocation, preserves safe upstream-status telemetry, and retains
its existing durable retry/exhaustion policy. 403 feed attempts remain in the existing `failed` telemetry counter; the
`unauthorized` counter continues to mean 401 only. Local token-expiry INFO explicitly states that provider access has
not been verified.

Activity upload initialization/status, route listing/export/import, Sleep-only polling, and Training Guides also allow
one same-account forced OAuth refresh after a resource HTTP 401/403. Route reads recognize explicit numeric 401/403
codes in small HTTP 200 JSON error envelopes before treating the response as GPX or a route listing. The refreshed
request repeats current account, deletion and lifecycle checks. A persistent rejection returns to the existing caller's
permission/reconnect or durable retry policy; it never loops or switches accounts. A token-endpoint 403 is a refresh
failure, not proof that resource permission was tested. Refresh status extraction includes OAuth SDK `output.statusCode`
errors; an explicit terminal credential-lifecycle decision still propagates unchanged for reconnect handling. In these
paths, known APIM subscription-key rejection signatures are application configuration failures and do not trigger
user-token refresh. Signed activity blob URLs are not OAuth endpoints and are never refreshed or replayed by this recovery.

Recovery repeats only the rejected request: a status failure cannot restart activity initialization or resend the FIT.
Guides journal definitive write rejection before refreshing, recheck consent/Pro/lifecycle guards before another request,
and preserve their existing accepted-ID and uncertain-write recovery. Timeouts, malformed success responses and other
ambiguous writes do not qualify for automatic authorization replay. See [Training delivery](training-workspace.md).

No new Function, credential, schema, index, Rules, migration, Help or MCP contract is required. Monitoring is
**covered/unchanged**: existing committed outcomes and worker events in activity delivery (#832), routes (#833),
Sleep/Health (#830) and Training (#655) retain their fixed provider/queue/outcome dimensions. Refresh INFO contains only
the status code, never caller context, identifiers, credentials or provider bodies. After separately approved deployment,
verify the corresponding upload/route/history/Sleep/Training callers, persistent rejection outcomes, and refresh contention.
Do not replay old-account failed jobs as part of rollout. Roll back the affected Functions revisions to restore the prior
policy without changing stored data.

Suunto exposes three relevant pull resources. Every request is authenticated with the connected user's OAuth access token and the Suunto subscription key. Suunto documents the stable account identity in the access token JWT's custom `user` claim; OAuth exchange and refresh handling normalize that claim before credential persistence. A legacy top-level `user` response field is accepted only when it agrees with the claim, and any mismatch with the expected retained account is rejected.

| Resource | Request/range behavior | Used fields |
| --- | --- | --- |
| `/247samples/activity` | Internal half-open millisecond range translated to Suunto's inclusive `to=end-1`, at most 28 days | `HR`, `HRExt.Min`, `HRExt.Max`, `HRV`, `SpO2`, `Altitude`, `StepCount`, `EnergyConsumption` |
| `/247samples/daily-activity-statistics` | ISO start/end range, at most 28 days | `stepcount` and `energyconsumption`, grouped by aggregation and device source |
| `/247samples/recovery` | Internal half-open millisecond range translated to Suunto's inclusive `to=end-1`, at most 28 days | `Balance`, `StressState` |

The corresponding documented webhook notifications are `SUUNTO_247_ACTIVITY_CREATED` and `SUUNTO_247_RECOVERY_CREATED`. They are handled by the existing signed Suunto webhook endpoint. The notification payload is used only to identify bounded local-day refetch windows; raw Health samples from the webhook are never placed in Firestore, the queue, or Health collections. After signature and bounded-shape validation, the handler resolves every active Firebase connection through the indexed server-only `suuntoHealthWebhookAccountBindings` collection. Each binding is keyed by a one-way digest of the provider account and Firebase UID together. Those browser-inaccessible reverse bindings are written atomically with new Suunto OAuth credentials. The legacy binding migration completed in September 2026, after every active credential had current provider-authorized binding and lifecycle metadata, and the fleet-wide verification scheduler was retired. Provider-pull work can still recover a missing binding only after a forced provider refresh proves the same exact account identity as the server-read token document ID and canonical `userName`; a locally stored token record alone is never webhook authority, and signed webhook admission never creates missing authority.

Production-wide Sleep polling uses an independent nested canonical-root/token keyset cursor, advances one bounded page every 30 minutes until a sweep finishes, then pauses that cursor for 24 hours. Sweep age is logged before it approaches the seven-day reconciliation window; insertions or deletions before the cursor cannot shift already visited roots, and Suunto-shaped rows under a different provider tree cannot consume a page. The ingress transaction rechecks each exact binding and account credential, the current token-root lifecycle revision, authoritative connection metadata, and account deletion before creating one compact `suuntoHealthWebhookIngress` document per active connection. It then acknowledges Suunto and retryable Firestore triggers perform Cloud Tasks fan-out asynchronously. Signed payloads that are malformed, oversized, unknown, disconnected, or deleting are deliberate permanent drops and receive `2xx` without ingress persistence; authentication failures remain rejected, and transient identity/transaction failures return `5xx` so Suunto retries.

`SUUNTO_247_SLEEP_CREATED` uses the same server-owned bindings for production-wide Sleep delivery. Each binding also stores a one-way provider-account digest so the handler can perform one bounded indexed lookup without trusting locally stored token documents as identity authority. The handler revalidates every candidate binding against its exact user token, token root, connection metadata, rollout, and deletion state, then creates one user-namespaced `suunto_webhook` queue item per active Firebase connection. Queue admission transactionally rechecks the exact binding, account-token generation, token-root lifecycle, and connection fields and stores only an opaque digest of that authority. Before mapping the embedded Sleep payload, the worker captures the current full authority and requires the digest to match; every Sleep-session and sync-state write transaction then rechecks those fields. Previously queued work therefore cannot cross a disconnect, reconnect, OAuth replacement, binding replacement, or account deletion, while same-generation access-token rotation remains valid. For legacy duplicates, each active owner receives the signed Sleep notification independently until cleanup. A transient lookup or queue failure remains retryable. Fan-out is capped at 32 active bindings and fails retryably instead of silently omitting an owner when that bound is exceeded.

`WORKOUT_CREATED` and `ROUTE_UPDATED` also resolve the complete active binding set. They create independent Firebase-UID-namespaced workout and route queue items, and each worker remains bound to that UID's exact credential. A duplicate, deletion, disconnect, or terminal skip for one owner therefore cannot suppress another owner. Before a webhook-driven route export, the worker requires the exact route ID to appear in a successful current listing for that connected Suunto account; a failed account listing retries, while a successful listing without the route is skipped. It then compares the exported GPX with the retained original. Exact bytes remain the fast path; otherwise the comparison ignores only numeric `modified` and `revision` values under GPX `metadata/extensions` → Suunto `route`, using the exact `http://www.suunto.com/xmlschemas/RouteExtension/v1` namespace. Suunto embeds those timestamps in the GPX itself, so comparing raw bytes alone cannot suppress timestamp-only updates. All other route content remains part of the comparison, including geometry, elevation, waypoints, names, sport and navigation settings. An unchanged export keeps the prior original and source revision without rewriting or redelivering it; any destination still missing that prior revision can reconcile normally. Malformed or unrecognized originals cannot prove equality and retain the guarded replacement path. Manual catch-up rows already originate from the authenticated account listing and do not repeat that lookup. Signed malformed or unknown-account notifications are acknowledged as permanent drops; transient binding or queue failures remain retryable. The same 32-binding cap applies.

The timestamp-only comparison correction changes `processRouteSyncTask` only; it needs no data migration, index, secret, webhook-registration, destination-worker or frontend change. After an explicitly approved deployment, monitor `provider_route_content_unchanged` import skips and confirm that timestamp-only updates leave successful destination delivery times unchanged. A real route edit must still advance the saved source revision and deliver normally. Roll back the worker revision to restore the prior comparison without changing retained data.

Production setup must subscribe `SUUNTO_247_ACTIVITY_CREATED`, `SUUNTO_247_RECOVERY_CREATED`, and `SUUNTO_247_SLEEP_CREATED` to the canonical `receiveSuunto247Data` endpoint. Workout and Route notifications remain pointed at `insertSuuntoAppActivityToQueue` and `insertSuuntoAppRouteToQueue` respectively, all using the configured `SUUNTOAPP_NOTIFICATION_SECRET`. The retired `receiveSuuntoAppSleepData` endpoint must not be registered with Suunto. This repository change does not register provider webhooks or deploy Functions.

The canonical receiver uses [target-aware entrypoint loading](functions-entrypoint-loading.md) from its existing
`sleep/webhooks` owner module with 512 MiB. Its Gen 1 HTTP trigger, URL, 60-second timeout and notification secret are
unchanged; increasing memory and isolating startup do not alter signed admission, lifecycle fencing or queue behavior.

## Normalization

Suunto Health data is kept separate from workout FIT metrics and normalized Sleep sessions. The provider and source-record type remain explicit on every record.

| Suunto value | Unified Health representation | Decision |
| --- | --- | --- |
| `HR` | `heart_rate`, interval average | bpm |
| `HRExt.Min` / `HRExt.Max` | `heart_rate`, interval minimum/maximum | bpm |
| `HRV` | `heart_rate_variability`, interval sample | milliseconds |
| `SpO2` | `blood_oxygen_saturation` | Provider ratio multiplied by 100 to canonical percent |
| `Altitude` | `altitude` | meters |
| activity `StepCount` | `steps`, accumulated interval series | count; distinct from the daily statistic |
| activity `EnergyConsumption` | `total_energy`, accumulated interval series | joules divided by 4,184 to canonical kilocalories |
| daily `stepcount` | `steps`, provider daily total/average | canonical count |
| daily `energyconsumption` | `total_energy`, provider daily total/average | joules divided by 4,184 to canonical kilocalories |
| recovery `Balance` | `body_energy` | Provider ratio multiplied by 100 to canonical percent |
| recovery `StressState` | `stress_state` category | `1 relaxing`, `2 active`, `3 passive`, `4 stressful`; invalid sentinel `0` is omitted |

Missing values remain missing. Suunto can return complementary or corrected Activity/Recovery rows at one timestamp. Those rows merge per metric in provider response order: a later non-null value wins, while a later missing value or the Recovery `StressState` sentinel `0` cannot erase an earlier available measurement. Daily statistic nulls are ignored when a non-null value exists, while conflicting non-null values fail validation. Activity and recovery records are grouped by provider-local calendar date and UTC offset. A daylight-saving offset change therefore creates separate source records rather than pretending the whole local date used one offset.

Suunto Sleep can finalize one physical night under more than one `SleepId`. Persistence remains one normalized Sleep
record per provider ID; no ingestion-time rewrite or deletion is allowed. Dashboard, readiness, and aggregate MCP reads
build a canonical night at read time for non-nap records from the same provider account and wake date when records
overlap or their gap is at most 30 minutes. The displayed start uses Suunto's sleep-onset latency, sleep duration and
stages are summed, interruption and later onset time remain awake, the latest completed record supplies the score,
average sleep heart rate is averaged, minimum heart rate and maximum SpO₂ keep their extrema, and average HRV is
weighted by `AvgHRVSampleCount`. Conflicting HRV values without complete positive sample counts are unavailable. Gaps
over 30 minutes remain separate nights, and raw Sleep records remain available for auditing and session pagination.

Historical coverage is `unknown` because the provider does not assert completeness. The current provider-local date is `partial`. Activity and recovery observation freshness follows the latest accepted sample; daily statistics use the end of their bounded day. The expected refresh interval is 48 hours.

Daily statistics retain multiple devices as separate source records using a one-way device key derived from the provider account and Suunto source name. Activity and recovery feeds do not expose a device source in the documented sample shape, so those records deliberately have no device attribution.

## Ingestion and revision flow

```text
signed webhook ─> active UID bindings ─> durable ingress per UID ─> retryable fan-out ─┐
daily scheduler ────────────────────────────────────────────────┼─> sleepSyncQueue / suunto_health_poll
history import ─────────────────────────────────────────────────┘          │
                                                                            ▼
                                                                 lifecycle-fenced Suunto pulls
                                                                            │
                                                                            ▼
                                                                bounded mapper + Health writer
                                                                            │
                                                                            ├─ users/{uid}/healthSourceRecords
                                                                            ├─ users/{uid}/healthSampleChunks
                                                                            └─ users/{uid}/healthSyncState/SuuntoApp

signed Sleep webhook ─> indexed active UID bindings ─> one user-namespaced suunto_webhook queue item per UID
signed Workout webhook ─> indexed active UID bindings ─> one UID-namespaced workout queue item per UID
signed Route webhook ───> indexed active UID bindings ─> one UID-namespaced route queue item per UID
```

`scheduleSuuntoHealthSync` runs every 30 minutes so bounded 25-root account pages and retained-token pages can advance promptly, then its keyset cursor pauses for 24 hours after completing a production-wide sweep. The cursor's `global-v1` scope marker makes the first production-wide invocation ignore and overwrite the former staged position instead of inheriting its completed-sweep pause or abandoning its raw backend cursor fields. Each sweep refetches the rolling recent seven-day window for active connected accounts. Signed Activity/Recovery notifications durably stage local-day reconciliation before acknowledgement. The retryable ingress trigger places each window in a five-minute dispatch bucket keyed by UID, exact Suunto account and window, and captured credential/connection generations; matching notifications reuse one queued refetch. The admitting ingress owns immediate task creation and can retry its existing row even after the bucket closes; other ingresses merge their feed masks without re-enqueueing the same revision. Cloud Tasks starts that refetch just after the bucket closes, and a distinct notification arriving after dispatch begins gets a separate deterministic follow-up. Failed task admission remains durable and the queue dispatcher preserves the dispatch time on recovery. Webhook coalescing does not alter polling or history coverage. The existing Suunto history callable keeps its deployed name and cooldown; while the Health kill switch is enabled, new manual requests queue 28-day Sleep ranges for the first usable account and independent 26-day Health targets for every connected Suunto account. The Health targets leave one day of context on each side within the worker's existing 28-day request bound; all three feeds and the complete selected history remain required. The Connections overview calls it **Sleep & 24/7 Health history** with an **Import history** action. The focused history dialog still uses the availability response and falls back to Sleep-only wording and behavior when the Health kill switch is disabled. One request accepts at most eight connected Suunto accounts so a retained-account set cannot create an unbounded queue fan-out. The existing Sleep backfill continues to use its established first-usable-account behavior. Both history paths request from January 1, 2000; Suunto's documentation specifies 28-day request windows, not guaranteed availability back to 2000. The callable rejects ranges above 512 windows for either requested resource before claiming cooldown, merges manual Sleep and Health admissions by newest range end, admits at most four queue writes concurrently, and drains started writes before clearing cooldown on failure. Combined `queued` and `lastBackfillQueueItems` retain their Sleep-range meaning, while `healthQueued` records the independent per-account Health total. No immediate provider fan-out or new Function is introduced; existing workers and the scheduler own processing and recovery.

New connection-history runs additionally snapshot [batched Sleep/Health targets](connection-history-import.md#batched-suunto-sleephealth-targets): at most four 28-day Sleep or 26-day Health targets per admission, with contiguous exclusive queue boundaries and the existing padded Health pulls. Previously started coordinator runs retain their exact plans and receipt identities. The separate manual callable now aligns new Health admissions independently; it keeps scheduled dispatch and does not migrate existing queue rows or alter worker continuation handling. Synthetic stress testing shows fewer requests and quicker aggregate completion, but exposes slower short imports under saturation. The repository owner explicitly accepted this congestion tradeoff for PR #966 on 2026-10-28. The linked section retains the adverse cases and strict latency diagnostic, coverage requirements, compatibility, consumer-before-producer release, rollback and unchanged #830/#847 monitoring. No production rollout or provider replay accompanies implementation.

The short-lived, server-only schema-v5 ingress contains one already-bound Firebase UID, notification type, provider account ID needed to revalidate the credential, the account token generation, the current token-root OAuth revision, captured connection generations, bounded windows, receive time, processing status, and a seven-day TTL. Each schema-v3 reverse binding stores one UID, a one-way provider-account digest used for bounded shared-account lookup, its account token generation, and a server-set authorization source (`oauth_callback` or `provider_refresh`) behind a document key made from a separate one-way digest of the provider account and UID together; clients cannot read or write it. A schema-v3 row without recognized authorization provenance is rejected rather than grandfathered. After successful OAuth, QS keeps the new connection and removes other users’ matching credentials and bindings locally. This leaves the new Suunto authorization and each user’s imported history intact. The binding must match its exact token generation, but a retained Suunto account token is not required to equal the root's newest OAuth revision. Instead, webhook admission captures that current root revision as a separate durable lifecycle fence. The create transaction rechecks every candidate binding, exact token/root, service metadata, user root, and deletion tombstone. Unknown, disconnected, and deleting accounts therefore create no ingress row. Each ingress document ID is a one-way digest of the authenticated notification digest plus its bound UID, so exact retries collapse independently for every eligible connection; the raw notification and samples are not retained. The fan-out trigger also binds every completion or discard to the original Firestore create/update version. A delayed trigger from before disconnect cannot update or delete a same-ID ingress recreated by a later connection, while an ordinary retry of the same document remains idempotent. These documents are permanent leaves, so version-guarded document deletion is used instead of unguarded recursive deletion. Queue creation is transactionally fenced to the same per-user binding, token, root, and service-meta values, and the queue worker rejects a changed binding, token, root OAuth revision, or connection generation before provider I/O or embedded Sleep-payload mapping. Later same-day Activity or Recovery notifications share the active five-minute bucket, then receive a fresh refetch identity in the next bucket. A delayed ingress whose bucket already started receives its own notification-keyed follow-up, including when the earlier worker is active. Repeated poll/webhook/backfill work still resolves to deterministic Health source identities. Identical higher-order responses advance only the source record's maximum-observed revision watermark without rewriting sample chunks, and delayed distinct responses below that watermark remain stale. Provider source keys, account IDs, device source names, and revision tokens are hashed before Health persistence.

Each provider response is capped at 4 MiB and 10,000 normalized activity or recovery samples. These timestamp-keyed feeds can contain many duplicate or complementary rows: validate each row and merge non-null fields incrementally in provider response order, with a separate 100,000 raw-row CPU bound and no full duplicate parsed array. Distinct timestamp/offset keys remain capped at 10,000; invalid duplicate rows are not ignored. Activity, Recovery, and daily statistics are each capped at 256 mapped source records per invocation; daily statistics are additionally capped at 16 groups, 64 sources per group, and 64 samples per source. A pull includes one day of context on each side of its target and splits larger targets into 26-day segments, so no provider request exceeds 28 days and a range boundary cannot replace a previously complete local-day record with partial samples. Suunto's daily-statistics resource can include the current provider-local day beyond an older requested end date. The worker still validates every returned row against the response and shape bounds, then ignores any complete daily record that does not intersect the original target. Only full daily records intersecting that target are retained. Requests time out after 30 seconds. The request-owned timeout is logged as `failureCategory: transport_error` with the fixed `transportCode: ETIMEDOUT`, using the existing retry and monitoring paths. A provider 401 or 403 permits one guarded token refresh and one read retry per invocation; all provider response, URL, token, and datastore detail is replaced with an opaque error before logs, queue retry fields, or sync state are written.

Oversized item-count or decoded-byte responses trigger sequential, adaptive refetches: halve the target window and reapply the one-day context on both sides. Never truncate samples or remove the normalized-sample/download bounds. Only the typed cardinality error or a sanitized request error carrying the explicit byte-limit classification permits splitting; malformed values, ordinary transport failures, and lifecycle changes still fail normally. Splitting stops when the target is at most one day. Each invocation completes only the first bounded target window, validating all three feeds before returning any results. It permits at most 64 Health HTTP attempts (including a post-401/403 retry), starts no new pull after four minutes, and retains at most 768 distinct normalized source records / 16 MiB of serialized results.

The worker writes each window's Health source records through bounded transactions of at most eight independent records.
One transaction reads the user/deletion, credential, binding, root, connection, and live queue-revision guards once, then
applies the existing per-record stale, unchanged, conflict, chunk-replacement, and revision-watermark rules. Duplicate
source identities stay sequential, and a group that exceeds the modeled write-byte or operation ceiling splits into
smaller transactions that recheck every guard. Each credential-rebase attempt covers exactly one transaction, so a
rotation between split transactions retries only the uncommitted group. After every record for that window is written, the worker transactionally stores `suuntoHealthProgress` on the **existing** `sleepSyncQueue` row: next target timestamp, learned target width, opaque authority digest, cumulative write counts, and latest observed timestamp. The transaction rechecks deletion, ownership, original range, queue revision/worker lease, credential, binding, root, and connection fields. It resets retries only on forward progress and creates a new queue revision for immediate handoff through the existing task queue; the scheduled dispatcher recovers failed enqueues or dispatch-marker writes. Retries use the learned width and resume at the saved cursor, retaining context overlap but not restarting completed target windows. A failed write/checkpoint cannot advance the cursor, stale workers cannot checkpoint or finalize replacement revisions, and reconnects cannot adopt prior authority. The parent job and Health sync state report success only after the final window; an empty final window preserves earlier observation freshness. No new Functions, queues, raw-payload staging collections, or migration are required. Every adaptive request retains the original deletion/credential/lifecycle checks. Irreducible limits still fail closed with sanitized `response_item_limit`, `response_byte_limit`, `pull_budget`, or `result_budget` telemetry. Progress logs contain only counts and window durations; request-failure logs expose only the allowlisted error category and validated HTTP status, never response bodies or credentials.

## Lifecycle and deletion

Background activity-history admission also respects independent retained-account/root generations. It verifies the
existing provider-authorized binding before admitting a different-generation token and snapshots both values
privately, rather than requiring reconnect or rewriting the completed migration. Missing scalar account identity
can be recovered only from an unambiguous owner-scoped candidate; the exact account, token, root and connection
remain pinned through coordinator/child execution and retry. Older runs retain their original fences. See
[manual history compatibility and release order](connection-history-import.md#manual-activity-imports-suunto-coros-and-wahoo).

Every request and write is fenced to the original account token document credential, the token root's captured OAuth lifecycle revision, connection state, and connection generation. Immediately before each provider data request, and before an OAuth refresh request when one is needed, one fresh Firestore transaction reads the binding, account token, token root, service metadata, user root, and deletion tombstone together; a data-request result is never reused across provider calls. This preserves the deleted-user skip, disconnect, reconnect, credential-rotation, binding, and account-generation checks without separate duplicate reads at the same request boundary. The connection UI reads a backend-maintained service-metadata projection containing only retained account identity and connection time; credentials and lifecycle generations are never projected. The production projection backfill completed and converged in September 2026. The frontend reads connection accounts exclusively from service metadata, an explicit empty projection is authoritative, and Firestore Rules deny every browser read and write against the Suunto token root and descendants. Suunto can retain multiple account tokens, so an account token is not required to own the root's latest OAuth generation; all retained accounts remain usable while the captured root revision stays unchanged. A completed OAuth connection rotates that root revision and invalidates in-flight work across the account set without silently excluding older connected accounts. All active connections that predated these lifecycle generations were provider-verified and upgraded before the migration scheduler was retired. If provider-pull recovery encounters missing lifecycle authority, it may upgrade it only from an existing provider-authorized binding or after a fresh forced refresh whose provider identity matches the exact account; local token data alone cannot authorize the change. Existing nonempty generations are preserved, retained account generations remain independent from the newest root revision, malformed state fails closed, and deletion or disconnect prevents every recovery write. Same-generation access/refresh-token rotation is not an authority change: if a guarded write observes only that rotation, the worker atomically recaptures the live credential, verifies that binding, account generation, root revision, connection generation, and deletion state are continuous, and retries the write a bounded number of times. Repeated rotation stays retryable instead of permanently acknowledging the queue row; reconnect, disconnect, binding removal, or deletion still fails closed. The worker checks account deletion before token resolution, before every provider request, and through the shared Health writer transaction. A stale worker cannot adopt a later OAuth connection.

Connected and reconnect-required Suunto transitions mirror `ready` or `reconnect_required` into Health sync state for every connected user using a durable generation-keyed repair marker. Token-root deletion supersedes a pending projection while proving the root is absent, then projects `disconnected` unless current service metadata authoritatively owns reconnect-required. The scheduled lifecycle repair scans both COROS and Suunto markers.

Ordinary Suunto disconnect retains imported Workout, Route, Sleep, and Health history but stops new work. Before calling Suunto, QS looks up legacy connections with the same Suunto username. After a successful revocation, QS removes those local credentials and bindings without another provider call. Cleanup skips credentials replaced during revocation. Failed revocations leave the other connections alone. Duplicate cleanup is best effort, and a standalone `invalid_grant` does not trigger it. Guarded cleanup also removes pending webhook ingress and UID-owned queue rows, including live `routeSyncQueue` work and its `failed_jobs` copies. The route-import worker revalidates the exact source connection before reading an unchanged saved route, before uploading a new original, inside the route-persistence transaction after provider I/O, and again immediately before enqueueing downstream route delivery. Before any GPX upload, the worker transactionally creates a backend-only reservation in top-level `routeOriginalFileCleanup`, after rechecking the account-deletion guard and exact source fence. The reservation records the one random object path and remains leased beyond the 540-second worker lifetime. If reservation persistence fails, no upload occurs. A rejected Storage upload is treated as ambiguous: the worker may attempt immediate deletion, but it neither releases nor accelerates the reservation because the object can become visible afterward. A known post-upload, pre-commit rejection makes three bounded Storage deletion attempts and accelerates that same reservation. If the transaction callback completed but its commit response is ambiguous, the worker preserves both file and reservation so delayed reconciliation can prove whether the route committed before touching Storage. A retry-enabled update trigger plus `redriveRejectedRouteOriginalCleanup` every 30 minutes prove the object is not referenced by the committed route, delete it, and only then delete the permanent-leaf reservation. Failed rows move behind a 30-minute retry time, so a persistent oldest failure cannot monopolize the bounded scan. A crash or failed acceleration cannot lose the path, and a failed post-commit reservation release preserves the committed original while discarding only the stale reservation. Account cleanup invokes the same reconciler from outside `users/{uid}` without deleting an active lease, so it neither recreates user descendants nor races an in-flight upload; the scheduled scan finishes any leased row after expiry. Malformed tasks are discarded without touching Storage. The persistence check uses the originally captured fence, so a disconnect or reconnect that wins during export/parsing prevents route, provenance, processing, and quota writes while any previously stored original remains intact. It carries the UID connection generation, exact account-token generation, and root OAuth revision into the downstream queue; queue admission rechecks them in its write transaction, and the delivery worker rechecks them when claiming and immediately before provider delivery. Work that races cleanup or reconnect therefore fails closed against the lifecycle that authorized it. Account deletion additionally queries and recursively deletes any reverse binding still owned by the UID, then removes the Suunto token subtree, every matching workout, route, `suuntoHealthWebhookIngress`, `sleepSyncQueue`, and DLQ row (including `suunto_health_poll`), and recursively removes imported user data under `users/{uid}`. Binding removal is ownership-guarded and also generation-guarded where cleanup can race credential replacement, so delayed cleanup cannot delete a newer credential binding for the same user. The ingress trigger rechecks the live kill switch, exact token binding, connection state, and account-deletion guard before fan-out. Malformed, disabled, unbound, deleting, or lifecycle-skipped ingress is deleted only if its original Firestore version is still current; only successful fan-out retains a processed row until TTL. Successful completion is likewise version-guarded, so concurrent cleanup or reconnect cannot recreate, complete, or delete a replacement ingress document. TTL is only a fallback for successfully processed or transiently stranded operational rows. Deletion-aware completion, retry, and DLQ transitions cannot recreate removed work.

### Queued work after disconnect

Owned workout, Sleep poll/webhook and Health jobs whose credentials disappeared after a confirmed completed
disconnect finish as `processed=true`, `resultStatus=skipped`, `skippedReason=service_disconnected`, not a new dead
letter. Confirmation requires cleared connection state with a generation, a revisioned empty account projection,
and no token children under that same Firebase owner. Suunto may retain an empty OAuth root. Another remaining
account, incomplete metadata, pending disconnect or reconnect-required state retains the existing missing-token
failure; no other owner's/account's token is substituted. Legacy unowned work is unchanged.

Existing completion guards reject replaced/completed/removed rows and account deletion; Sleep also preserves lease
ownership. Firestore failures stay retryable. INFO intent/HTTP acknowledgement is not a committed skip: inspect the
queue result or post-commit monitoring. Existing import (#829) and Health/Sleep (#830) metrics cover this unchanged;
no monitoring resources, retry policy, cleanup, frontend or MCP/Training contract changes. Help's existing disconnect
and history-retention guidance remains accurate. After separate approval deploy only `processWorkoutTask` and
`processSleepSyncTask`. Rollback restores their previous artifacts; neither rollback nor reconnect reopens completed
skips. Existing failed jobs are not replayed or removed.

## Operations and rollback

### Planned-workout Guides

Training #650 reuses the existing Suunto OAuth client ID/secret, connected-user tokens and `SUUNTOAPP_SUBSCRIPTION_KEY`,
as described by the [official Guides authentication workflow](https://apizone.suunto.com/how-to-use-suuntoplus-guides-api).
The existing subscription must have Guides access; no separate Guides key or OAuth application is required by QS.
Activity, route, Sleep and Health credential bindings remain unchanged. Guide delivery runs in the
existing Training worker, not these Health queues. Its public connected-Pro availability, exact app-name configuration, rolling dated
Guide window, truthful visibility messaging and positive cloud-record reads used only for uncertain-create recovery are documented in
[Training workspace](training-workspace.md#suuntoplus-guide-delivery-650). A Guide hidden or removed in Suunto can remain
visible through the partner API. Do not infer app/watch visibility from API acceptance or presence, or cloud deletion from
unpinning, eviction, an ownership-related 404 or an unstable inventory scan. #710 therefore keeps negative classification
and automatic missing-Guide repair disabled. Suunto may clean hidden Guides after a later account reconnect; that is
provider-managed cleanup, not a normal action QS asks a user to perform. No assumed subscription quota or separate
certification process is introduced.

Each authored workout keeps its canonical Sports Lib sport. The Guide serializer maps the manual editor's Running,
Trail Running, Treadmill, Cycling, Mountain Biking, Indoor Cycling, E-Biking, and Hand Cycle choices to Suunto's
documented activity recommendations. E-Biking recommends both Suunto E-biking and E-MTB because the canonical source
type does not split them. Cycling is not silently widened to Mountain Biking; the user selects Mountain Biking on the
workout when the Guide should be offered for that exercise profile. This changes neither recorded FIT ingestion nor
the Health/Sleep paths in this document.

Imported FIT files can retain QS-owned Guide/session correlations in the private event child
`trainingCompletionEvidence/suunto`. Browsers and MCP cannot read it; event/account deletion removes it. It is evidence
for future #651 matching, not an automatic completion decision. Original FITs and existing recorded activity totals
are unchanged. Ordinary disconnect retains imported history and may leave provider-held Guides; use Stop sync first to
request removal of eligible future Guides while access remains valid. API presence cannot verify their app/watch visibility
after that request. No new webhook endpoint is needed.

### Sleep and Health

The existing Sleep queue/Cloud Task worker carries both Sleep and Health work. Admin Queue Monitor labels it **Sleep & Health Sync** and exposes the existing pending, retry, lag, provider, and DLQ views. Health queue documents remain distinguishable by `type: suunto_health_poll` and `healthTrigger: poll | webhook | backfill`. Operations must also monitor failures and aging unprocessed documents for `fanOutSuuntoHealthWebhookIngress`; Eventarc retries transient fan-out or version-guarded delete failures, while successfully processed ingress remains short-lived until TTL cleanup.

Each task that enters Suunto Health queue processing emits one `[HealthSync][Suunto] Feed telemetry` summary. Its allowlisted `feeds.activity`, `feeds.statistics`, and `feeds.recovery` counters report HTTP requests, request-only elapsed milliseconds, successes, 401 responses, other failures, source-record write results (`written`, `unchanged`, `stale`), and sample chunks written/deleted. Chunk counts show storage churn, not total Firestore operations. Counts include actual 401/403 read retries and adaptive subrequests; a partial failed invocation retains the attempts it made. Write counts cover only that invocation, not earlier continuation windows. `healthTrigger` separates webhook, poll, and backfill. For webhooks, `webhookFeedMask` is `1` for Activity, `2` for Recovery, `3` when both notifications shared a queued refetch, and `0` for legacy or unknown provenance. A notification that cannot merge before the worker claims the row gets a deterministic follow-up. The worker claim also refreshes the mask from the current queue row. The mask is observation-only: a successful window still fetches all three feeds. The ingress completion summary also records the allowlisted notification type. Correlate feed telemetry with `[SleepSyncTaskWorker] Invocation summary` by Cloud Logging execution ID, then compare invocation counts and Cloud Run billed instance time; summed request or invocation milliseconds are not billed CPU time. Logs contain no provider payload, account identity, request URL, or credential. Use a representative full-pull observation period to check whether proposed feed exclusions would miss changed records; the seven-day rolling poll does not prove recovery of older corrections.

When a successful JSON response is not the expected top-level array, `[HealthSync][Suunto] Unexpected response type.` logs a WARNING with only the fixed `feed`, JSON `responseType`, validated `providerStatusCode`, and actual decoded `responseBytes` from the existing bounded read. It does not log response fields, Health values, headers, URLs or credentials, and does not serialize the payload again. Correlate it with the existing validation error by execution ID. Validation, authorization recovery, queue retries and monitoring coverage remain unchanged; the existing Health/Sleep retry-transition metrics and alerts remain authoritative, so this diagnostic does not add another failure count or alert policy.

The shared Health writer overlaps independent lifecycle-field reads inside each existing record or sync-state
transaction. Repeated references still share one snapshot. All started reads settle before the transaction returns,
then guard order determines the first mismatch or opaque read failure, preserving skip/retry decisions. An early
mismatch can therefore start additional guard reads, but never permits a write. Account-deletion, credential,
queue-revision and stale-source checks retain their boundaries. This changes neither feed selection nor the
five-minute webhook bucket, daily reconciliation, history coverage or retry budgets. Existing Health/Sleep latency,
retry, failure and DLQ signals cover the change without new telemetry or monitoring configuration. Local delayed-read
benchmarks describe batch latency, not measured production CPU or euro savings.

Production operations:

1. Confirm the Suunto production entitlement covers all three pull resources and both webhook notification types.
2. Keep `SUUNTO_HEALTH_SYNC_ENABLED` true. There is no Suunto Health UID allowlist.
3. Keep Firestore Rules deployed so every browser read and write against the Suunto OAuth tree, bindings, and maintenance-state collections remains denied. Connection UI reads only the bounded owner-readable service metadata projection.
4. New OAuth callbacks must create the binding, token generation, root generation, and connected service metadata atomically. Provider-pull queue work may perform the same provider verification on demand if a binding is unexpectedly missing, but embedded Sleep webhook payloads always fail closed until a pre-existing authorized binding is present. Provenance-less bindings remain ineligible.
5. Deploy and monitor `scheduleSuuntoSleepSync`, `scheduleSuuntoHealthSync`, the shared dispatcher/worker, `cleanupRejectedRouteOriginalFile`, `redriveRejectedRouteOriginalCleanup`, `fanOutSuuntoHealthWebhookIngress`, `receiveSuunto247Data`, `insertSuuntoAppActivityToQueue`, and `insertSuuntoAppRouteToQueue`. Activity, Recovery, and Sleep 24/7 webhook notifications point at `receiveSuunto247Data`.
6. Verify poll, webhook, history, bounded 401/403 refresh, reconnect, disconnect, and account deletion. The Health cursor advances at most 25 canonical roots per 30-minute invocation before applying the normal 24-hour completed-sweep pause.
7. Monitor queue age/retries, malformed per-user bindings, opaque error categories, Health sync timestamps, validation rejects, provider rate-limit responses, Firestore read volume, worker duration, and transaction aborts. After a Health-writer batching release, verify that record-level completion logs and cumulative queue counts remain aligned. Use the kill switch for rollback; do not delete accepted queue or Health data.

The bounded writer needs no schema, index, Rules, or data migration; rolling the Functions revision back restores the one-record transaction path while leaving accepted records and queue cursors valid. Emergency rollback sets `SUUNTO_HEALTH_SYNC_ENABLED` to false and deploys the affected Functions. New schedules and webhooks then stop Health work, already queued Health rows are acknowledged as provider-disabled without calling Suunto, and the availability callable makes the History Import UI sleep-only even when an older Health sync-state document remains. Existing imported Health data remains until account deletion; Sleep continues independently.

## Optional history on connection

For eligible Pro connections and reconnections, **Import history from this service** defaults to **All available history**. Users can shorten the range to 30 days, 90 days, 1 year, or 2 years. Clearing the checkbox connects without starting history. The server accepts a durable run only after successful authorization; users can keep using the app or close the page. Progress and recoverable retries appear on Connections, independently of connection status. Existing cooldowns and permissions apply, and no automatic import continues earlier than the selected boundary.

Suunto imports activities, Sleep and supported 24/7 Health through the existing queues. Automatic activity admission uses the same Firebase-owner-scoped identity as live webhooks and binds only the newly authorized account.

See [connection history import](connection-history-import.md) for the shared architecture, capability-registration requirements and backend-first release order. Manual History Import retains its existing range and response contract.

## Activity sending workspace

One-time recorded-activity sending now links from Connections to the dedicated, owner-only `/send-activities` workspace. It supports reviewed local FIT/FIT.gz and eligible retained QS originals, enforces Pro before new preparation/delivery, and retains results across navigation/reload. Existing automatic delivery and route tools keep their separate settings and contracts. See [the activity workspace lifecycle](activity-sending-workspace.md) for account pinning, bounded staging, recovery, stopping, deletion and release verification.
