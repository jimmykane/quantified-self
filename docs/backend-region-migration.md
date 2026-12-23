# Backend migration to Frankfurt

Move the Quantified Self Functions and Cloud Tasks in London (`europe-west2`) to Frankfurt (`europe-west3`) in the existing `quantified-self-io` project. A planned maintenance window is acceptable. Reserve half a day for deployment, provider portal changes and checks after a rehearsal. The actual duration depends on deployment quotas, queued work and provider access.

Firestore is already in Frankfurt, the primary Storage bucket is in the EU multi-region, and the original-file and debug bucket configuration stays in place. Keep the Firebase project, Auth accounts, provider tokens, Firestore data and paths, Storage objects, function names, secrets, triggers, runtime settings and user permissions. There is no user-data export/import or provider reauthorization step.

This documents the approved migration design and the source change. Record the production rollout evidence after it is separately approved and executed. Every production change below requires the maintainer's explicit approval for that action and target, including provider registration changes, maintenance mode, scheduler pauses, Functions deployment, Hosting publication, monitoring application and legacy resource deletion. Use the existing [Firebase CLI pin](firebase-tooling.md) and [Functions release checks](function-secret-management.md#complete-production-deployment).

## Inventory

Read-only production inventory on 2026-12-23 showed:

| Resource | Current location and count | Target |
| --- | --- | --- |
| App Functions | London, 198 (168 Gen 2, 30 Gen 1) | Frankfurt, same names and generation |
| Existing Functions | Frankfurt, 11 (billing and email, including the portal alias and subscription trigger) | Frankfurt |
| Cloud Tasks | London, 13 queues | Frankfurt, same queue IDs |
| Scheduled jobs targeting London | 20 jobs in London, 11 Gen 1 jobs in Frankfurt | Frankfurt, target Frankfurt functions |
| Default Firestore | Frankfurt | Frankfurt |
| Primary activity Storage | EU multi-region | EU multi-region |

Both function generations are available in Frankfurt. Deployment source/artifact buckets in London or US regions are separate resources from the live Functions and the user-data buckets. Review those, Cloud Logging buckets, backups, secrets and other managed services separately before making broader residency claims. Firebase Hosting uses distributed serving infrastructure and third-party processors have their own locations.

Refresh the inventory from the approved release revision before the maintenance window. Use metadata-only listings so no task bodies, provider credentials or personal data enter rollout notes.

```bash
gcloud functions list --project=quantified-self-io --regions=europe-west2 --format='table(name,state,environment)'
gcloud functions list --project=quantified-self-io --regions=europe-west3 --format='table(name,state,environment)'
gcloud tasks queues list --project=quantified-self-io --location=europe-west2 --format='table(name,state)'
gcloud tasks queues list --project=quantified-self-io --location=europe-west3 --format='table(name,state)'
gcloud scheduler jobs list --project=quantified-self-io --location=europe-west2 --format='table(name,state)'
gcloud scheduler jobs list --project=quantified-self-io --location=europe-west3 --format='table(name,state)'
```

Compare the deployed inventory with the reviewed Function discovery output. New exports or retired functions that differ from today's inventory need their own reviewed rollout scope. Google Health, in particular, has disabled feature flags and its webhook/fan-out exports were absent from the live inventory. Keep those flags off and obtain any required credentials and release approval independently. For a live-region migration, do not introduce new provider activation or deploy unrelated unreleased changes.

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

For each queue, inspect the settings and count pending tasks in both regions. For example:

```bash
gcloud tasks queues describe processWorkoutTask --location=europe-west2 --project=quantified-self-io --format='json(name,state,rateLimits,retryConfig,stackdriverLoggingConfig)'
gcloud tasks list --queue=processWorkoutTask --location=europe-west2 --project=quantified-self-io --format='value(name)' | wc -l
```

Cloud Tasks names are regional. Existing pending tasks do not move automatically. Continue dispatching existing London tasks until all lanes are drained, including future-scheduled tasks, or reconcile them against their durable Firestore revisions using the existing recovery procedures. Keep the old queue and its worker available until its remaining work is complete or explicitly reconciled. A zero task count alone does not establish that a durable import, delivery or reparse has completed. Check the Admin queue views, run progress, leases, retry and dead-letter state. Never purge queues, reset leases in bulk, replay completed sends or export actual task payloads for this migration.

## Provider callbacks

The existing direct regional endpoint base is `https://europe-west2-quantified-self-io.cloudfunctions.net/`. Replace that base with `https://europe-west3-quantified-self-io.cloudfunctions.net/` for the endpoints registered directly with providers. Function paths, event types, signing keys, OAuth application credentials, query/routing parameters (if present) and expected authentication stay the same. Confirm the actual registered URL in each partner portal or with its support contact before the cutover. If it already uses a stable front proxy or domain, route that domain to Frankfurt instead. Retain the old values privately for rollback.

| Provider | Registered webhook/notification to check | New direct webhook URL |
| --- | --- | --- |
| Garmin Connect / Activity API | Activity file notification (all configured file/Ping types) | `https://europe-west3-quantified-self-io.cloudfunctions.net/insertGarminAPIActivityFileToQueue` |
| Garmin Health API | All configured Sleep and Health summary Ping/Pull types | `https://europe-west3-quantified-self-io.cloudfunctions.net/receiveGarminAPIHealthData` |
| Garmin | User deregistration | `https://europe-west3-quantified-self-io.cloudfunctions.net/receiveGarminAPIDeregistration` (or `https://europe-west3-quantified-self-io.cloudfunctions.net/deauthorizeGarminAPIUsers` if the legacy alias is registered) |
| Garmin | User permission changes | `https://europe-west3-quantified-self-io.cloudfunctions.net/receiveGarminAPIUserPermissions` |
| Suunto | Workout notifications | `https://europe-west3-quantified-self-io.cloudfunctions.net/insertSuuntoAppActivityToQueue` |
| Suunto | Saved-route notifications | `https://europe-west3-quantified-self-io.cloudfunctions.net/insertSuuntoAppRouteToQueue` |
| Suunto | 24/7 Activity, daily statistics and Recovery notifications | `https://europe-west3-quantified-self-io.cloudfunctions.net/receiveSuunto247Data` |
| COROS | Workout/file notifications | `https://europe-west3-quantified-self-io.cloudfunctions.net/insertCOROSAPIWorkoutDataToQueue` |
| Wahoo | Existing registered webhook events | `https://europe-west3-quantified-self-io.cloudfunctions.net/wahooAPIWebhook` |
| Google Health | Automatic exercise subscriber, only if a real pilot subscriber exists | `https://europe-west3-quantified-self-io.cloudfunctions.net/googleHealthAPIWebhook` (disabled; do not activate for migration) |
| Stripe | Billing webhook and billing job processing | Already Frankfurt. Keep the registered endpoint and signing secret. |

The table is based on the source receiver exports and live Function inventory. Confirm the registered URLs with each partner. Check all event subscriptions independently, especially Garmin's per-type configuration and Suunto's route/Health registration. If a partner must make the change on our behalf, arrange it before the maintenance window. Also check any partner-side outbound egress IP restrictions, if present.

The provider OAuth redirects are app URLs under `/services?serviceName=…&connect=1` on the existing approved origins (including beta where applicable). They stay registered as they are because the hostname/path and OAuth application are the same. The Android `/android/provider-callback` rewrite, public `/mcp` and `/.well-known/...` routes and `/email/unsubscribe` are also stable app URLs. Hosting rewrites now point to Frankfurt; update both production and beta Hosting during the cutover. Existing MCP token grants and client registrations stay intact. The Assistant and Training MCP tool and permission contracts are unchanged by this region-only change.

Provider QA after the change needs a consenting owned test account and a fresh provider-generated activity/notification or supported history request. Verify the provider's delivery result, the receiver's successful admission and the actual committed activity, route or Health/Sleep record. Do not send synthetic production notifications or replay other users' payloads. Use provider retry/history mechanisms for missed work during the maintenance period according to the existing [integration guide](provider-integration-guide.md). Garmin's [bounded Summary Resender recovery](garmin-integration.md) is reserved for separately approved recovery of missed/expired callbacks, not bulk replay.

## Cutover

### Before the window

1. Review and approve the release candidate on the migration PR. Compare it to the currently deployed revisions and resolve any unrelated changes first. Run the Functions build, complete entrypoint check, secret check, frontend and monitoring checks. The entrypoint guard verifies every source-defined Function has exactly `europe-west3` as its compute region. Verify regional quotas and destination availability, the existing service accounts, secret bindings, and provider portal access.
2. Record the current production and beta Hosting release IDs and the source revision of every London function. Preserve the current queue policies, scheduler settings, provider registrations and channel IDs. Keep this metadata outside the repository. Prepare rollback from the previous approved code revision with the original region configuration. Check the Firebase Auth, Firestore and Storage project identifiers are unchanged.
3. Prepare the exact reviewed list of deployment names, grouped by role (task workers, HTTP/callable receivers, Firestore/Auth/event triggers, and scheduled functions). Use batches of at most ten to reduce quota pressure. Existing Frankfurt billing/mail functions do not need a regional change. Run the Firebase CLI dry run against the reviewed list first, for example:

   ```bash
   npm run firebase -- --version
   npm run firebase -- deploy --only functions:processWorkoutTask,functions:processRouteSyncTask,functions:processRouteDeliverySyncTask --dry-run --project quantified-self-io
   ```

4. Deploy the Frankfurt task workers and HTTP/callable targets in reviewed batches first, while leaving London serving the current app. This includes the admin maintenance callables and provider receivers. Do not switch webhooks, client paths, or enable new scheduler/event consumers yet. Only use the approved migration revision. The pinned Firebase CLI 15.34.2 presents a deletion prompt for the old region. When creating the destination, answer **No** to that deletion prompt. The CLI continues creating the destination without deleting London. Do not use `--force` or the non-interactive whole-Functions workflow during the regional overlap. Example of the approved interactive batch command (repeat with the exact reviewed names):

   ```bash
   npm run firebase -- deploy --only functions:processWorkoutTask,functions:processRouteSyncTask,functions:processRouteDeliverySyncTask --project quantified-self-io
   ```

   Check the new workers are active and the task queues match the original settings. For each stage check Function generation, runtime configuration, service account, endpoint invocation access, and secrets. Verify that no source or credential changes were introduced by deployment tooling.

### Maintenance and activation

1. Enable the existing app maintenance mode for production and beta and confirm a normal account cannot access authenticated workspaces. Suspend operator-initiated writes/imports/reparses, avoid new OAuth authorizations and account-deletion operations during the window, and coordinate external MCP/API clients. The UI maintenance flag alone does not freeze provider ingress, background jobs, Stripe events or cached clients. Keep provider ingress accepting durable work until the replacement paths are available. Record the beginning of the cutover for later reconciliation.
2. Pause the old-region scheduled producers in the scheduler locations read back above (including the Frankfurt-hosted Gen 1 jobs whose names end in `-europe-west2`). Preserve their original schedule, time zone and paused/enabled state. Example for an explicitly reviewed scheduler, using its actual scheduler location:

   ```bash
   gcloud scheduler jobs pause firebase-schedule-scheduleSuuntoSleepSync-europe-west2 --location=europe-west2 --project=quantified-self-io
   gcloud scheduler jobs pause firebase-schedule-refreshSuuntoAppRefreshTokens-europe-west2 --location=europe-west3 --project=quantified-self-io
   ```

   Let already-claimed work complete. For all 13 task queues, assess active and future work as described above; leave workers running while work drains. Separately review already-triggered Pub/Sub/Eventarc retries. Resume the old producers if the maintenance window is aborted before switching.
3. Deploy the Frankfurt background consumers and schedules in the reviewed batches. When a matching London trigger is still installed, Google may deliver the same event to both triggers. Verify the specific shared idempotency/receipt behavior for overlapping consumers before creating them. For a consumer whose cross-region overlap is unsafe, quiesce its producer, wait for in-flight delivery, replace the London trigger while its source is quiet, and reconcile source changes made during the gap. This includes Auth deletion, subscription/disconnect cleanup, Firestore write processors, Training delivery, queue admission, notifications and file cleanup. New scheduled jobs must retain their prior schedule, time zone and configuration; preserve pre-existing intentionally paused jobs. Pause an automatically enabled replacement if the lane is not ready yet. Keep the existing Frankfurt billing and email triggers active and account for their writes during trigger replacement.
4. Change all confirmed provider webhook registrations from London to Frankfurt using the provider table, then verify registration readback and owned-account deliveries. Leave old HTTP receivers available for the transition so new or delayed partner notifications can be durably acknowledged in either region. After partner switch, continue draining all London work. Catch up the maintenance-window interval through normal revision-aware recovery/history workflows; never blindly replay completed outbound operations.
5. Publish the Frankfurt-targeted production and beta Hosting builds from the approved revision. The normal merge/promotion to `develop` and `main` triggers their respective Hosting deployments; obtain approval for both and confirm the corresponding deployed revision. Coordinate Functions first: deploying Hosting before the destination callables exist would break the app. If a manual Hosting rollout is approved, use the existing production and beta build/deploy scripts with the corresponding target. Verify `/mcp`, OAuth metadata, Android handoff (beta), email unsubscribe and authenticated callable/upload routes; cached web or APK clients must update to a Frankfurt-targeting build. Keep maintenance enabled until verification is complete. There is no browser UI redesign or plugin contract publication in this migration.
6. Reapply the region-sensitive monitoring definitions (below) to the existing owned metrics, alert policies and dashboards. Verify alert routing before reopening. Resume the new producers that were enabled before migration. Keep the existing billing/mail configuration. Confirm the 13 new queues are processing and the old queues are draining without unexpected retries, dead letters or duplicates.
7. Complete the business-flow acceptance checks before taking the app out of maintenance. If an old provider keeps calling London, leave the same endpoint/worker available for a bounded, reviewed transition and continue observing it. Final London removal waits for that provider and queue rather than losing data.

### Monitoring activation

The read-only starting inventory contained 12 QS dashboards (including Stripe billing), 93 QS alert policies and 162 `qs_` logging metrics. The source definitions of 11 bundles have Frankfurt resource labels for native queue/Function/Cloud Run metrics and structured log filters; the billing bundle was already Frankfurt. Existing ownership, metric/alert/dashboard identities, thresholds, rate limits, privacy-preserving telemetry and notification channels stay the same. Reapply each affected bundle to the existing channel in the same project (do not create a replacement channel). A preview requires no network; for example:

```bash
node tools/cleanup-monitoring/cli.mjs --project=quantified-self-io
node tools/cleanup-monitoring/cli.mjs --project=quantified-self-io --notification-channel=projects/quantified-self-io/notificationChannels/EXISTING_CHANNEL_ID --apply --confirm-project=quantified-self-io
```

Use the existing independently reviewed channel for each bundle. The same command pattern applies to `activity-delivery-monitoring`, `cleanup-monitoring`, `connection-history-monitoring`, `derived-metrics-monitoring`, `email-monitoring`, `health-sleep-monitoring`, `import-monitoring`, `reparse-monitoring`, `route-monitoring`, `training-monitoring` and `web-push-monitoring`. Inspect existing policy/channel membership before applying. Test coverage checks exact resource labels, log filters, ownership and no duplicate reapplication. During the overlap, observe old-region native queue depth, attempts and errors separately; the new definitions intentionally select Frankfurt. After applying, verify the existing dashboards have Frankfurt time series at the expected naturally occurring traffic, the original channel and policies remain, and the old metrics need no purge. Do not force test emails or inject errors into production.

### Verification and retirement

- All reviewed Function targets are active in Frankfurt with the same generation, trigger type, options, access and secret bindings. All migrated queue names exist in Frankfurt with matching settings. Verify each scheduler's location, target, schedule, time zone and enabled/paused state, including the eleven old Gen 1 scheduled jobs whose scheduler itself was already in Frankfurt.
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
- Update the active-deployment evidence (Functions revision, Hosting revisions, provider readback, queue/scheduler state, monitoring and acceptance results). Reopen both app environments after successful smoke checks. Keep monitoring Frankfurt normally during the post-cutover observation period.

## Rollback

Leave maintenance enabled if verification fails. If the deployment has not yet retired London, route providers and Hosting to their captured original endpoints/releases and restore the old schedules only after pausing the corresponding Frankfurt schedules and quiescing or safely replacing event consumers. Keep both sets of worker queues until durable pending work is completed or reconciled. Use the captured previous approved Functions revision (with existing secret bindings) to recreate any London targets that were already deleted, then verify them before resuming traffic. Reapply the previous monitoring definitions for the restored region and check the queue state before reopening. Do not purge queues, roll back Firestore data, revoke existing provider grants or duplicate completed deliveries.

The completion condition is EU-region app-owned backend compute and EU primary stored user data. Statements about every managed service or external processor require separate data-residency verification.

References: [Firebase region migration and client routing](https://firebase.google.com/docs/functions/locations), [Functions deployment and event migration](https://firebase.google.com/docs/functions/manage-functions), [regional Cloud Tasks queues](https://cloud.google.com/tasks/docs/creating-queues).
