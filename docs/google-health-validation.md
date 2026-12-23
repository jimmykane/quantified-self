# Google Health account linking, workout history and validation

[QS #1158](https://github.com/jimmykane/quantified-self/issues/1158) tracks the import decision. This developer tool checks the read-only Google Health v4 contract and the existing QS TCX parser. It cannot connect a QS user, write an event, refresh credentials or register a webhook.

## QS web connection

The Connections page uses the shared OAuth lifecycle and the Google Health adapter. The local validator below is independent. It cannot grant access to QS. Web linking is disabled by default through `GOOGLE_HEALTH_OAUTH_ENABLED` in `shared/google-health.ts`. This gate covers the web tab and both connection callables. Existing users can still open the direct service link and disconnect after a rollback.

- Use a separate Google web client with the exact callback `<origin>/services?serviceName=Google%20Health%20API&connect=1`. The start and completion callables check the request origin, signed-in owner, App Check, and existing provider entitlement policy. Localhost with a port is accepted only in the Functions emulator. Register each approved origin separately. Never reuse the validator callback or put a secret in the web build.
- The server requests offline read access to activity and location. Both permissions, a refresh token and a valid Health identity are required. The account ID comes from Google Health. QS sign-in and the Google Health account can use different email addresses. No email scope is requested.
- State, PKCE verifier and redirect are bound to one flow. The shared lifecycle consumes state before exchange. A transaction checks both the owner's current credential and the Health account across owners. A reconnect can replace credentials for the same account. Switching accounts requires disconnecting first.
- Only server code can read `googleHealthAPIAccessTokens/{uid}/tokens/{accountKey}`. Treat the key, identity and credential as private. The UI reads the owner's connection status. Failed attempts discard unsaved credentials locally. They do not revoke a potentially shared Google grant and may leave consent at Google. Users can review access in their Google Account.
- Explicit disconnect, account removal and subscription cleanup use server-side revocation. A failed disconnect goes through the shared retry and manual review lifecycle. Cleanup monitoring uses the bounded `GoogleHealthAPI` label. The workout import gate is independent. No webhook, route, training delivery, Health dashboard or Android flow is enabled.

## Private workout history

The pilot uses the existing QS web grant and the activity step in [Connection History](connection-history-import.md).
The OAuth and import flags in `shared/google-health.ts` default to false. With both enabled, a Pro user can opt in to 30 days
when connecting or reconnecting, or choose up to 30 inclusive calendar days per request in Connections.
The app sends manual dates as calendar labels. The initial window ends on the UTC connection date.
An exercise belongs to the day it started at its recorded offset. QS ignores unfinished sessions and future end times.
An existing connection does not start a history import by itself. Automatic imports have a separate, disabled gate.

1. The server verifies App Check, authentication, entitlement, connection generation and the current private credential.
   No account identifier, provider cursor or workout list goes into the status projection. The manual callable accepts only
   dates and `background: true`. The usual reservation and cooldown apply.
2. The coordinator reads one page of up to 25 exercises from all sources per operation. It checkpoints the cursor and child
   references. The stable queue key hashes the QS owner, private Health account key and string exercise ID. Immediate dispatch
   and the scheduled recovery scan use `googleHealthAPIWorkoutQueue` and the existing `processWorkoutTask` queue.
3. The worker claims a revision and refreshes through the shared token coordinator. It requests partial TCX for known
   non-GPS exercises. Otherwise it requests standard media and tries partial media if the standard export is unavailable
   or contains no usable samples. Prefer a sampled export. A valid standard summary remains a fallback when partial
   media is unavailable or has no additional samples. A rejected timed summary can fall back to another independently
   valid export of the same exercise. Without a usable replacement, its validation error is retained; transient
   unavailability still uses the ordinary retry path. A permission error never triggers a less restricted request.
4. A valid timed TCX summary can be imported without sampled position, altitude, heart rate, cadence, power, speed or
   distance. Every source lap needs unambiguous timing, including any timed trackpoints used to derive its bounds.
   Ignore unowned nested laps as Sports Lib does. Malformed supplied timestamps and negative or nonfinite lap timer
   values fail the import, as do negative or nonfinite distance, energy and average or maximum heart-rate summaries
   retained by the parser. Insufficient timing remains eligible for a later export or an intentional skip.
   Preserve the supplied totals and empty sample counts. GPS requires both coordinates on the same timed
   TCX position. Ignore incomplete pairs before rounding timestamps to seconds so staggered coordinates cannot produce
   a false position or distance. A dated activity without usable samples or a timed lap summary is skipped and reported.
   Malformed or mixed lapless files fail as a unit. A sanitized platform identifies an import path. It cannot establish
   the recording device.
5. The ordinary event writer stages the retained bytes, sanitizes the documents and promotes the original under
   `users/{uid}/private-workouts/{eventID}/sources/{digest}/original.tcx`. Owner hydration bypasses the persistent byte cache.
   The private event and its Google identity commit together before the activity writes start. A rejected
   parent cannot leave unmatched private activities. A retry can finish an interrupted upload.
   Sharing, merging and MCP chart or sample access to the original are blocked. Existing event edits survive a verified
   reimport. A later Google export can add samples to the same summary workout. A replacement with fewer samples in
   a retained channel is rejected. Exact, proven cross-provider copies are skipped. A detailed FIT arriving after a
   retained Google summary requires identity review. A second Google ID in the same QS start-time bucket stops for review, even when both were listed by
   Google. Distinct exercise IDs at different start times can still produce separate workouts.

### Sport classification

The history list already supplies Google's [exercise type](https://developers.google.com/health/reference/rest/v4/users.dataTypes.dataPoints#Exercise.ExerciseType).
For both standard and partial exports, QS applies the code to a single activity in the parsing DOM before Sports Lib
calculates metrics. A generic sport such as `Other` can become `Walking`. A broad sport such as cycling can become
gravel cycling. Conflicting specific sports, separate legs and unrecognized codes keep their TCX classification.
Neither GPS nor the source platform selects a sport. The stored TCX bytes stay unchanged.

The event writer keeps the code on the private original references so the browser and server can replay the same
classification. If a repeat listing omits the code, the worker can reuse the previous code only for the same
event, Google account and exercise ID. It parses the downloaded bytes again in memory without another read or export.
An explicit new code takes precedence. See the [reparse runbook](../functions/src/reparse/SPORTS_LIB_REPARSE_RUNBOOK.md#private-google-health-tcx-recordings)
for older imports. When Google changes the enum, review `shared/google-health-sport.ts` and update the 375-case
snapshot in `functions/src/google-health/sports.spec.ts`. It covers 127 Sports Lib matches, 27 aliases, 167 broader
families and 54 codes that leave the TCX sport alone.

### Exercise notifications

`GOOGLE_HEALTH_WEBHOOK_ENABLED` defaults to false. The HTTPS receiver, discovery worker, dispatch and live
recording worker also require `GOOGLE_HEALTH_IMPORT_ENABLED`. Leaving live imports off preserves manual and
connection-time imports. Neither linking an account nor deploying code registers a subscriber.

1. For a future approved pilot, use one [automatic exercise subscriber](https://developers.google.com/health/webhooks).
   For subscriber management, use a separate service account with short-lived credentials on the Health project.
   [Google Health API Editor](https://docs.cloud.google.com/iam/docs/roles-permissions/health) includes
   `health.subscribers.create`, update, list and delete. Use Viewer for readback. The QS receiver and discovery
   worker need no subscriber management role. Automatic subscriptions cover existing and future eligible grants.
   There is no per-user subscription step. Limit the OAuth audience
   before enabling it. Set the complete Authorization header secret only on `googleHealthAPIWebhook` and set
   `GOOGLE_HEALTH_WEBHOOK_SUBSCRIPTION` to the exact `auto-<project-number>-<subscriber-id>-WEBHOOK_DATA_TYPE_EXERCISE` name.
   For provider-side revocations, a separate automatic `user-revoked-access` subscriber can use the same receiver
   and Authorization secret. Set `GOOGLE_HEALTH_WEBHOOK_REVOCATION_SUBSCRIPTION` to its exact
   `auto-<project-number>-<subscriber-id>-WEBHOOK_DATA_TYPE_USER_REVOKED_ACCESS` name after approval.
   The receiver answers the authenticated verification POST with 200 and the unauthenticated one with 401.
2. For [notifications](https://developers.google.com/health/notifications), check the header and verify the signature
   over the original request bytes with Node crypto. Cache Google's enabled P-256 keys for one hour and refresh on an
   unknown key ID. Accept batches of 1–99 notifications up to 1 MiB. Ignore unrelated subscriptions, data types,
   malformed entries, ambiguous owners and inactive grants. Check intervals independently so one malformed interval
   cannot hide valid windows or an identified deletion. Live exercise notifications can include fractional civil seconds.
   Validate their order and the 30-day duration limit before rounding. Round the start down and the exclusive end up to
   whole seconds, preserving an already exact end. If the enclosing interval exceeds 30 days, split it into adjacent
   query windows of at most 30 days. Keep both windows in one ingress job and combine their results before checking
   completeness. Coalesce overlapping civil windows per account within the same query limit.
   Resolve the unique OAuth token by its hashed Health identity and verify its canonical path, active generations,
   Pro access and deletion state. Return 204 after durable admission or intentional skips. Key or persistence failures
   return 503 so Google can retry the batch. No exercise API call runs in the receiver.
3. Each accepted window creates a private `googleHealthAPIAccessTokens/{uid}/googleHealthWebhookIngress/{id}`
   document. A retryable Firestore trigger reloads it and rechecks authorization. The worker queries both exercise
   views for that local start-time range, including the start and excluding the end. Use the same calendar labels across
   DST transitions. Reconcile can collapse sources, so list supplies the full set of eligible recording IDs, sport and
   source. Each view is bounded to ten pages of 25 per query window. Cursor cycles and overflow fail before admitting a partial page set.
   Empty or inconsistent lists get two retries, then only confirmed list results can proceed. Other transient discovery
   errors get up to six attempts. Successful and stale windows are removed. Failed windows expire under the seven-day
   ingress TTL. Never infer a delete from a missing result.
4. Live jobs share history's stable workout key, revision checks, leases, immediate dispatch, scheduled recovery,
   TCX fallback, classification, private storage and edit preservation. Leave open history jobs alone. Newer listings
   can correct a pending live job's sport, GPS flag or platform without restarting dispatch or resetting retries.
   The worker reads these fields when it claims the job. A correction during an active export uses the bounded
   discovery retries while other workouts proceed. A later update can refetch a completed activity. Replayed
   deliveries may cost extra reads, queue updates and exports. They do not consume history progress or cooldown.
   Live summary-only recordings use the first two ordinary retries to allow time for samples to arrive,
   then save a valid timed summary or skip an export with insufficient timing. There is no automatic forwarding.
5. The private event write also stores the event ID under `googleExerciseImports/{workoutKey}` on the same token root.
   For a verified cross-provider duplicate, store the link to the retained event and leave its data untouched.
   This adds one small Firestore write per saved Google event or verified duplicate, including history. It lets
   future notifications detect owner deletion after the workout queue expires. No old events are backfilled.
   A changed start that would move the same Google exercise to a different event ID stops for review before
   reserving that start time. Account removal recursively clears the token root and its subcollections.

#### Deleting an exercise in Google Health

QS treats an authenticated exercise `DELETE` with a numeric record ID as a request to remove the Google copy.
This is the QS product decision for this integration. The [notification contract](https://developers.google.com/health/notifications)
distinguishes exercise changes from revoking a grant or deleting an account.

- Admission requires both rollout flags, a unique current connection and Pro access. Record a deletion marker
  for that connection on the hashed workout key. Both live and history workers check it before claiming a job
  and before writing. A repeat delivery does not schedule another removal. An interval alone cannot identify
  a workout. Never infer a deletion from a missing result, a similar start time or a missing GPS trace.
- Each new marker also queues a private removal on the existing ingress trigger. It uses no Google API quota.
  An accepted removal can finish if Pro lapses. The transaction still verifies the owner, active grant, both
  generations, rollout flags and account deletion guard. Waiting for an existing import lease during the first
  ten minutes does not spend the six failure attempts. The worker checks that the event predates the notification.
  A single private TCX under the owner's event prefix, matching Google account and exercise
  metadata and no other provider are required. A conflicting reservation, multiple originals or a recreated
  event produce `delete_unresolved` and preserve the workout.
- Remove the exact Google reservation and clear the event pointer, retaining the opaque marker. A duplicate
  recorded by another provider keeps its independent event and source. For a Google-only event, deleting the
  parent starts the ordinary `cleanupEventFile` flow for activities, metadata, reflections, completion links
  and generation-checked private originals. When all retained sources are private, cleanup lists only the
  private prefix. An ordinary FIT at a reused event ID stays untouched. Edits to the Google event disappear
  with it. Existing operational queue records follow their normal expiry. No raw notification or original
  bytes enter the removal job.
- The initial reservation includes the opaque workout key in the existing write. If the upload stopped
  before saving an event link, the worker queries that owner's reservations by key, reading at most two.
  Only a single matching reservation with no event can be released this way. A reservation alone never
  authorizes deleting a recording. Before rollout, check for pre-link imports, verify the existing cleanup
  trigger and explain deletion in the connection disclosure. Check `delete_unresolved`, exhausted jobs and
  cleanup failures separately. A webhook acknowledgement only confirms admission or an intentional skip.

#### Revoking Google Health access

Google lists `user-revoked-access` as a system notification type. The exercise `DELETE` contract does not cover
grant revocation. The public notification reference does not show a concrete system-event payload, so confirm
subscriber acceptance and actual delivery in the development pilot before relying on it in production.

- An authenticated, signed, version-1 revocation notification from the configured revocation subscription queues
  a credential check on the existing private ingress collection. It uses the same unambiguous owner lookup and
  connection/credential generations as exercise, without requiring Pro access or reading workout data.
- The worker uses the shared OAuth refresh coordinator to confirm the current grant. A delayed or replayed
  notification may refer to a superseded grant. Refresh success preserves the connection. A confirmed
  `invalid_grant` uses the existing terminal-auth lifecycle to remove that credential and show Reconnect in QS.
  A client-authentication error or temporary provider failure stays retryable; it cannot invalidate a user's grant.
- Existing recordings, private TCX files and import links are retained. The deleted credential and changed
  connection state prevent old work from refreshing credentials, downloading files or saving activities. Reconnect
  establishes a new generation. An account deletion event has a distinct contract and is not handled by this path.
- Admission and processing reuse the existing ingress TTL, bounded discovery retries, refresh leases and monitoring.
  A system notification requires at most one OAuth refresh per processing attempt; duplicate deliveries can cause
  additional checks while the same grant is active. No Health data request or new queue is needed. A confirmed
  disconnect is an expected lifecycle outcome. Failed verification is covered by the existing discovery-exhausted
  alert and shared opaque token-refresh diagnostics. Direct history/import refresh continues to provide a fallback if delivery is missed.

#### Rollout and rollback

Before activation, separately approve the secret, runtime configuration, TTL, Functions, subscriber, policy review and
[monitoring](activity-import-monitoring.md). Verify both challenges, real delivery latency, quota and export fidelity
with the approved test user. Confirm no change to manually imported edits or sharing controls. For rollback, stop the
subscriber first. A disabled receiver returns 404, which discards deliveries. A trigger received while disabled does
not resume on a flag change. Check gaps using a bounded manual import. No background polling runs.

### Verification and release

- Build Functions and run `node tools/google-health/cli.mjs validate` against the pinned public Sports Lib samples.
  The fixture check exercises the worker's admission decision as well as both parser configurations. The demo Firestore
  suite uses synthetic media and stubbed Storage, Auth and provider I/O. Run the Firestore and Storage rules tests too.
- Before enabling imports, provision the queue indexes and TTL, rules, the history callable, scheduled recovery,
  both shared task workers and the corresponding web build. Both workers now require the Google OAuth secrets,
  even while imports are off. Coordinate their deployment with existing provider traffic and verify the two monitoring
  dashboards and the `google_health` heartbeat. These are separate release actions.
- Before any live pilot, verify real export fidelity, quota and consent with an approved test account. Review policy,
  retention, derived summaries, Assistant, MCP, downloads and cross-provider use before expanding access. Existing owner
  analytics still consume saved event and activity summaries. The private source guard does not isolate all derived data.
- To pause, disable import admission and worker execution with `GOOGLE_HEALTH_IMPORT_ENABLED` in the server and web builds.
  Recheck queued work, interrupted writes and credentials before resuming. Disabling a build flag does not delete retained data.
  Account cleanup and per-event deletion cover the private originals.

### Before enabling connections

Both packages use Sports Lib 23.14.0. Configure the approved web client and [Functions secrets](function-secret-management.md). Prepare the Firestore rules, account lookup and pending disconnect indexes, cleanup monitoring, Functions and web builds together. Wait for indexes to be ready before enabling the gate. Keep the OAuth audience restricted to approved testers until launch review. These steps require separate deployment approval.

Verify with synthetic credentials and the demo emulator first. For an approved live web test, check denial, missing permissions, expired or reused state, successful linking, reconnect and disconnect. Confirm that no workout was written. Roll back by disabling the gate on the server and web while preserving disconnect and cleanup. The direct link is `/services?serviceName=Google%20Health%20API`.

## Offline verification

Use Node 22. Install the existing lockfiles with `npm ci` and `npm --prefix functions ci`. Rebuild Functions after any client or parser changes. The CLI loads those compiled modules without starting Firebase.

```sh
npm --prefix functions test -- src/google-health/client.spec.ts src/shared/activity-file-parser.xml.spec.ts src/shared/parsing-options.spec.ts
npm --prefix functions run build
node --test --test-timeout=15000 tools/google-health/*.test.mjs
node tools/google-health/cli.mjs validate
```

The synthetic callback tests briefly need both loopback interfaces on port 8080. They use fake grants and never follow a redirect to Google. The fixture check reads five public blobs at [Sports Lib v23.13.0](https://github.com/sports-alliance/sports-lib/tree/v23.13.0/samples/tcx/google-health) from a local sports-lib checkout beside the main QS checkout. Set `QS_SPORTS_LIB_REPO` to an absolute path for another layout. The published package excludes the files. A trackless lap must retain its totals. Missing laps must fail with `EVENT_EMPTY_ERROR`, and mixed files in either order must fail with `PARSING_LIB_ERROR`.

## Live validation

Use only with explicit permission for the personal test account and a separate agreement on the sample limits. [Google has no separate data sandbox](https://developers.google.com/health/setup). Keep the development project in External Testing with billing disabled and only the authorized account listed. The CLI does not change those settings.

Use the web client in `qs-health-api-dev`, with exactly `http://localhost:8080/oauth2callback` registered. Store its JSON in `~/.config/quantified-self/qs-health-api-dev.oauth.json` outside all checkouts. Use a private directory (0700) and a regular owner-only file (0600). The common `QS_LOCAL_CONFIG_DIR` override is supported. Never set up the private file in CI, emulator profiles or a deployed runtime.

```sh
node tools/google-health/cli.mjs live
```

Open the loopback address printed by the command in the same machine's browser. The first grant requests activity and fitness read access. When there are exercises, the second requests activity and location read access for [TCX export](https://developers.google.com/health/reference/rest/v4/users.dataTypes.dataPoints/exportExerciseTcx). Use the same personal account for both. Each attempt expires after 15 minutes. A different [Health identity](https://developers.google.com/health/reference/rest/v4/users/getIdentity), missing permission or refusal blocks exports. No offline access is requested. Process exit releases the in-memory grant. Google's account permission can remain until revoked.

The sample includes today and the previous 29 local calendar days. [Exercise discovery](https://developers.google.com/health/reference/rest/v4/users.dataTypes.dataPoints/list) reads at most two pages of 25, keeps string IDs and selects up to six distinct records for varied sport and GPS coverage. Each gets the normal media request and one with `partialData=true`. No retries, backfill, additional telemetry endpoints or automatic date expansion. The maximum is 16 Health reads including two identity checks. HTTP budgets are 15 seconds and 2 MiB for JSON, 60 seconds and QS's 30 MiB activity limit for TCX. These are local safety limits. A rate limit or permission failure stops the run.

## Reading the result

If `identity` returns `account_not_linked` (HTTP 400), consent worked but the account has no active Google Health link. [Google’s troubleshooting guide](https://developers.google.com/health/troubleshooting) covers first-time mobile app setup and legacy Fitbit migration. Do not retry until linking is complete.

- `activityOnly` reports whether the first token actually excluded location. `truncated` indicates another page was available. `no_exercises` can mean a missing sync or an empty window. Check the linked Health profile before concluding that a sport is unsupported.
- `sourcePlatform` is a [known upload platform](https://developers.google.com/health/reference/rest/v4/users.dataTypes.dataPoints#DataSource.Platform) or `null` for missing, unspecified or unfamiliar values. It never affects selection. For example, `HEALTH_KIT` describes the Apple Health import path and cannot identify the recording device.
- `sampled` indicates the run completed. Check each export separately. `invalid_xml`, `unavailable`, `too_large`, parser failures and skipped cases cannot demonstrate fidelity. Inspect `downloadMs` and `bytes` for transfer cost. Per-request latency does not measure the delay between recording and export availability.
- `default` uses current QS defaults. `preserveSport` switches off only `tcx.inferIndoorWithoutPosition`. Compare each source lap and stream with the corresponding QS result. A missing position can also mean a redacted track. Sport groups are sampling labels, never a production mapping.
- Each normal or partial export has its own `coverage`. For `gps` and `heartRate`, compare `tcx.samples` with `trackpoints`. A GPS sample requires both coordinates on one point. `present`, `incomplete` and `missing` describe all, some or none of the points carrying the signal. A lone coordinate is incomplete. Sparse recording can be intentional. `not_expected` means the summary explicitly reports no GPS and the TCX has none. A trackless file reports `no_trackpoints`.
- Each channel reports QS `parsed` and `matched` counts separately for `default` and `preserveSport`. `retained` means every original sample matched, `incomplete` means some matched, and `missing` means QS had no readings despite source samples. `no_match` means QS had readings but none matched. `no_source`, `unavailable` and `inconclusive` cannot establish loss. These cover absent TCX samples, failed requests or parsing, and ambiguous timing or activity alignment.
- `raw` counts finite TCX observations, `parsed` counts finite QS values, and `matched` checks readings on the Sports Lib one-second grid. `gaps` counts intervals longer than one second, including legitimate sparse recording. `collisions` indicate multiple readings in one slot. `additional` counts populated slots without an original sample in that stream. These may contain calculated values. Unplaced readings cannot establish a match.
- Summary checks compare available Google values with the parsed single activity after unit conversion. Lap totals use the original TCX. Allow one second, metre, kcal, beat or cadence unit of rounding, and 0.01 m/s for average speed. `no_source` means the input lacked that measurement. Compare discrepancies before inferring data loss, especially around pauses and differences between active and elapsed time.
- Share only a reviewed, sanitized capability summary. Keep real reports, raw files, account data and credentials out of Git and issue attachments. The CLI writes no workout files. Use Ctrl-C to stop. If a browser grant expires, close its tab before starting a new authorized session.

## Integration boundary

The reusable client owns read-only requests, response validation and safe status codes. The local harness owns grants, sample selection and comparison. QS uses the [provider integration lifecycle](provider-integration-guide.md) for ownership, renewable credentials and removal. The separate history pilot stores TCX outside the public event prefix. Public Help should cover the connection when it becomes available.
