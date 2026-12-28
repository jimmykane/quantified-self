# Permanent provider webhook Hosting

`webhooks.quantified-self.io` is the permanent partner-facing hostname. The dedicated Firebase Hosting target `webhooks` is configured in `firebase.webhooks.json` and uses the existing HTTP Functions in the `quantified-self-io` project. The initial London (`europe-west2`) configuration establishes the permanent paths for existing providers. This [Frankfurt backend migration](backend-region-migration.md) targets Frankfurt (`europe-west3`) for all ten rewrites. Deploy this configuration only after the destination receivers and workers are ready. The normal production, beta and developer-site builds publish their own targets independently.

## Routes

| Provider | Notification registration | Permanent URL | Existing Function |
| --- | --- | --- | --- |
| Garmin Activity API | All configured activity file/Ping types | `https://webhooks.quantified-self.io/insertGarminAPIActivityFileToQueue/<GARMIN_CALLBACK_CREDENTIAL>/API` | `insertGarminAPIActivityFileToQueue` |
| Garmin Health API | All configured Health and Sleep summary Ping/Pull types | `https://webhooks.quantified-self.io/receiveGarminAPIHealthData/<GARMIN_CALLBACK_CREDENTIAL>/API` | `receiveGarminAPIHealthData` |
| Garmin | Deregistration (including the legacy alias, if registered) | `https://webhooks.quantified-self.io/deauthorizeGarminAPIUsers/<GARMIN_CALLBACK_CREDENTIAL>/API` | `deauthorizeGarminAPIUsers` |
| Garmin | User permission changes | `https://webhooks.quantified-self.io/receiveGarminAPIUserPermissions/<GARMIN_CALLBACK_CREDENTIAL>/API` | `receiveGarminAPIUserPermissions` |
| Suunto | Workout | `https://webhooks.quantified-self.io/suunto/workouts` | `insertSuuntoAppActivityToQueue` |
| Suunto | Saved-route | `https://webhooks.quantified-self.io/suunto/routes` | `insertSuuntoAppRouteToQueue` |
| Suunto | 24/7 Activity, daily statistics and Recovery | `https://webhooks.quantified-self.io/suunto/health` | `receiveSuunto247Data` |
| COROS | Workout/file | `https://webhooks.quantified-self.io/coros/workouts` | `insertCOROSAPIWorkoutDataToQueue` |
| Wahoo | Existing registered activity notifications | `https://webhooks.quantified-self.io/wahoo/activities` | `wahooAPIWebhook` |
| Google Health | Automatic exercise notifications | `https://webhooks.quantified-self.io/google-health/exercise` | `googleHealthAPIWebhook` |

For the Google Health production pilot, keep the configured credentials and exact runtime subscription name on the receiver when it moves to Frankfurt. Preserve the permanent exercise subscriber URL if it is registered. Any pending subscriber registration requires separate approval after the receiver and route are verified. The receiver accepts an authenticated verification POST with HTTP 200 and returns HTTP 401 without valid authorization. The existing Frankfurt Stripe billing webhook stays at its current endpoint. Provider OAuth redirects under `/services?serviceName=…&connect=1` retain their existing app origins. Confirm every registered callback in the provider portal or with its support contact.

For Garmin, preserve the existing protected callback path, including the credential suffix and case. `<GARMIN_CALLBACK_CREDENTIAL>` is a placeholder for the existing private value. The deployed deregistration export is `deauthorizeGarminAPIUsers`. The four anchored Hosting patterns accept only the existing callback path shape and forward the full path to the same receiver, which performs the existing credential validation. For the current exported Garmin callbacks, only the hostname changes. If a historical deregistration alias is registered, use the deployed export listed in the table. Construct and share the complete credential-bearing URLs only through the private Garmin registration workflow. Keep them out of source, tickets, shared transcripts, screenshots and rollout evidence.

The site has explicit function rewrites for these ten paths and a static 404 for other requests. Rewrites forward the request to the existing receiver and preserve its authentication, admission and response behavior. Provider credentials and signing secrets are still checked by the existing Functions. The Hosting rewrites preserve the handler, queue, OAuth scope, user-data path, retry policy and entitlement contracts. Keep webhook responses uncached and avoid recording request bodies, authorization values or provider identifiers in new telemetry or rollout notes.

## Verification

Use Node 22 and [the pinned Firebase CLI](firebase-tooling.md). The workflow-test suite checks the exact route map, dedicated target mapping, absence of catch-all routing and redirects, and removal from the automatic app Hosting deployment path. Run:

```bash
node --test --test-name-pattern='provider webhooks have a dedicated manual Hosting target' tools/testing-workflow.test.mjs
node tools/test-webhook-hosting.mjs
npm --prefix functions test -- src/coros/queue.spec.ts src/garmin/queue.spec.ts src/garmin/webhook-auth.spec.ts src/garmin/auth/wrapper.spec.ts src/suunto/queue.spec.ts src/suunto/route-sync.spec.ts src/sleep/webhooks.spec.ts src/wahoo/webhook.spec.ts src/google-health/webhook.spec.ts
```

The local forwarding smoke starts Hosting and synthetic Functions in an isolated `demo-webhook-hosting` project on loopback. It verifies all ten routes, original request body bytes, query parameters, authorization and signature headers (including `GOOGLE-HEALTH-API-SIGNATURE`), no-store responses, GET/POST responses, error status forwarding and unknown-path 404s. The smoke builds the actual Functions code and uses the real Garmin authorization guard in all four synthetic Garmin receivers. It verifies successful authenticated routes and rejects incorrect synthetic credentials and bare paths. The fixtures have no provider or data access. Provider unit specs separately exercise real receiver authentication, accepted and rejected requests, error/retry semantics and COROS maximum-batch admission.

[Firebase Hosting](https://firebase.google.com/docs/hosting/functions) limits requests to 60 seconds. The 30-day production COROS observation from November 23 to December 23, 2026 showed 4,872 logged executions with HTTP 200, p99 3.9 seconds, maximum 6.1 seconds and zero at or above 60 seconds. The native Function has a 300-second timeout for large batches. On December 24, a synthetic maximum-size batch of 1,000 workouts through local Hosting, Functions, Firestore and Tasks emulators returned HTTP 200 in 5.87 seconds, persisting 1,000 unique queue entries and enqueuing 1,000 tasks. The maintainer accepted local-only verification before confirming the provider cutover, which COROS completed on December 28. Managed Hosting maximum-batch timing remains unverified. Observe production batch latency, admission and retries during future regional changes. If admission exceeds the Hosting limit, implement bounded durable ingestion and background fan-out while preserving supported batch size and durable acknowledgement semantics.

## Provision and deploy

The site ID `quantified-self-io-webhooks` is declared in `.firebaserc` as the intended target. Confirm the ID is available before creating the site. Production site creation, DNS updates, deployment and provider-side changes require separate approval. With that approval, use the pinned CLI from the repository root:

```bash
npm run firebase -- hosting:sites:create quantified-self-io-webhooks --project quantified-self-io
npm run firebase -- deploy --only hosting:webhooks --config firebase.webhooks.json --project quantified-self-io
```

If the site ID is unavailable, choose an available ID and update the reviewed `webhooks` target mapping before deploying. In the Firebase Hosting console, connect the custom domain `webhooks.quantified-self.io` to this site, apply only the DNS records Firebase supplies, and wait for domain verification and the managed TLS certificate. Check the hostname, HTTPS and the actual rewrite release before partner updates. This manual deployment targets the webhook site only. Firebase provides custom-domain TLS and project-level [Hosting pricing](https://firebase.google.com/docs/hosting/usage-quotas-pricing) with a global CDN. The region of the receiving Function is independently configured.

## Partner registration and rollback

Arrange the one-time registration change independently for each partner. If partner approval is required, provide the exact new URL(s), the notification types and the fact that the OAuth application, credentials, signing and response contracts remain the same. A suggested partner message is:

> We are moving our notification endpoints to a permanent Quantified Self domain. Please update the specified webhook URL(s) to the enclosed addresses. Our application credentials, webhook authentication, subscribed event types and response contract remain the same. This change lets us maintain the underlying infrastructure without changing your registered URLs again. Please confirm when the new endpoint is registered so we can verify delivery.

Capture the old address, new address, registration state and verified delivery timestamp privately for each configured event subscription. For Garmin, redact the credential-bearing path in any shared status or log evidence and verify protected POST delivery succeeds. Keep the existing direct London endpoints active throughout the staggered transition. For each provider, validate an approved owned-account delivery and confirm that the receiver durably queues it and the resulting activity, Health/Sleep or route import commits. Provider receipt and retry status help identify any forwarding failure before it reaches Functions. Confirm every existing live callback uses the permanent hostname before the Frankfurt maintenance window. Preserve any registered Google Health subscriber through the regional move. Any pending registration follows its separately approved activation once the receiver and route are verified.

Existing queue and import monitoring is unchanged because requests use the same receivers, queue identities and workers. Reuse the provider dashboards and [activity import monitoring](activity-import-monitoring.md), including background retries, failures and committed outcomes. Check portal delivery status and HTTPS behavior during the site rollout because a Hosting error can occur before a Function is invoked. The staging tests and actual registration and delivery verification are required before closing the transition.

During the Frankfurt migration, keep the same ten URLs, deploy the Frankfurt receivers and workers, and change only these rewrite regions. Deploy the `webhooks` Hosting target separately. To roll back, first recreate any retired London receivers and their queue/worker dependencies from the captured compatible revision, and verify readiness and durable admission while the permanent site continues serving Frankfurt. Restore the previous London-backed webhook Hosting release only after all referenced targets are ready, then confirm durable delivery through the permanent URL. Follow the [migration rollback sequence](backend-region-migration.md#rollback). Providers retain their permanent URLs. Retire direct legacy endpoints only after confirmed partner readback, observed delivery through the permanent domain and accounting for old-region pending work, with separate approval for the specific resource cleanup.
