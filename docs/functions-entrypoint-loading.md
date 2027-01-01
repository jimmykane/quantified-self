# Firebase Functions target-aware entrypoint loading

The current target region for every exported Function is Frankfurt (`europe-west3`). See the [backend region migration runbook](backend-region-migration.md) for deployment ordering and the London retirement. The complete entrypoint check asserts the region of every export. Historical rollout evidence records the region used at the time.

The Functions package runtime main is `functions/src/index.ts`; the complete deployed-function registry lives in
`functions/src/full-entrypoint.ts`. Google sets `FUNCTION_TARGET` to the exported handler name when it starts a deployed
function container. The runtime main uses that value to load the requested handler without evaluating the complete backend
registry. Every source-defined export has an isolated loader. None relies on the full-backend fallback during normal runtime startup.

## Loading paths

`functions/src/index.ts` has two paths:

- A recognized optimized target loads its provider module and exports the original Firebase function object under the
  requested name. Keeping the original object preserves trigger metadata, region, secrets, runtime generation, memory,
  timeout, concurrency and IAM configuration.
- Discovery, an absent target and an unknown target load `functions/src/full-entrypoint.ts`. This is the complete export
  surface used before target-aware loading and remains the safe fallback for Firebase CLI discovery, new functions and
  targets that have not been registered. CI rejects missing or stale loaders before deployment.

Firebase discovery modes (`FUNCTIONS_CONTROL_API` and `FUNCTIONS_MANIFEST_OUTPUT_PATH`) always take precedence over an
inherited `FUNCTION_TARGET`. This prevents a developer or CI environment variable from reducing the deployment manifest
to a single optimized function.

Firebase Admin initialization lives in `functions/src/bootstrap.ts` and runs before either path. It remains idempotent,
uses the migrated EU Storage bucket and configures Firestore to ignore undefined properties.

The initial deployed canary included:

- `getSuuntoAPIAuthRequestTokenRedirectURI`
- `requestAndSetSuuntoAPIAccessToken`

`receiveSuunto247Data` also loads directly from `sleep/webhooks` and exposes only its original Gen 1 HTTP handler.
It uses 512 MiB, retains the 60-second timeout and `SUUNTOAPP_NOTIFICATION_SECRET` binding, and avoids loading the
complete entrypoint, MCP, AI and admin handlers. Signed webhook admission and durable queue staging are unchanged.
Its deployment does not migrate the endpoint to Gen 2 or change the provider's registered webhook URL.

The target map also isolates all 11 exports from `functions/src/admin/marketing/handlers.ts`, including the
`trackMarketingDelivery` Firestore trigger. That trigger observes updates to the shared `mail/{mailId}` collection even
when the updated email is not part of a marketing campaign. Its existing 256 MiB memory limit is unchanged; this routing
change needs a separately approved deployment and production memory check. The former `projectEventTagCatalog` endpoint
has since been retired and is excluded from discovery. Targets absent from the map use the complete entrypoint.

## History-import notification isolation

`sendHistoryImportNotification` loads directly from `web-push/history` and is the 193rd discovery export.
Its Gen 2 Firestore written trigger observes `connectionHistoryImports/{runId}` with retry enabled, 256 MiB,
30 seconds, concurrency 20, maximum two instances, zero minimum instances and `europe-west3`. This sender, the activity-sync sender
and the existing self-test sender bind `WEB_PUSH_VAPID_KEYPAIR`; admission callables/workers do not bind it.
The compiled check verifies exact descriptor equality with full discovery and these resource/trigger options.

Three isolated Node 22.23.3 cold imports on 2026-11-03 measured a median 239 ms, 88.1 MiB RSS and one export
(1,017 loaded modules). These are local import measurements, not deployed latency or delivery guarantees.
No provider worker, task queue or schedule changes. See the [Web Push runbook](web-push-notifications.md#manual-history-import-completion)
for durable at-most-once attempts, lifecycle fences, monitoring and separately authorized deployment/activation.

## Activity-sync notification isolation

`sendActivitySyncNotifications` is the 194th discovery export and loads directly from `web-push/activity`.
It is a Gen 2 UTC minute scheduler in `europe-west3`, 256 MiB, timeout 120 seconds, concurrency one,
maximum one instance, zero minimum instances, Scheduler retry count zero and only `WEB_PUSH_VAPID_KEYPAIR`.
The compiled check compares its full-discovery descriptor and resource/trigger options. It queries bounded private
pending batches; provider imports call the admission helper without loading the sender or binding a signing secret.
Three isolated Node 22.23.3 cold imports on 2026-11-03 measured median 202 ms, 88.1 MiB RSS, 990 modules and one export;
these local startup measurements do not establish deployed latency.
The [Web Push runbook](web-push-notifications.md#activity-rollout-and-rollback) lists all changed runtime owners and
requires separately authorized deployment, index readiness, monitor activation/readback and production testing.

## Activity-delivery notification isolation

`queueActivitySendNotification` and `queueAutomaticDeliveryNotification` load from `web-push/delivery-admission`.
Both are retry-enabled Firestore write triggers in europe-west3 with 256 MiB, a 60-second timeout, concurrency ten,
max two and min zero. The manual trigger binds the VAPID key to deliver the result directly. The automatic trigger
groups failures for `sendActivitySyncNotifications`, the shared worker in `web-push/activity`.
The compiled descriptor check covers isolated equivalence; the [delivery runbook](web-push-notifications.md#delivery-rollout-and-rollback)
requires separately authorized deployment, index readiness, monitor activation/readback and production testing.

## Derived-metrics observer isolation

`observeDerivedMetricsHealth` loads directly from `derived-metrics/monitoring-schedule`. This new Gen 2 read-only
observer uses 512 MiB, 60 seconds, maximum one instance, `europe-west3`, and `*/15 * * * *` UTC, with no secrets or
minimum warm instances. Its lightweight canonical-kind dependency excludes Sports Lib, derived builders, Cloud Tasks,
the complete entrypoint, MCP, AI and admin handlers. Full discovery includes the new target; the compiled check
compares its isolated Firebase descriptor against fresh discovery and verifies its explicit runtime/schedule options.
Existing ingress/calculation handlers retain their original resources, triggers, retry and claim/publication behavior.
The [Training runbook](training-workspace.md#derived-metrics-cloud-monitoring-831) owns the sample bounds, metrics,
costs, exclusions, tests and separately approved deployment/activation steps. No production changes follow from tests.

## Admin handler isolation

The remaining 16 exports from `functions/src/admin/index.ts` now load from their direct owner modules: users, queues,
reparse settings, dashboard history, trends, maintenance, impersonation, financials and subscription gifts. Together with
the 11 already isolated marketing exports, every admin export has a target-aware loader. The dynamically named
`retrySportsLibReparseHeavyJob` export retains its existing Firebase name and handler object. No callable behavior,
admin authorization, App Check, scheduled work or resource limit changes.

The users module legitimately imports MCP OAuth account helpers, and `getFinancialStats` legitimately imports BigQuery
for the admin billing view. The entrypoint check permits those dependencies only for their respective owners, while
rejecting unrelated admin modules, Genkit and the complete entrypoint. It also checks every admin export for loader
coverage and verifies each of the 16 newly routed endpoints' generation, region, trigger, memory, timeout, instance
settings and secret bindings. The dashboard snapshot retains its `10 0 * * *` UTC schedule and retry configuration;
financials retains `STRIPE_SECRET_KEY`, and both subscription-gift callables retain `STRIPE_ADMIN_BILLING_KEY`.

On 2026-10-06, three isolated Node 22.23.3 cold-import runs per target measured a 1,015 ms, 245.7 MiB RSS median
for the full entrypoint. Across the 16 new admin targets, the median of their three-run medians was 303 ms and
111.4 MiB RSS; `getFinancialStats`, which needs BigQuery, measured 406 ms and 135.4 MiB. Discovery still exposes
168 endpoints, and all 16 Firebase endpoint descriptors matched a pre-change snapshot byte-for-byte. These are local
import measurements, not production latency or billing savings. After a separately approved deployment, compare
production startup latency, billable CPU, memory, invocation counts and errors over matched complete days.

`mcpApi` loads directly from `mcp/server`, without the full entrypoint, Genkit, BigQuery or unrelated admin handlers.
Its existing Gen 2 HTTP endpoint remains in `europe-west3` with 1 GiB memory, a 120-second timeout, concurrency 4,
unchanged instance settings and `MAPBOX_ACCESS_TOKEN`, `SUUNTOAPP_GUIDE_OWNER` and `GEMINI_API_KEY` secrets. The existing AI credential is used only by the explicitly approved native benchmark generation path. Genkit remains lazily loaded; ordinary reads keep the same startup boundary and do not keep a paid instance warm. Production deployment remains separately approved.

## Ingestion worker isolation

The loader also routes these existing Gen 2 functions directly to their owner modules:

| Target | Owner module | Preserved runtime and trigger |
| --- | --- | --- |
| `processSleepSyncTask` | `tasks/sleep-sync-worker` | 1 GiB, 540 seconds, Cloud Tasks |
| `processWorkoutTask` | `tasks/workout-processor` | 1 GiB, 540 seconds, Cloud Tasks |
| `uploadActivity` | `events/upload-activity` | 4 GiB, 2 CPUs, 3,600 seconds, HTTP, concurrency 1, max instances 20 |
| `fanOutSuuntoHealthWebhookIngress` | `suunto/health-webhook-ingress` | 512 MiB, 120 seconds, Firestore document created, concurrency 1, max instances 50 |

All four retain `europe-west3`, their original Firebase handler objects and their secret bindings. Both task workers
retain 10 attempts, 4 doublings, 900–14,400-second backoff, and unspecified task rate limits. The fan-out trigger retains
`suuntoHealthWebhookIngress/{ingressID}` and retries. Authentication, provider requests, correction/reconciliation
coverage, queue processing, writes and telemetry continue through the existing handlers.

This internal import change has no effect on MCP contracts, Training planning or user-facing help. No additional
instances are kept warm and runtime resources are unchanged.

## Health/Sleep backfill and dispatcher isolation

The remaining two #830 handlers now load directly from their existing owner modules, so all three affected
Health/Sleep functions have target-aware loading:

| Target | Owner module | Preserved runtime and trigger |
| --- | --- | --- |
| `processGarminHealthBackfillTask` | `tasks/garmin-health-backfill-worker` | Gen 2, 512 MiB, 1,800 seconds, Cloud Tasks |
| `dispatchSleepSyncQueue` | `sleep/dispatcher` | Gen 1, 256 MiB, 300 seconds, maximum one instance, `*/30 * * * *` |

Both retain `europe-west3` and the original Firebase handler objects. The backfill worker keeps its Garmin client
ID/secret bindings, 10 attempts, 4 doublings, 900–14,400-second backoff, one concurrent dispatch and one dispatch
per second. The dispatcher keeps no secrets and its default time-zone/retry settings. Neither gains explicit CPU,
minimum-instance or concurrency settings. This is startup isolation, not a Gen 2 migration of the scheduler or
an increase in its memory limit. Processing, lifecycle guards, account deletion, acknowledgement, retries and
single-task pacing continue through the unchanged handlers.

The compiled check captures their complete endpoint/trigger descriptors before importing the full registry and
compares them with a separate fresh discovery process. It also checks both inherited-target discovery modes,
standalone secret validation and the absence of the full entrypoint, Genkit, BigQuery, MCP and admin handlers.
Monitoring coverage is **unchanged**: #830 still uses `cloud_function` for the dispatcher and `cloud_run_revision`
for both workers. No dashboard, metric, policy, provider availability, Help or MCP contract change is needed.
Deployment and #830 monitoring activation/readback remain separately approved operational work.

## Recorded-activity delivery dispatcher isolation

`dispatchActivitySyncQueue` loads directly from `activity-sync/dispatcher`, alongside
the already isolated `processActivitySyncTask` worker. The dispatcher remains Gen 1
in `europe-west3`, 256 MiB, 300 seconds, maximum one instance, no secrets and
`*/30 * * * *` with unchanged default time-zone/retry settings. The original Firebase
handler object is preserved; full discovery still exposes 168 endpoints. This is not
a scheduler generation migration or a memory increase.

The compiled check compares isolated endpoint/trigger descriptors with fresh full
discovery and verifies both inherited-target discovery paths, standalone secrets and
absence of the complete entrypoint, Genkit, BigQuery, MCP and admin modules. #832's
telemetry uses `cloud_function` for this dispatcher and `cloud_run_revision` for the
worker. Monitoring is additive; existing delivery, cleanup, polling, retry and claim
behavior stays unchanged. Both handlers were deployed with separate approval on
8 October 2026 and passed active-state/configuration readback. Cloud alert activation
still requires separate approval. See [recorded-activity delivery monitoring](activity-delivery-monitoring.md).

Three local Node 22.23.3 cold-import runs on 2026-10-08 measured medians of 1,098 ms /
239.2 MiB RSS for full discovery, 365 ms / 120.7 MiB for `processActivitySyncTask`,
and 378 ms / 127.1 MiB for `dispatchActivitySyncQueue`. Isolated handlers each exported
one Function (1,439 / 1,421 loaded modules), versus 168 exports / 3,154 modules in full
discovery. These are local import measurements, not production latency, memory or
billing guarantees; no memory/runtime limit was changed.

## Recorded-activity import dispatcher isolation

The four existing source-queue dispatchers load directly from their shared owner module, `queue`, and export only
the requested original Firebase handler. They remain Gen 1 scheduled functions, not Gen 2 migrations:

| Target | Memory | Timeout |
| --- | --- | --- |
| `parseGarminAPIActivityQueue` | 1 GiB | 540 seconds |
| `parseSuuntoAppActivityQueue` | 1 GiB | 540 seconds |
| `parseCOROSAPIWorkoutQueue` | 256 MiB | 300 seconds |
| `parseWahooAPIWorkoutQueue` | 1 GiB | 540 seconds |

All four retain `europe-west3`, maximum one instance, `*/30 * * * *`, default time-zone/retry settings and no secret
bindings. Minimum instances, CPU and concurrency remain unspecified. The shared dispatch implementation and its
provider-processing dependencies remain in `queue`; this isolates the full application registry without introducing
a competing dispatch path or claiming a dependency-free scheduler. The original capacity limit, task spreading,
revision/connection/deletion guards, dispatch recovery and #829 observations are unchanged. Discovery and standalone
secret validation still expose the complete registry even with any of these targets inherited.

Monitoring coverage is **unchanged**: #829 still filters these dispatchers as `cloud_function`, and the Gen 2 worker
as `cloud_run_revision`. Existing metrics, dashboard and policies remain valid; activation/readback remains #829's
separate operational step. Help was reviewed; this internal loading change needs no user-facing copy. There is no
MCP tool, schema, scope, consent, projection, provider action or bundled-skill change.

## Scheduled maintenance isolation

Four existing Gen 2 scheduled functions load directly from their owner modules:

| Target | Owner module | Preserved runtime options |
| --- | --- | --- |
| `scheduleSuuntoHealthSync` | `sleep/polling` | 512 MiB, 300 seconds |
| `scheduleSuuntoSleepSync` | `sleep/polling` | 512 MiB, 300 seconds |
| `redriveRejectedRouteOriginalCleanup` | `routes/rejected-original-cleanup` | 512 MiB, 540 seconds, max instances 1 |
| `retryPendingServiceDisconnects` | `schedule/retry-pending-service-disconnects` | 512 MiB, 300 seconds |

All four retain `europe-west3`, their original Firebase handler objects, the `every 30 minutes` schedule and existing
time-zone and retry defaults. CPU, concurrency and minimum-instance options remain unspecified. Only the disconnect
retry job binds secrets: the existing client ID and client secret for COROS, Garmin, Suunto and Wahoo. Polling windows,
cursor progression, correction/reconciliation coverage, cleanup and disconnect recovery continue through the same
handlers. The internal loading change has no MCP, Training planning or user-facing help impact.

## Connection projection and Garmin Health isolation

Three more existing functions load directly from their owner modules:

| Target | Owner module | Preserved runtime and trigger |
| --- | --- | --- |
| `projectSuuntoConnectionOnTokenWrite` | `service-connection-account-projection` | Gen 2, 512 MiB, Firestore document written, concurrency 10, max instances 20 |
| `projectGarminConnectionOnTokenWrite` | `service-connection-account-projection` | Gen 2, 512 MiB, Firestore document written, concurrency 10, max instances 20 |
| `receiveGarminAPIHealthData` | `sleep/webhooks` | Gen 1, 1 GiB, 60 seconds, HTTP |

All three retain `europe-west3` and their original Firebase handler objects. The token projections retain retries and
their respective `suuntoAppAccessTokens/{userID}/tokens/{tokenID}` and `garminAPITokens/{userID}/tokens/{tokenID}` paths.
Their timeout, CPU and minimum-instance options remain unspecified; neither binds secrets. Projection bounds, revision
ordering, safe account fields and transaction-owned account-deletion checks continue through the same implementation.
The COROS projection also uses this owner module through the complete-coverage follow-up below.

The Garmin receiver retains only `GARMINAPI_WEBHOOK_SECRET`, its existing instance defaults, webhook authentication,
payload validation and durable queue staging. Its generation and registered webhook URL are unchanged. No provider
request, feed selection, reconciliation, retry, write, telemetry or MCP contract changes are introduced. The app help
and connected-service content were reviewed; this internal startup change has no user-facing or Training planning impact.

## Activity, route and event cleanup isolation

Three more existing Gen 2 functions load directly from their owner modules:

| Target | Owner module | Preserved runtime and trigger |
| --- | --- | --- |
| `processActivitySyncTask` | `tasks/activity-sync-worker` | 1 GiB, 540 seconds, Cloud Tasks |
| `processRouteSyncTask` | `tasks/route-sync-worker` | 1 GiB, 540 seconds, Cloud Tasks |
| `cleanupEventFile` | `events/cleanup` | 1 GiB, 300 seconds, Firestore document deleted, concurrency 5, max instances 10 |

All three retain `europe-west3` and their original Firebase handler objects. Both workers retain 10 attempts,
4 doublings and 900–14,400-second backoff. Activity sync uses an explicit global cap of 10 concurrent dispatches and
250 dispatches per second; route sync keeps unspecified task rate limits. Activity sync binds only its existing COROS,
Suunto API and Wahoo secrets; route sync binds only its existing Suunto API secrets. CPU and minimum-instance settings
remain unspecified, as do the workers' runtime concurrency and maximum-instance settings.

Cleanup retains `users/{userId}/events/{eventId}`, its existing disabled trigger retries and no secret bindings. Its
event-recreation guards, transaction-owned cleanup of linked documents and metadata leaves, and Storage generation
preconditions continue through the same handler. Queue retries, provider status polling, provider requests, account
deletion checks and data writes also continue through their existing implementations.

The app help and connected-service content were reviewed. This internal loading change has no user-facing, Training
planning, MCP read/mutation contract or provider integration behavior impact.

## Garmin Ping dispatcher isolation

`dispatchGarminPingBatchOnWrite` loads directly from `sleep/garmin-ping-batch-dispatcher`. It retains the original Gen 2
Firebase handler in `europe-west3`, 512 MiB, concurrency 10, maximum 100 instances and retries on writes to
`sleepSyncQueue/{queueItemId}`. CPU, timeout and minimum-instance settings remain unspecified; no secrets are bound.
The compiled check serializes an unspecified timeout as null, matching Firebase's reset value without assigning a new
runtime timeout.

The dispatcher still watches the shared queue. Revision admission, account-deletion guards, revision-bound task
identity, ambiguous-enqueue recovery and dispatch-marker transactions use the same implementation. The scheduled
Sleep dispatcher remains its recovery path. No provider request selection, queue writes, trigger filtering or telemetry
changes are introduced. The app help was reviewed; there is no user-facing, Training planning or MCP contract impact.

This loading change is the first step of #759. Investigating invocation amplification remains separate: compare useful
dispatches with ignored queue writes before proposing a narrower durable dispatch path. A create-only trigger would
miss new revisions written to existing queue documents. The existing October 1–5 sample showed 111,970 requests and
only nine container starts, so local startup improvements alone do not establish a material reduction in daily costs.

## Connection history isolation

The four connection history endpoints load directly from `connection-history/tasks`, preserving the task queue,
Firestore written trigger, once-per-minute recovery schedule, callable, pacing, retry policy and secret bindings.
They join the current target map without restoring the retired `projectEventTagCatalog` export. Full discovery
exposes 172 endpoints and runtime routing isolates 86 targets. The checker compares their complete endpoint/trigger
descriptors against a separate fresh discovery process and verifies both inherited-target discovery modes and
standalone secret validation.

On 2026-10-09, three fresh Node 22.23.3 imports per target on the rebased PR measured a full-entrypoint median of
3,025 ms, 238.8 MiB RSS and 3,224 modules. The four isolated history targets had medians of
750–1,371 ms and 139.8–141.3 MiB RSS, each loading 1,554 modules and exporting one handler.
Other local verification was running concurrently, so these timings are a startup sanity check rather than a
controlled performance comparison. Keep runtime limits unchanged and verify production memory/startup separately.

## Training owner-unit wake-up (2026-10-29)

`onTrainingDeliveryOwnerUnitsChanged` loads directly from `training-plans/delivery/lifecycle` and watches
`users/{uid}` (Gen 2, `europe-west3`, 512 MiB, retries, no secrets). Normalized unit changes stage the existing
account coordinator after deletion/enrollment guards. Other profile writes and user deletion return without reads.
The compiled entrypoint check covers the handler identity, path and resource options. Three fresh local Node 22
imports measured 405 ms / 136.8 MiB median RSS for this one-export target versus 1,156 ms / 251.2 MiB for full
discovery (190 exports). These are local startup observations, not production billing measurements.

## Guide preference wake-up (2026-10-28)

`onTrainingDeliveryGuideSettingsChanged` loads directly from `training-plans/delivery/lifecycle` and watches
`users/{uid}/config/settings` (Gen 2, `europe-west3`, 512 MiB, retries, no secrets). It only stages existing delivery
reconciliation when normalized swimming preferences change. The full export/isolated loader inventory is now 189.
The compiled entrypoint check verifies the original handler identity, event path and resource options.
Three fresh local Node 22 imports measured a median 384 ms / 136 MiB RSS for the new target (one export),
versus 995 ms / 250 MiB for full discovery (189 exports). These are local startup observations, not a production
memory guarantee. The complete 189-endpoint loading check passes.

## Complete runtime coverage (2026-10-26)

The remaining 73 Functions now load directly from their existing owner modules. Together with the prior billing
migration, all **188** deployed exports have isolated runtime loaders. The fallback remains available for absent or
unknown targets and Firebase deployment discovery. A compiled coverage assertion requires exact equality between the
full export inventory and loader registry, so adding a Function without its loader fails CI/predeploy.

The new coverage includes COROS, Garmin, Suunto and Wahoo authentication, history, webhooks, refresh and manual
imports; sync backfills and disconnect triggers; Health/Sleep backfills; route and activity operations; Assistant
callables; MCP authorization; Health reads and manual measurements; Timeline notes; account deletion and welcome mail.
Each runtime exports only its requested original Firebase handler. Shared owner modules can still evaluate sibling
handlers and required domain dependencies: this is registry isolation, not a claim that every handler has a separate bundle.
In particular, Assistant callables still require their shared Genkit/MCP implementation; MCP authorization permits only
its callable and OAuth service modules. No other target gains an exemption from the unrelated-import guards.

Four public names differ from their owner-module exports and keep explicit identity-preserving mappings:

| Public Function | Owner export |
| --- | --- |
| `saveTimelineNote` | `timeline-notes/callable.saveTimelineNoteCallable` |
| `deleteTimelineNote` | `timeline-notes/callable.deleteTimelineNoteCallable` |
| `saveManualHealthMeasurement` | `health/manual-callable.saveManualHealthMeasurementCallable` |
| `deleteManualHealthMeasurement` | `health/manual-callable.deleteManualHealthMeasurementCallable` |

Nineteen newly isolated Functions remain Gen 1. Their HTTP/callable/scheduled triggers are unchanged, as are the
existing Gen 1 receivers, dispatchers and Auth cleanup. The welcome-mail trigger remains in `europe-west3`; the other
72 newly isolated Functions retain `europe-west2`. Memory, CPU, timeouts, retries, concurrency, instance settings,
secrets and IAM declarations continue to come from the unchanged owner handlers.

Every isolated runtime's complete endpoint and trigger descriptors are captured before importing the full registry,
then compared with a separate fresh discovery process. This covers all 189 Functions, rather than a selected subset.
The check also validates handler identity, one exported target, import boundaries, both discovery overrides and
standalone secret validation with inherited runtime targets, including all four public aliases.

Monitoring coverage is **unchanged**: names, runtime generations, regions, handler execution, queue lifecycle,
acknowledgements, committed outcomes and log labels are identical. Existing provider, import, delivery, Sleep/Health,
route, cleanup and email monitoring filters remain applicable. Help was reviewed; there is no user-visible workflow
change. MCP tools, authorization policy, consent, scopes, measurement contracts and Training behavior are unchanged;
this routing-only change does not add any read or mutation capability.

No deployment or production configuration change is part of this migration. After separate deployment approval,
compare startup latency, memory and errors for the affected Functions before changing any runtime resource limits.

## Verification

Run the routing and discovery contract:

```bash
npm --prefix functions run entrypoint:check
```

The check builds the Functions package and verifies:

- discovery exposes all 189 application exports and every export has a loader;
- both Firebase discovery modes ignore an inherited optimized `FUNCTION_TARGET`;
- standalone secret-binding validation forces complete discovery even with an inherited ingestion `FUNCTION_TARGET`;
- an unknown target exposes the same complete export set;
- Gen 1 and Gen 2 targets both use isolated loaders while preserving their runtime generation;
- each optimized target exposes only its requested handler, with complete endpoint/trigger metadata matching fresh discovery;
- the optimized export is the exact object created by the provider wrapper;
- optimized Suunto startup does not import Genkit, BigQuery, MCP or admin handler modules;
- optimized marketing startup does not import Genkit, BigQuery, MCP or unrelated admin modules;
- optimized MCP startup avoids the full entrypoint, Genkit, BigQuery and unrelated admin handlers, preserves its
  original HTTP handler object, and retains the region, memory, timeout, concurrency, instance settings and secrets;
- optimized Suunto OAuth endpoints remain Gen 2 in `europe-west3` with 512 MiB and the same secret bindings;
- the isolated Suunto 24/7 receiver remains Gen 1 HTTP in `europe-west3`, with 512 MiB, a 60-second timeout,
  unchanged instance settings and only the notification secret;
- optimized marketing endpoints retain their callable, schedule, Firestore or HTTP triggers, existing memory limits,
  region and secret bindings;
- the four ingestion targets avoid the full entrypoint, Genkit, BigQuery, MCP and admin modules, while retaining CPU,
  memory, timeout, concurrency, instance settings, secrets, trigger kinds, retry options and task rate limits;
- the Garmin Health backfill worker and Sleep dispatcher avoid those unrelated modules, compare complete
  runtime endpoint/trigger descriptors with fresh full discovery, and preserve the backfill's 1,800-second/single-task
  contract and the dispatcher's Gen 1/256 MiB/30-minute schedule; inherited-target discovery and standalone secret
  validation remain complete;
- the four recorded-activity dispatchers avoid those unrelated modules, retain their Gen 1 scheduled-handler contracts,
  compare complete runtime endpoint/trigger snapshots with a separate fresh full-discovery process, and preserve
  complete discovery and standalone secret validation with each target inherited;
- the four scheduled maintenance targets avoid those unrelated modules, preserve their complete scheduled-handler
  contracts and allow standalone secret validation with any of their targets inherited;
- the two token projections and Garmin Health receiver avoid those unrelated modules, preserve their original trigger,
  generation, resource and secret settings, and allow complete discovery and standalone secret validation with each
  of their targets inherited;
- the activity/route workers and event cleanup avoid those unrelated modules, preserve their original Gen 2 runtime,
  secrets, task limits, retry behavior and deleted-document trigger, and allow complete discovery and standalone secret
  validation with each of their targets inherited;
- the Garmin Ping dispatcher avoids those unrelated modules, retains its original queue-write trigger, retries,
  resource defaults and zero-secret policy, and permits complete discovery and standalone secret validation with its
  target inherited;
- retired event-tag catalog and Garmin probe endpoints remain excluded from discovery.

CI runs the compiled check after the Functions build. Firebase Functions predeploy first rejects forbidden local
credential, environment and operational files, then runs the compiled entrypoint check and secret-binding validation.
This ordering prevents the full entrypoint from being evaluated before deployment-source safety succeeds, and a broken
discovery inventory cannot proceed to deployment.

Run the isolated-process benchmark:

```bash
npm --prefix functions run entrypoint:benchmark
```

Set `ENTRYPOINT_BENCHMARK_RUNS` to change the default five runs. Run it with Node 22 when comparing against production.
The command benchmarks the complete entrypoint and every target in the production routing table. It reports the minimum,
median and maximum import time, RSS, RSS delta, heap usage and CommonJS module count.

## Route monitoring entrypoint verification (2026-10-08)

The #833 telemetry slice isolates two more existing targets:
`processRouteDeliverySyncTask` loads `tasks/route-delivery-sync-worker`, retaining
Gen 2, `europe-west3`, 1 GiB, 540 seconds, the same COROS/Suunto/Garmin/Wahoo
secret bindings and existing task retries. `cleanupRejectedRouteOriginalFile` loads
`routes/rejected-original-cleanup`, retaining Gen 2, 256 MiB, 60 seconds, concurrency
one, maximum 20 instances and retryable document-updated trigger at
`routeOriginalFileCleanup/{cleanupID}`. No resources, generations or schedules change.
The existing import worker and cleanup redrive remain isolated. Full discovery still
contains 168 endpoints; the target table now has 81 isolated exports.

Three fresh Node 22.23.3 processes per target used compiled `--probe` mode with
`--expose-gc`, matching `FUNCTION_TARGET`, synthetic demo project configuration and
no inherited discovery override. Median local cold-import results:

| Target | Import | RSS after import | Modules | Exports |
| --- | --- | --- | --- | --- |
| Complete discovery | 1,263 ms | 237.4 MiB | 3,155 | 168 |
| `processRouteSyncTask` | 575 ms | 123.6 MiB | 1,452 | 1 |
| `processRouteDeliverySyncTask` | 378 ms | 120.5 MiB | 1,445 | 1 |
| `cleanupRejectedRouteOriginalFile` | 170 ms | 86.9 MiB | 757 | 1 |
| `redriveRejectedRouteOriginalCleanup` | 166 ms | 86.9 MiB | 757 | 1 |

The compiled entrypoint check passed trigger/resource/secret contracts, original
handler identity, isolated exports, unrelated-module exclusions, discovery and the
inherited-target secret checks. This is local verification, not a deployment or
worker peak-memory measurement. See [route monitoring](route-monitoring.md) for
the remaining #833 scope and activation boundary.

### Route dispatcher follow-up (2026-10-08)

`dispatchRouteDeliverySyncQueue` now loads directly from
`route-delivery-sync/dispatcher`. It retains Gen 1, `europe-west3`, 256 MiB,
300 seconds, maximum one instance, no secrets, the existing 30-minute cron and
unchanged retry metadata. The bounded import/delivery observations share this
existing scheduler; no new endpoint or scheduler is introduced. Full discovery
still exports 168 endpoints; the isolated target table now contains 82.

Three fresh Node 22.23.3 processes per scenario, using the same compiled probe
mode above and synthetic demo project configuration, produced these medians:

| Target | Import | RSS after import | Modules | Exports |
| --- | --- | --- | --- | --- |
| Complete discovery | 1,403 ms | 239.5 MiB | 3,157 | 168 |
| `dispatchRouteDeliverySyncQueue` | 484 ms | 130.0 MiB | 1,450 | 1 |

These are local cold-import observations, not peak worker memory or a deployment.
The compiled entrypoint check verifies identical full/isolated handler identity,
Gen 1 endpoint/trigger options, discovery, secret bindings and unrelated-module
exclusions. Do not use these startup measurements to lower runtime memory.

## Initial local benchmark

Three isolated Node 22.23.2 runs on 2026-09-18 produced these medians:

| Loading path | RSS after import | Import time | Heap used | Loaded modules |
| --- | ---: | ---: | ---: | ---: |
| Complete entrypoint | 227.9 MiB | 917 ms | 112.9 MiB | 3,086 |
| Suunto auth start | 120.4 MiB | 323 ms | 33.9 MiB | 1,411 |
| Suunto token exchange | 120.1 MiB | 318 ms | 33.9 MiB | 1,411 |

These are local cold-import measurements rather than production container measurements. They establish that the loader
avoids about 108 MiB of local startup RSS and more than half of the module graph. Production Cloud Monitoring remains
the source for rollout decisions.

Three isolated Node 20.19.3 runs on 2026-09-25, using the same machine and dependencies before and after the marketing
target-map change, produced these medians:

| Loading path | RSS after import | Import time | Heap used | Loaded modules |
| --- | ---: | ---: | ---: | ---: |
| Complete entrypoint before marketing routing | 218.2 MiB | 1,387 ms | 106.2 MiB | 3,104 |
| Complete entrypoint after marketing routing | 217.4 MiB | 1,052 ms | 106.3 MiB | 3,104 |
| Isolated `trackMarketingDelivery` | 116.7 MiB | 329 ms | 28.9 MiB | 1,306 |

All 11 marketing targets loaded the same 1,306-module marketing graph and measured 116.3–116.9 MiB median RSS. The
comparison suggests about 101 MiB less local startup RSS for the 256 MiB delivery trigger. It is not a production
memory guarantee; keep its memory limit unchanged for rollout measurement.

Three isolated Node 20.19.3 runs on 2026-09-25 measured 216.6 MiB median RSS, 954 ms import time and 3,108 modules
for the complete entrypoint, versus 62.2 MiB RSS, 83 ms and 264 modules for isolated `projectEventTagCatalog`. This
suggests about 154 MiB less local startup RSS. Production memory and retry logs must confirm the rollout.

Three isolated Node 22.23.3 runs on 2026-10-03 measured 234.9 MiB median RSS, 901 ms import time and 3,133 modules
for the complete entrypoint, versus 127.6 MiB RSS, 339 ms and 1,467 modules for `receiveSuunto247Data` with one export.
The approximately 107 MiB local startup reduction is not a production memory guarantee; the receiver also uses 512 MiB
to leave room for validated webhook admission and durable staging.

## Ingestion benchmark and verification (2026-10-06)

Three isolated Node 22.23.3 runs per target, with the same machine and dependencies before and after the ingestion
loader change, produced these medians. The baseline was `cc4bc8497`, where each target loaded the complete entrypoint.
Samples used the compiled benchmark's `--probe` mode with `--expose-gc`, the matching `FUNCTION_TARGET`, and neither
Firebase discovery environment variable set.

| Target | Import before | Import after | RSS before | RSS after | Modules before | Modules after |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| `processSleepSyncTask` | 980 ms | 342 ms | 236.8 MiB | 120.3 MiB | 3,141 | 1,433 |
| `processWorkoutTask` | 944 ms | 371 ms | 237.7 MiB | 130.9 MiB | 3,141 | 1,513 |
| `uploadActivity` | 1,135 ms | 278 ms | 237.6 MiB | 110.8 MiB | 3,141 | 1,246 |
| `fanOutSuuntoHealthWebhookIngress` | 972 ms | 347 ms | 238.0 MiB | 121.3 MiB | 3,141 | 1,438 |
| Complete entrypoint control | 942 ms | 962 ms | 237.6 MiB | 236.6 MiB | 3,141 | 3,141 |

Each isolated target now exports one handler; discovery still exports 168. The local import reductions are about
61–75%, with 107–127 MiB less startup RSS. These measurements cover module import, and daily billing savings depend
on production container starts and their CPU time. Compare production startup latency, billable CPU, CPU per request,
memory, request volume, errors and retry/dead-letter outcomes over comparable complete days after deployment.

Verification passed:

- 129 tests across the loader, Firebase bootstrap, secret policy, deployment safety, Sleep worker, workout worker,
  upload and Suunto ingress specs;
- Functions TypeScript build and compiled entrypoint check: 168 endpoints and 45 isolated targets;
- complete Firebase endpoint descriptors for all four targets matched the pre-change baseline;
- deployment-source safety and secret-binding check: 69 secret-bound endpoints.

Review reproduced a predeploy failure when `FUNCTION_TARGET=processSleepSyncTask` was inherited: standalone secret
validation loaded only that worker and reported the other policy endpoints as missing. The secret-check script now
sets `FUNCTIONS_CONTROL_API=true` before loading the index so it always validates the complete registry. The compiled
entrypoint check runs standalone secret validation with each of the four ingestion targets inherited and discovery
flags cleared. Deployment safety also passed with an inherited `FUNCTION_TARGET=uploadActivity`.

The documentation-only changes were checked with `git diff --check`; they have no separate automated tests.
After separate explicit deployment approval, deploy the selected functions from this verified revision:

```bash
firebase deploy --project quantified-self-io \
  --only functions:processSleepSyncTask,functions:processWorkoutTask,functions:uploadActivity,functions:fanOutSuuntoHealthWebhookIngress
```

## Scheduled maintenance benchmark and verification (2026-10-06)

Three isolated Node 22.23.3 runs per target used the compiled benchmark's `--probe` mode, `--expose-gc`, the matching
`FUNCTION_TARGET` and neither Firebase discovery flag. The baseline was `6c4874fc6`, with the same machine and
dependencies before and after the loader change.

| Target | Import before | Import after | RSS before | RSS after | Modules before | Modules after |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| `scheduleSuuntoHealthSync` | 937 ms | 335 ms | 236.8 MiB | 120.9 MiB | 3,141 | 1,431 |
| `scheduleSuuntoSleepSync` | 931 ms | 333 ms | 237.7 MiB | 120.2 MiB | 3,141 | 1,431 |
| `redriveRejectedRouteOriginalCleanup` | 937 ms | 73 ms | 237.6 MiB | 70.3 MiB | 3,141 | 262 |
| `retryPendingServiceDisconnects` | 944 ms | 322 ms | 237.2 MiB | 122.1 MiB | 3,141 | 1,422 |
| Complete entrypoint control | 937 ms | 951 ms | 237.7 MiB | 237.8 MiB | 3,141 | 3,141 |

Each runtime target exports one handler; discovery still exports 168. Local imports are about 64–92% faster, with
115–167 MiB less startup RSS. These measurements do not establish production billing savings. After deployment,
compare startup latency, billable CPU, memory, request counts, errors and scheduled recovery outcomes over comparable
complete days before considering changes to resource limits or polling frequency.

Verification passed:

- 69 tests across the loader, Firebase bootstrap, secret policy, Suunto polling, rejected-route cleanup and disconnect
  retry specs;
- Functions TypeScript build and compiled entrypoint check: 168 endpoints and 49 isolated targets;
- all four complete Firebase endpoint descriptors matched the pre-change baseline;
- deployment-source safety and secret-binding validation: 69 secret-bound endpoints, including an inherited
  `FUNCTION_TARGET=retryPendingServiceDisconnects`;
- scoped ESLint for the three changed TypeScript files and `git diff --check`.

The app help page and connected-service help were reviewed; startup isolation needs no user-facing content change.
The documentation-only changes have no separate automated tests. After separate explicit deployment approval,
deploy only these four functions from the verified revision:

```bash
firebase deploy --project quantified-self-io \
  --only functions:scheduleSuuntoHealthSync,functions:scheduleSuuntoSleepSync,functions:redriveRejectedRouteOriginalCleanup,functions:retryPendingServiceDisconnects
```

## Connection projection and Garmin Health benchmark and verification (2026-10-06)

Three isolated Node 22.23.3 runs per target used the compiled benchmark's `--probe` mode, `--expose-gc`, the matching
`FUNCTION_TARGET` and neither Firebase discovery flag. The baseline was `c7ac8e0af`, with the same machine and
dependencies before and after the loader change.

| Target | Import before | Import after | RSS before | RSS after | Modules before | Modules after |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| `projectSuuntoConnectionOnTokenWrite` | 945 ms | 170 ms | 236.9 MiB | 87.0 MiB | 3,141 | 753 |
| `projectGarminConnectionOnTokenWrite` | 932 ms | 154 ms | 238.2 MiB | 86.8 MiB | 3,141 | 753 |
| `receiveGarminAPIHealthData` | 947 ms | 368 ms | 237.5 MiB | 130.2 MiB | 3,141 | 1,468 |
| Complete entrypoint control | 945 ms | 937 ms | 238.2 MiB | 237.3 MiB | 3,141 | 3,141 |

Each runtime target exports one handler; discovery still exports 168. Local imports are about 82–83% faster for the
projections and 61% faster for Garmin Health, with 107–151 MiB less startup RSS. These are module-import measurements,
not production memory guarantees or billing savings. After a separately approved deployment, compare production
startup latency, memory, billable time per request, failures and retry outcomes over comparable complete days.

Verification passed:

- 78 tests across the loader, Firebase bootstrap, secret policy, account projection and Sleep/Health webhook specs;
- Functions TypeScript build and compiled entrypoint check: 168 endpoints and 52 isolated targets;
- complete Firebase endpoint descriptors for all 168 exports matched the pre-change baseline;
- deployment-source safety and secret-binding validation: 69 secret-bound endpoints, including inherited targets;
- scoped ESLint for the three changed TypeScript files and `git diff --check`.

The documentation-only changes have no separate automated tests. This change is prepared locally; deployment requires
separate explicit approval. Deploy only these three functions from the verified revision:

```bash
firebase deploy --project quantified-self-io \
  --only functions:projectSuuntoConnectionOnTokenWrite,functions:projectGarminConnectionOnTokenWrite,functions:receiveGarminAPIHealthData
```

## Activity, route and event cleanup benchmark and verification (2026-10-06)

Three isolated Node 22.23.3 runs per target used the compiled benchmark's `--probe` mode, `--expose-gc`, the matching
`FUNCTION_TARGET` and neither Firebase discovery flag. The baseline was local `develop` at `de06afb34`, before this
loader change, using the same machine and dependencies. Existing unrelated local Training edits were present in both
builds and are outside this change.

| Target | Import before | Import after | RSS before | RSS after | Modules before | Modules after |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| `processActivitySyncTask` | 1,031 ms | 416 ms | 237.7 MiB | 122.5 MiB | 3,141 | 1,431 |
| `cleanupEventFile` | 1,010 ms | 186 ms | 238.2 MiB | 87.3 MiB | 3,141 | 777 |
| `processRouteSyncTask` | 972 ms | 362 ms | 238.4 MiB | 123.8 MiB | 3,141 | 1,443 |
| Complete entrypoint control | 902 ms | 1,065 ms | 236.8 MiB | 237.4 MiB | 3,141 | 3,141 |

Each runtime target exports one handler; discovery still exports 168. Local imports are approximately 60–82% faster,
with 115–151 MiB less startup RSS. The unchanged full-entrypoint module count and similar RSS, with variable import
time, illustrate the limits of local timing comparisons. These measurements do not establish production billing
savings. After a separately approved deployment, compare container starts, startup latency, billable time per request,
memory, request volume, errors, queue recovery and cleanup outcomes over comparable complete days.

Verification passed:

- 81 tests across the loader, Firebase bootstrap, secret policy, activity worker, event cleanup and route processor;
- Functions TypeScript build and compiled entrypoint check: 168 endpoints and 55 isolated targets;
- all 168 complete Firebase endpoint descriptors matched the pre-change baseline;
- independent fresh-process comparisons for each target's runtime/discovery descriptors, both inherited-target
  discovery guards, unknown-target fallback and shared Admin initialization;
- deployment-source safety and secret-binding validation: 69 secret-bound endpoints, including inherited targets;
- scoped ESLint for the three changed TypeScript files and `git diff --check`.

The documentation-only changes have no separate automated tests. This batch is prepared locally; deployment requires
separate explicit approval. Deploy only these three functions from the verified revision:

```bash
firebase deploy --project quantified-self-io \
  --only functions:processActivitySyncTask,functions:cleanupEventFile,functions:processRouteSyncTask
```

## Garmin Ping dispatcher benchmark and verification (2026-10-06)

Three isolated Node 22.23.3 processes per target used the compiled benchmark's `--probe` mode with `--expose-gc`, the
matching `FUNCTION_TARGET` and neither discovery flag. The baseline was clean local `develop` at `ce4423eaf`, using the
same machine and dependencies before and after the loader change.

| Loading path | Import before | Import after | RSS before | RSS after | Modules before | Modules after |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| `dispatchGarminPingBatchOnWrite` | 985 ms | 297 ms | 238.7 MiB | 111.2 MiB | 3,141 | 1,260 |
| Complete entrypoint control | 968 ms | 988 ms | 237.7 MiB | 238.2 MiB | 3,141 | 3,141 |

Runtime now exports one handler; full discovery still exports 168. Local import time decreased by about 70%, and
startup RSS by 127.5 MiB. These are import measurements, not production memory guarantees or billing savings. Keep
the runtime resources unchanged for rollout verification. The high-volume investigation should attribute ignored
writes, new batch revisions, dispatched tasks, retries and billable time without equating every trigger invocation to
a Garmin provider request.

Verification passed:

- 30 tests across the loader, Firebase bootstrap, secret policy and Garmin Ping dispatcher;
- TypeScript build and compiled entrypoint check: 168 endpoints / 56 isolated targets;
- all 168 complete Firebase endpoint descriptors matched baseline;
- independent fresh-process runtime/discovery descriptors, both inherited-target discovery guards, unknown-target
  fallback and shared Admin initialization;
- deployment-source safety, secret-binding validation for 69 endpoints and validation with the dispatcher inherited;
- scoped ESLint for the three changed TypeScript files and `git diff --check`.

Documentation-only changes have no separate automated tests. This change is local; deployment requires separate
explicit approval. Deploy only the dispatcher from the verified revision:

```bash
firebase deploy --project quantified-self-io --only functions:dispatchGarminPingBatchOnWrite
```

## Recorded-activity dispatcher benchmark and verification (2026-10-07)

Three isolated Node 22.23.3 processes per target used the compiled benchmark's `--probe` mode, `--expose-gc`, matching
`FUNCTION_TARGET` and neither discovery flag. The baseline was clean local `develop` at `1f9e4b509`, with the same
machine and dependencies before and after the loader change.

| Loading path | Import before | Import after | RSS before | RSS after | Modules before | Modules after |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| `parseGarminAPIActivityQueue` | 1,098 ms | 413 ms | 239.4 MiB | 133.1 MiB | 3,151 | 1,514 |
| `parseSuuntoAppActivityQueue` | 1,144 ms | 421 ms | 238.0 MiB | 132.5 MiB | 3,151 | 1,514 |
| `parseCOROSAPIWorkoutQueue` | 1,106 ms | 407 ms | 238.0 MiB | 130.4 MiB | 3,151 | 1,514 |
| `parseWahooAPIWorkoutQueue` | 987 ms | 405 ms | 238.1 MiB | 131.3 MiB | 3,151 | 1,514 |
| Complete entrypoint control | 996 ms | 1,038 ms | 239.0 MiB | 238.1 MiB | 3,151 | 3,151 |

Each dispatcher exports one handler; discovery still exposes 168. Local imports are about 59–63% faster with
105–108 MiB less startup RSS. These are import measurements, not production memory guarantees or billing savings.
Keep existing resources unchanged and compare production starts, memory, errors, dispatch/recovery outcomes and
monitoring heartbeats after a separately approved deployment.

Verification passed:

- 157 focused tests across loader, bootstrap, secret policy, queue and import monitoring;
- nine offline monitoring definition/provisioning tests;
- TypeScript build and compiled entrypoint check: 168 endpoints and 76 isolated targets;
- all 168 full Firebase endpoint descriptors matched the pre-change baseline byte-for-byte;
- inherited-target discovery and standalone secret validation for all four dispatchers;
- deployment-source safety, secret-binding validation for 69 endpoints, scoped ESLint and `git diff --check`.

Review follow-up made the fresh-process comparison permanent in CI/predeploy. Each dispatcher snapshot is captured
before importing the full registry, avoiding a same-process module-cache comparison that could mask an import-order
metadata change. Four synthetic runtime-only memory-descriptor changes were detected despite passing the older
handler-identity checks; all four normal contracts matched. The review rerun passed 183 focused tests and nine
monitoring tests. This changes verification only, not any deployed handler or its startup graph.

Documentation-only changes have no separate automated suite. No provider calls, production deployment or cloud
configuration apply was performed. This change is local on `develop`; pushing and deployment require approval.

## Health/Sleep benchmark and verification (2026-10-07)

Three isolated Node 22.23.3 processes per target used the compiled benchmark's `--probe` mode, `--expose-gc`,
matching `FUNCTION_TARGET` and neither discovery flag. The baseline was clean local `develop` at `53a009285`,
with the same machine and dependencies before and after this loader change.

| Loading path | Import before | Import after | RSS before | RSS after | Modules before | Modules after |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| `processGarminHealthBackfillTask` | 1,025 ms | 361 ms | 239.5 MiB | 122.4 MiB | 3,152 | 1,423 |
| `dispatchSleepSyncQueue` | 991 ms | 381 ms | 239.2 MiB | 121.3 MiB | 3,152 | 1,290 |
| Complete entrypoint control | 985 ms | 1,066 ms | 239.1 MiB | 238.8 MiB | 3,152 | 3,152 |

Each isolated target exports one handler; full discovery still exposes 168. All 168 complete endpoint/trigger
descriptors matched the pre-change baseline byte-for-byte. Local startup RSS decreased by about 117–118 MiB;
these import measurements are not production memory guarantees or billing savings. Keep current runtime settings
and compare real container starts, memory, errors, dispatch recovery and observation heartbeats after deployment.

Verification passed: 108 focused loader/bootstrap/secrets/worker/dispatcher/backfill/deployment-safety tests,
seven offline Health/Sleep monitoring tests, the TypeScript build and compiled entrypoint check (168 endpoints /
78 isolated targets), deployment-source safety, secret-binding validation for 69 endpoints, scoped ESLint and
`git diff --check`. Documentation-only changes have no separate automated suite. No provider call, deployment or
cloud configuration apply is part of this loading change. The existing #830 deployment command in
[Sleep sync operations](sleep-sync-operations.md#cost-verification-and-activation) includes all three handlers and
still requires separate explicit approval.

One local Node 20.19.3 cold-import run on 2026-09-25 measured 216.9 MiB RSS, 1,034 ms and 3,118 modules for the
complete entrypoint. Each of the four isolated connection history targets loaded the same 1,535-module coordinator
graph in 385–399 ms and used 124.5–125.3 MiB RSS. This historical single-run comparison predates the October rebase;
production memory and cold-start monitoring remain necessary before changing runtime limits.

## Adding another optimized target

1. For each new deployed Function, add the full export and a direct owner-module loader in
   `functions/src/function-target-loader.ts` before deployment. Avoid barrel modules that export unrelated handlers.
2. Extend the unit expectation in `functions/src/function-target-loader.spec.ts` and the metadata assertions in
   `functions/src/scripts/check-entrypoint-loading.ts` for the function's trigger and configured options. The entrypoint
   check reads the target list directly from the production loader so its coverage cannot drift from runtime routing.
3. Run the entrypoint check, the provider's focused tests, the Functions build, deployment safety and secret-binding
   checks.
4. Deploy only the selected function after explicit deployment approval. Keep its existing memory limit during the
   canary.
5. Compare production memory, cold starts, errors and OOM logs with the pre-deployment baseline before expanding the map
   or changing memory.

## Rollback

Restore the previous verified source revision in a separate rollback worktree, retaining its matching loader,
verification scripts, bootstrap and dependency lockfile. Rebuild and run that revision's entrypoint, deployment-safety,
secret-binding and affected handler checks before requesting approval to redeploy only the affected Functions.
Compare their endpoint/trigger descriptors with the current release and verify runtime health after deployment.

For the 73-target migration on 2026-10-26, the pre-change revision is
`ff6b68f29ba3d865468d078e65e09919f5a16c4e`. It retains these targets on the full-entrypoint fallback with the same
handler behavior and runtime settings. This is a source baseline, not evidence that the revision was deployed.
If later releases change handler behavior or data contracts, review those changes before selecting an older revision;
prefer a compatible corrective build when reverting them would be unsafe.

Removing a loader from the current revision alone is not a deployable rollback: the complete-coverage assertion
intentionally rejects the resulting missing loader. Keep that protection enabled. No Function rename, deletion,
resource change or production deployment is authorized by this runbook.
