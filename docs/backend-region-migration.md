# Backend migration to Frankfurt

## Current production region

The migration completed on 2027-01-01. The Quantified Self Functions, Cloud Tasks and scheduled producers run in Frankfurt (`europe-west3`). All London Functions, task queues and legacy scheduler jobs targeting London were retired. Production, beta and the dedicated webhook Hosting site route to Frankfurt.

Use the shared [Functions region manifest](../shared/functions-manifest.ts) for new Functions and follow the current [Functions release checks](function-secret-management.md#complete-production-deployment). The temporary London guard deployment tooling has been retired. The account deletion, route cleanup and Suunto fan-out safeguards remain part of the production Functions.

The following sections preserve the original migration plan and rollback procedure for historical reference. Any future regional recovery requires a newly approved deployment plan.

## Original migration plan

Move the Quantified Self Functions and Cloud Tasks in London (`europe-west2`) to Frankfurt (`europe-west3`) in the existing `quantified-self-io` project. The maintainer chose an online cutover with the application available throughout. Reserve half a day for deployment, internal routing changes and checks after a rehearsal. Complete provider registration changes before booking the cutover window. Use application maintenance mode only as an explicitly approved fallback if a live transition cannot be verified. The actual duration depends on deployment quotas and queued work.

Firestore is already in Frankfurt, the primary Storage bucket is in the EU multi-region, and the original-file and debug bucket configuration stays in place. Keep the Firebase project, Auth accounts, provider tokens, Firestore data and paths, Storage objects, function names, secrets, triggers, runtime settings and user permissions. There is no user-data export/import or provider reauthorization step.

This documents the approved migration design and the source change. Record the production rollout evidence after it is separately approved and executed. Every production change below requires the maintainer's explicit approval for that action and target, including provider registration changes, maintenance mode, scheduler pauses, Functions deployment, Hosting publication, monitoring application and legacy resource deletion. Use the existing [Firebase CLI pin](firebase-tooling.md) and [Functions release checks](function-secret-management.md#complete-production-deployment).

## Inventory

Read-only production inventory on 2026-12-30 showed:

| Resource | Current location and count | Target |
| --- | --- | --- |
| App Functions | London, 203 (173 Gen 2, 30 Gen 1) | Frankfurt, same names and generation |
| Existing Functions | Frankfurt, 11 (billing and email, including the portal alias and subscription trigger) | Frankfurt |
| Newly merged Functions | `manageDemoAccounts`, `processDemoAccount`, `recoverDemoAccounts` (Gen 2, not deployed at inventory time) | Frankfurt |
| Cloud Tasks | London, 13 queues; Frankfurt, 1 existing billing queue; new demo worker queue | Frankfurt, 15 queues including the demo and billing queues |
| Scheduled jobs targeting London | 20 jobs in London, 11 Gen 1 jobs in Frankfurt | Frankfurt, target Frankfurt functions |
| Newly merged scheduled job | `recoverDemoAccounts`, not deployed at inventory time | Frankfurt, every 5 minutes UTC |
| Existing scheduled jobs targeting Frankfurt | 1 billing job | Frankfurt |
| Default Firestore | Frankfurt | Frankfurt |
| Primary activity Storage | EU multi-region | EU multi-region |

Both function generations are available in Frankfurt. Deployment source/artifact buckets in London or US regions are separate resources from the live Functions and the user-data buckets. Review those, Cloud Logging buckets, backups, secrets and other managed services separately before making broader residency claims. Firebase Hosting uses distributed serving infrastructure and third-party processors have their own locations.

Refresh the inventory from the approved release revision before the cutover window. Use metadata-only listings so no task bodies, provider credentials or personal data enter rollout notes.

```bash
gcloud functions list --project=quantified-self-io --regions=europe-west2 --format='table(name,state,environment)'
gcloud functions list --project=quantified-self-io --regions=europe-west3 --format='table(name,state,environment)'
gcloud tasks queues list --project=quantified-self-io --location=europe-west2 --format='table(name,state)'
gcloud tasks queues list --project=quantified-self-io --location=europe-west3 --format='table(name,state)'
gcloud scheduler jobs list --project=quantified-self-io --location=europe-west2 --format='table(name,state)'
gcloud scheduler jobs list --project=quantified-self-io --location=europe-west3 --format='table(name,state)'
```

The 217 discovered names match `develop`. The live inventory contains 214 Functions, all present in the release scope. The four Google Health Functions that were absent from the December 23 inventory are now deployed in London: `getGoogleHealthAPIAuthRequestTokenRedirectURI`, `requestAndSetGoogleHealthAPIAccessToken`, `googleHealthAPIWebhook`, and `fanOutGoogleHealthWebhookIngress`. The `generateBenchmarkAnalysis` callable is now deployed in London and included in the Frankfurt release scope. The three newly merged demo-account Functions (`manageDemoAccounts`, `processDemoAccount`, `recoverDemoAccounts`) use the shared region from the callable manifest, including the regional task destination. Include all three in the destination deployment list, provision the `processDemoAccount` queue before enabling the admin callable/recovery schedule, and verify demo-account monitoring. They were absent from the December 30 live inventory; include them even if deployed to London before cutover. Record the current pilot configuration and subscriber status during preflight, preserve any registered subscriber and its permanent URL, and verify delivery after the move. Review any later difference between the deployed inventory and the approved Function discovery output before the cutover window.

### Cloud Tasks

Deploy the existing task worker definitions first. Firebase creates the destination queues when deploying task queue functions. Compare IAM, rate and concurrency limits, retry policy and logging configuration in the two regions using queue metadata. The existing Frankfurt Stripe billing queue stays on its current configuration.

| Worker / queue ID | Durable work to reconcile |
| --- | --- |
| `processWorkoutTask` | Garmin, Suunto, COROS, Wahoo and supported file import work |
| `processRouteSyncTask` | Inbound saved routes |
| `processRouteDeliverySyncTask` | Outbound saved routes |
| `processActivitySyncTask` | Outbound activity sync |
| `processSleepSyncTask` | Health and Sleep imports |
| `processConnectionHistoryTask` | Connection History runs and progress |
| `processGarminHealthBackfillTask` | Garmin Health history windows |
| `processTrainingDeliveryTask` | Planned workout deliveries |
| `processSportsLibReparseTask` | Ordinary activity reparses |
| `processSportsLibReparseHeavyTask` | Heavy activity reparses |
| `processSportsLibRouteReparseTask` | Route reparses |
| `processDerivedMetricsIngressTask` | Derived-metric admission |
| `processDerivedMetricsTask` | Derived-metric calculation |
| `processDemoAccount` (new) | Durable demo-account creation, refresh and expiration |

For each queue, inspect the settings and count pending tasks in both regions. For example:

```bash
gcloud tasks queues describe processWorkoutTask --location=europe-west2 --project=quantified-self-io --format='json(name,state,rateLimits,retryConfig,stackdriverLoggingConfig)'
gcloud tasks list --queue=processWorkoutTask --location=europe-west2 --project=quantified-self-io --format='value(name)' | wc -l
```

Cloud Tasks names are regional. Existing pending tasks do not move automatically. Continue dispatching existing London tasks until all lanes are drained, including future-scheduled tasks, or reconcile them against their durable Firestore revisions using the existing recovery procedures. Keep the old queue and its worker available until its remaining work is complete or explicitly reconciled. A zero task count alone does not establish that a durable import, delivery or reparse has completed. Check the Admin queue views, run progress, leases, retry and dead-letter state. Never purge queues, reset leases in bulk, replay completed sends or export actual task payloads for this migration.

## Provider callbacks

### Prerequisite: permanent webhook domain

`https://webhooks.quantified-self.io` is active with verified DNS, HTTPS and all ten London-backed rewrites. The hostname and paths are the permanent partner-facing contract. Firebase Hosting routes requests to the existing HTTP Functions, so the region can change independently of provider registrations.

Reuse the deployed Firebase Hosting site `quantified-self-io-webhooks` and its `webhooks` target, with `firebase.webhooks.json` as the dedicated configuration. The merged [permanent webhook prerequisite](https://github.com/jimmykane/quantified-self/pull/1211) established the protected Garmin patterns and existing provider paths, and the merged [Google Health route](https://github.com/jimmykane/quantified-self/pull/1214) added the exercise path. This migration changes all ten rewrite regions to `europe-west3`. Keep the dedicated site independent of normal production and beta website deployments. The Frankfurt cutover requires separate production approval.

The initial site provisioning and DNS setup are complete. See [permanent provider webhook Hosting](provider-webhook-hosting.md) for provisioning and verification guidance. During cutover, use the existing site and managed certificate. Firebase Hosting uses a global CDN, while receiver compute stays in the selected region.

| Provider | Registered webhook/notification to check | Permanent URL | Existing receiver |
| --- | --- | --- | --- |
| Garmin Connect / Activity API | Activity file notification (all configured file/Ping types) | `https://webhooks.quantified-self.io/insertGarminAPIActivityFileToQueue/<GARMIN_CALLBACK_CREDENTIAL>/API` | `insertGarminAPIActivityFileToQueue` |
| Garmin Health API | All configured Sleep and Health summary Ping/Pull types | `https://webhooks.quantified-self.io/receiveGarminAPIHealthData/<GARMIN_CALLBACK_CREDENTIAL>/API` | `receiveGarminAPIHealthData` |
| Garmin | User deregistration (including any legacy alias registration) | `https://webhooks.quantified-self.io/deauthorizeGarminAPIUsers/<GARMIN_CALLBACK_CREDENTIAL>/API` | `deauthorizeGarminAPIUsers` |
| Garmin | User permission changes | `https://webhooks.quantified-self.io/receiveGarminAPIUserPermissions/<GARMIN_CALLBACK_CREDENTIAL>/API` | `receiveGarminAPIUserPermissions` |
| Suunto | Workout notifications | `https://webhooks.quantified-self.io/suunto/workouts` | `insertSuuntoAppActivityToQueue` |
| Suunto | Saved-route notifications | `https://webhooks.quantified-self.io/suunto/routes` | `insertSuuntoAppRouteToQueue` |
| Suunto | 24/7 Activity, daily statistics and Recovery notifications | `https://webhooks.quantified-self.io/suunto/health` | `receiveSuunto247Data` |
| COROS | Workout/file notifications | `https://webhooks.quantified-self.io/coros/workouts` | `insertCOROSAPIWorkoutDataToQueue` |
| Wahoo | Existing registered webhook events | `https://webhooks.quantified-self.io/wahoo/activities` | `wahooAPIWebhook` |
| Google Health | Automatic exercise subscriber (production pilot) | `https://webhooks.quantified-self.io/google-health/exercise` | `googleHealthAPIWebhook` |
| Stripe | Billing webhook and billing job processing | Keep its existing registered Frankfurt URL and signing secret. | `stripeBillingWebhook` |

The Garmin callback paths preserve their existing credential-bearing suffix and case. `<GARMIN_CALLBACK_CREDENTIAL>` is a placeholder for the existing private value. The deployed deregistration export is `deauthorizeGarminAPIUsers`. The four patterns match the existing protected path shape, and the same receiver validates the credential. For current exported callbacks, only the hostname changes. Handle the complete Garmin URL privately during registration, and exclude credential-bearing URLs from source, tickets, chat, screenshots and rollout evidence.

Use Hosting rewrites rather than redirects. Preserve request methods, raw body bytes, query parameters, provider authentication headers, signature checks and response status/body. Verify the actual registered URL in every partner portal or with its support contact. The current direct regional base is `https://europe-west2-quantified-self-io.cloudfunctions.net/`. Retain the old values privately for rollback. The underlying function names, signing keys, OAuth application credentials, event types and eligibility checks stay the same.

The prerequisite tests the protected Garmin paths and all provider rewrites through local Hosting using synthetic credentials. Firebase Hosting has a 60-second timeout, while the COROS Function allows 300 seconds. A 30-day production sample from November 23 to December 23 contained 4,872 logged HTTP 200 executions, with p99 3.9 seconds and a maximum of 6.1 seconds. On December 24, the actual COROS receiver processed a synthetic batch of 1,000 workouts through local Hosting, Functions, Firestore and Tasks emulators in 5.87 seconds, with all 1,000 queue entries persisted and tasks enqueued. The maintainer chose local-only verification and later authorized the COROS URL cutover. Maximum-size timing through managed Hosting remains unverified. Watch large production batches during the regional move. If admissions cannot meet the Hosting limit, use bounded durable ingestion and background fan-out, preserving the supported batch size and durable acknowledgement contract.

The initial partner URL rollout has progressed: Suunto portal readback and workout, Health/Sleep and signed route checks passed; the maintainer confirmed the Garmin and Wahoo callback updates, and Wahoo imported a test workout. COROS confirmed the workout and status-check URL changes on December 28. The status check and real notification batches returned HTTP 200 with zero receiver or authentication errors; an import for a connected account has yet to be observed since that confirmation. Before the Frankfurt cutover, refresh private partner registration readback and normal delivery evidence, including COROS committed imports and any active Google Health subscriber. For low-frequency Garmin deregistration and permission notifications and Suunto saved routes, preserve the available configuration and safe-check evidence and record any delivery evidence still pending. Keep the existing London receivers available throughout the reviewed transition.

The provider OAuth redirects are app URLs under `/services?serviceName=…&connect=1` on the existing approved origins (including beta where applicable). They stay registered as they are because the hostname/path and OAuth application are the same. The Android `/android/provider-callback` rewrite, public `/mcp` and `/.well-known/...` routes and `/email/unsubscribe` are also stable app URLs. Their normal production and beta Hosting rewrites now point to Frankfurt for the region cutover. Existing MCP token grants and client registrations stay intact. The Assistant and Training MCP tool and permission contracts are unchanged by this region-only change.

Provider QA after the change needs a consenting owned test account and a fresh provider-generated activity/notification or supported history request. Verify the provider's delivery result, the receiver's successful admission and the actual committed activity, route or Health/Sleep record. Do not send synthetic production notifications or replay other users' payloads. Use provider retry/history mechanisms for missed work during the maintenance period according to the existing [integration guide](provider-integration-guide.md). Garmin's [bounded Summary Resender recovery](garmin-integration.md) is reserved for separately approved recovery of missed/expired callbacks, not bulk replay.

## Cutover

### Before the window

1. Complete the permanent webhook prerequisite, including the dedicated Hosting configuration and all provider registration confirmations. Incorporate the prerequisite into the migration branch and verify the same exact routes point to Frankfurt. Review and approve the release candidate on the migration PR. Compare it to the currently deployed revisions and resolve any unrelated changes first. Verify prerequisites for newly merged features against the actual deployed release. In particular, check the [demo-account release gates](demo-accounts.md#release-gates) for Rules, indexes, Storage and the queue invocation permissions before enabling the new demo writers or Admin UI; coordinate any still-pending resource updates under their separately approved rollout. Run the Functions build, complete entrypoint check, secret check, frontend and monitoring checks. The entrypoint guard verifies every source-defined Function has exactly `europe-west3` as its compute region. Verify regional quotas and destination availability, the existing service accounts, secret bindings, and provider portal access.
2. Record the current webhook, production and beta Hosting release IDs and the source revision of every London function. Preserve the current queue policies, scheduler settings, provider registrations and channel IDs. Keep this metadata outside the repository. Prepare rollback from the previous approved code revision with the original region configuration. Check the Firebase Auth, Firestore and Storage project identifiers are unchanged.
3. Prepare the exact reviewed list of deployment names from the complete source discovery and live inventory, including newly merged Functions that have yet to be deployed, grouped by role (task workers, HTTP/callable receivers, Firestore/Auth/event triggers, and scheduled functions). Use batches of at most ten to reduce quota pressure. Existing Frankfurt billing/mail functions do not need a regional change. Run the Firebase CLI dry run against the reviewed list first, for example:

   ```bash
   npm run firebase -- --version
   npm run firebase -- deploy --only functions:processWorkoutTask,functions:processRouteSyncTask,functions:processRouteDeliverySyncTask --dry-run --project quantified-self-io
   ```

4. Deploy the Frankfurt task workers and HTTP/callable targets in reviewed batches first, while leaving London serving the current app. This includes the admin maintenance callables and provider receivers. Keep the permanent webhook site routed to London until activation. Do not switch client paths or enable new scheduler/event consumers yet. Only use the approved migration revision. The pinned Firebase CLI 15.34.2 presents a deletion prompt for the old region. When creating the destination, answer **No** to that deletion prompt. The CLI continues creating the destination without deleting London. Do not use `--force` or the non-interactive whole-Functions workflow during the regional overlap. Example of the approved interactive batch command (repeat with the exact reviewed names):

   ```bash
   npm run firebase -- deploy --only functions:processWorkoutTask,functions:processRouteSyncTask,functions:processRouteDeliverySyncTask --project quantified-self-io
   ```

   Check the new workers are active and the task queues match the original settings. For each stage check Function generation, runtime configuration, service account, endpoint invocation access, and secrets. Verify that no source or credential changes were introduced by deployment tooling.

### Online cutover and activation

1. Keep production and beta available during the cutover. Predeploy and verify the destination workers, HTTP and callable targets before routing traffic there. Pause only the scheduled producers and event-consumer lanes being moved; keep provider ingress accepting durable work and retain London endpoints for cached clients and in-flight work. Avoid operator-initiated bulk jobs during the transition. Record the beginning of the cutover for later reconciliation. If a specific consumer cannot be safely transitioned while live, halt that lane and coordinate its quiescence or an explicitly approved maintenance fallback before switching it.
2. Pause the old-region scheduled producers in the scheduler locations read back above (including the Frankfurt-hosted Gen 1 jobs whose names end in `-europe-west2`). Preserve their original schedule, time zone and paused/enabled state. Example for an explicitly reviewed scheduler, using its actual scheduler location:

   ```bash
   gcloud scheduler jobs pause firebase-schedule-scheduleSuuntoSleepSync-europe-west2 --location=europe-west2 --project=quantified-self-io
   gcloud scheduler jobs pause firebase-schedule-refreshSuuntoAppRefreshTokens-europe-west2 --location=europe-west3 --project=quantified-self-io
   ```

   Let already-claimed work complete. For all existing London task queues, assess active and future work as described above; leave workers running while work drains. If the demo worker was deployed in London after the inventory, include its queue and recovery schedule in the same transition. Separately review already-triggered Pub/Sub/Eventarc retries. Resume the old producers if the cutover window is aborted before switching.
3. Deploy the Frankfurt background consumers and schedules in the reviewed batches. When a matching London trigger is still installed, Google may deliver the same event to both triggers. Verify the specific shared idempotency/receipt behavior for overlapping consumers before creating them. For a consumer whose cross-region overlap is unsafe, quiesce its producer, wait for in-flight delivery, replace the London trigger while its source is quiet, and reconcile source changes made during the gap. This includes Auth deletion, subscription/disconnect cleanup, Firestore write processors, Training delivery, queue admission, notifications and file cleanup. New scheduled jobs must retain their prior schedule, time zone and configuration; preserve pre-existing intentionally paused jobs. Pause an automatically enabled replacement if the lane is not ready yet. Keep the existing Frankfurt billing and email triggers active and account for their writes during trigger replacement.

   For `cleanupUserAccounts`, `cleanupRouteFiles`, and `fanOutSuuntoHealthWebhookIngress`, release the guards in London first. The account deletion tombstone and route deletion receipt serialize cleanup across regions. The Suunto ingress document serializes fan-out and retains the original coalescing bucket across retries. An interrupted invocation leaves a claim that can be retried after its lease expires.

   - Prepare a London deployment build in an isolated checkout of the approved signed migration revision. Set `FUNCTIONS_REGION` to `europe-west2` in [`shared/functions-manifest.ts`](../shared/functions-manifest.ts) as the sole source change. Record the signed source revision and tree, the reviewed one-line patch, and the compiled package digest together. Pin that London package for the deployment. Keep the approved migration checkout for the Frankfurt package.
   - Build Functions and inspect the compiled Firebase discovery manifest for each package. Require the exact three exports above to declare only `europe-west2` in the London package and only `europe-west3` in the Frankfurt package. Compare the trigger generation, event filters, retry settings, runtime options, and secret bindings against the captured deployment metadata. Run the local duplicate-delivery and recovery tests before releasing either package.
   - The completed London guard deployment used the [archived scoped deployment command](https://github.com/jimmykane/quantified-self/blob/4b86101c35c4c342e72c8699e8334c8b274568bc/tools/deploy-london-event-guards.mjs) and [archived Firebase configuration](https://github.com/jimmykane/quantified-self/blob/4b86101c35c4c342e72c8699e8334c8b274568bc/firebase.london-event-guards.json). The predeploy hooks built Functions, checked upload files and secret bindings, and verified the three guarded exports targeted London. The verified London package passed the scoped dry run before deployment.

     Decline any deletion prompt. Read back the three active London versions, confirm the deployed guard code matches the pinned package, and verify event routing and active Cloud Run traffic where applicable. Allow the previous versions' maximum configured invocation time to elapse after the guarded versions take over and confirm old invocations have drained. Hold the Frankfurt triggers until this evidence is recorded.
   - From the verified Frankfurt package, dry-run and apply the same three-function filter with the default Frankfurt predeploy configuration. In the interactive Firebase prompt, decline deletion of the London copies. Verify Frankfurt source, runtime and event routing.

     ```bash
     npm run firebase -- deploy --only functions:cleanupUserAccounts,functions:cleanupRouteFiles,functions:fanOutSuuntoHealthWebhookIngress --project quantified-self-io --dry-run
     npm run firebase -- deploy --only functions:cleanupUserAccounts,functions:cleanupRouteFiles,functions:fanOutSuuntoHealthWebhookIngress --project quantified-self-io
     ```

4. Switch only the dedicated webhook Hosting site's reviewed rewrites to `europe-west3` after the destination receivers, task queues and required consumers are active. Existing partner-facing URLs remain identical. Preserve the active Google Health pilot configuration, including its exact runtime subscription name and credentials. If the subscriber has yet to be registered, handle registration as a separately approved activation after route verification. Publish the Frankfurt-targeted site from the approved migration revision:

   ```bash
   npm run firebase -- deploy --only hosting:webhooks --config firebase.webhooks.json --project quantified-self-io
   ```

   Confirm the same HTTPS hostname, exact paths, authentication/response behavior and durable owned-account provider deliveries now reach Frankfurt. Leave the old direct London HTTP receivers available for delayed requests during the transition. Continue draining all London work. Catch up the cutover interval through normal revision-aware recovery/history workflows; never blindly replay completed outbound operations.
5. Before publishing either Hosting build that exposes the Demo accounts Admin UI, complete the [demo-account first-rollout gate](demo-accounts.md#release-gates). Verify the Frankfurt `processDemoAccount` queue/worker and `manageDemoAccounts` callable are ready. If `recoverDemoAccounts` is newly deployed, explicitly verify its Frankfurt scheduler is **enabled** with the configured five-minute UTC schedule; apply the approved demo-account monitoring bundle and verify the recovery heartbeat appears from the Frankfurt service, the policies are enabled, and their notification channel is the reviewed verified channel. Run the isolated Admin core rehearsal for failed enqueue followed by recovery and committed readiness. Hold the Hosting release if recovery or alert routing is unverified. Keep the existing app available during these checks.
6. Publish the Frankfurt-targeted production and beta Hosting builds from the approved revision. The normal merge/promotion to `develop` and `main` triggers their respective Hosting deployments; obtain approval for both and confirm the corresponding deployed revision. Coordinate Functions first: deploying Hosting before the destination callables exist would break the app. If a manual Hosting rollout is approved, use the existing production and beta build/deploy scripts with the corresponding target. Verify `/mcp`, OAuth metadata, Android handoff (beta), email unsubscribe and authenticated callable/upload routes; cached web or APK clients must update to a Frankfurt-targeting build. Keep both regional callable targets available until the new Hosting verification is complete and cached-client traffic has moved. There is no browser UI redesign or plugin contract publication in this migration.
7. Reapply the remaining region-sensitive monitoring definitions (below) to the existing owned metrics, alert policies and dashboards. Verify alert routing while monitoring both regions. Resume the replacement producers that were enabled before migration. Verify newly approved producers, including the first demo recovery schedule, remain enabled. Keep the existing billing/mail configuration. Confirm the 14 new Frankfurt queues (including the demo-account queue) are configured and processing eligible work, and the old queues are draining without unexpected retries, dead letters or duplicates.
8. Complete the business-flow acceptance checks while the application remains online. If a provider still calls an old direct London URL, leave the same endpoint/worker available for a bounded, reviewed transition and continue observing it. Confirm the permanent registration and investigate before retirement. Final London removal waits for that provider and queue rather than losing data.

### Monitoring activation

The read-only starting inventory contained 12 QS dashboards (including Stripe billing), 93 QS alert policies and 162 `qs_` logging metrics. The source definitions of 12 bundles, including the new demo-account monitoring, have Frankfurt resource labels for native queue/Function/Cloud Run metrics and structured log filters; the billing bundle was already Frankfurt. Existing ownership, metric/alert/dashboard identities, thresholds, rate limits, privacy-preserving telemetry and notification channels stay the same. Reapply each affected bundle to the existing channel in the same project. If the demo-account bundle has yet to be activated, use the reviewed existing channel when creating its monitoring resources. A preview requires no network; for example:

```bash
node tools/cleanup-monitoring/cli.mjs --project=quantified-self-io
node tools/cleanup-monitoring/cli.mjs --project=quantified-self-io --notification-channel=projects/quantified-self-io/notificationChannels/EXISTING_CHANNEL_ID --apply --confirm-project=quantified-self-io
```

Use the existing independently reviewed channel for each bundle. The same command pattern applies to `activity-delivery-monitoring`, `cleanup-monitoring`, `connection-history-monitoring`, `derived-metrics-monitoring`, `demo-account-monitoring`, `email-monitoring`, `health-sleep-monitoring`, `import-monitoring`, `reparse-monitoring`, `route-monitoring`, `training-monitoring` and `web-push-monitoring`. Inspect existing policy/channel membership before applying. Test coverage checks exact resource labels, log filters, ownership and no duplicate reapplication. During the overlap, observe old-region native queue depth, attempts and errors separately; the new definitions intentionally select Frankfurt. After applying, verify the existing dashboards have Frankfurt time series at the expected naturally occurring traffic, the original channel and policies remain, and the old metrics need no purge. Do not force test emails or inject errors into production.

### Verification and retirement

- All reviewed Function targets are active in Frankfurt with the same generation, trigger type, options, access and secret bindings. All migrated queue names exist in Frankfurt with matching settings. Verify each scheduler's location, target, schedule, time zone and enabled/paused state, including the eleven old Gen 1 scheduled jobs whose scheduler itself was already in Frankfurt.
- Verify the dedicated webhook Hosting release points all ten permanent paths to Frankfurt and compare the prior London route map. Confirm existing provider registrations remain on the permanent URLs and check delivery from any registered Google Health subscriber. Any pending pilot activation remains a separate approved operation.
- Owned-account smoke checks cover sign-in, manual upload, download, training and Health reads, Assistant/MCP, provider import and delivery, connected account status, admin queue status, and billing portal/renewal status. Confirm data commits and real provider delivery receipts; use non-mutating reads when possible. Any live write or provider test requires separate consent/approval.
- Review Cloud Logging and the queue/admin views across the cutover interval. Check outstanding work, stale leases, terminal failures, and new-vs-existing provider arrivals. Confirm legacy HTTP endpoints receive no legitimate provider/client traffic during an agreed observation window. For authentication/account deletion and notifications, verify deployment metadata and offline tests; do not delete real accounts or send real mail simply to test.
- Once each old endpoint is safe to remove, obtain separate approval identifying its exact London scope. Run region-qualified deletion of only the reviewed London function names (repeat batches, never omit the region). For example:

  ```bash
  npm run firebase -- functions:delete processWorkoutTask processRouteSyncTask processRouteDeliverySyncTask --region europe-west2 --project quantified-self-io
  ```

  Verify Frankfurt is still active and the associated old scheduler/Pub/Sub/Eventarc resources are gone. Use exact-source cleanup for approved orphaned resources only. Verify each old task queue is empty and its associated durable state accounted for before approval to delete that specific queue, for example:

  ```bash
  gcloud tasks queues delete processWorkoutTask --location=europe-west2 --project=quantified-self-io
  ```

  The legacy queue and Function commands are deliberately region-qualified; repeat only for the approved inventory. Refresh the read-only inventory and check no London functions, active queues, or scheduler jobs targeting London remain. Do not delete Firestore, Auth, Storage, secrets, Artifact Registry or deployment source buckets as part of this cutover.
- Update the active-deployment evidence (Functions revision, Hosting revisions, provider readback, queue/scheduler state, monitoring and acceptance results). Keep both app environments available after successful smoke checks. If fallback maintenance was used, remove it only after verification. Observe both regions for the agreed transition period (initially 48 hours) before retiring London.

## Rollback

Pause further London retirement if verification fails. Keep the currently working app paths available and use maintenance mode only if needed for an approved recovery. The permanent webhook hostname remains live throughout rollback; app maintenance mode does not gate provider requests.

1. Keep the currently serving Frankfurt webhook and app Hosting releases in place while preparing London. Compare the captured London release mappings, callable manifest, and worker dependencies against the live inventory. If any target has been retired, use the captured previous approved Functions revision and its existing secret bindings to recreate the destination London workers/queues first, then the HTTP and callable targets. Restore the required event consumers only with verified overlap safety or source quiescence. Leave the old schedules paused during preparation.
2. Before restoring **any** London-targeted Hosting release, verify every Function referenced by that release is active, callable/HTTP access and secret bindings are correct, and its dependent queues and consumers are ready. Verify the London receiver through a safe direct-endpoint readiness and durable-admission check, and check that any newly recreated queue can accept and dispatch work. Confirm the permanent URL still reaches its current Frankfurt receiver during preparation. If London readiness is incomplete, keep the current Hosting mappings and recover the missing dependencies before proceeding.
3. Once London readiness has passed, restore the captured London webhook Hosting release and previous production/beta Hosting releases. Confirm authentication, successful admission and committed provider work through the same permanent URLs. Resume the originally enabled London schedules only after pausing the corresponding Frankfurt schedules and quiescing or safely replacing event consumers. Keep both sets of worker queues until durable pending work is completed or reconciled.
4. Reapply the previous monitoring definitions for the restored region, verify the queue state and accepted business flows, and remove maintenance mode if fallback maintenance was used. Preserve Firestore data, provider grants and completed-delivery identities throughout rollback.

Rehearse the partial-retirement case before the cutover window: with one London receiver and its worker unavailable, confirm the permanent URL still admits work through Frankfurt; restore the London queue/worker and receiver, verify durable admission directly, then switch the Hosting rewrite to London and confirm durable admission through the unchanged permanent path. Record readiness, the regional destination, and the persisted queue and dispatch evidence before and after the switch. Run the isolated, synthetic rehearsal with:

```bash
node tools/test-webhook-region-rollback.mjs
```

The rehearsal exercises the real COROS admission handler, two regional receiver and task-worker fixtures, and Firestore-backed queue documents and task receipts. It keeps the same loopback URL and exports/imports Firestore state between the three local Hosting configurations. The worker records synthetic task receipts without downloading provider data. Use the production rollout acceptance checks for management-plane readiness and real provider delivery.

The completion condition is EU-region app-owned backend compute and EU primary stored user data. Statements about every managed service or external processor require separate data-residency verification.

References: [Firebase Hosting rewrites and the 60-second limit](https://firebase.google.com/docs/hosting/functions), [custom domain hosting](https://firebase.google.com/docs/hosting/custom-domain), [multiple Hosting sites](https://firebase.google.com/docs/hosting/multisites), [Hosting pricing](https://firebase.google.com/docs/hosting/usage-quotas-pricing), [Firebase region migration and client routing](https://firebase.google.com/docs/functions/locations), [Functions deployment and event migration](https://firebase.google.com/docs/functions/manage-functions), [regional Cloud Tasks queues](https://cloud.google.com/tasks/docs/creating-queues).
