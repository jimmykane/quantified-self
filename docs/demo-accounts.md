# Demo accounts

## Provision a dedicated account

Use **Admin → Users** after the release gates below. Use a separate verified Starter identity for every tester.
The tester registers, verifies their email, chooses their own policies, leaves optional marketing off and completes
onboarding. Normal registration mail and any activity before marking remain subject to normal account policy.
Never accept agreements on someone else's behalf, share credentials or attach personal devices.

1. Confirm the dedicated identity with its owner. In **Users**, find the exact email and compare the UID.
   Click the science icon **Mark as demo**. **Demo accounts → Find a user** takes you back to the same table.
2. Choose Alex (multisport), Sam (runner) or Jamie (cyclist), 28, 56, 112 or 140 complete UTC days,
   and 7, 14 or 30 days of access. Activities, Sleep and Health, Training plan and Saved routes are selectable.
   For a rolling metrics and sleep integration, use the default 112-day Alex profile with all sources.
3. **Preview** reads account eligibility and calculates the dates, counts and expiry without writing.
   Recheck email, UID and choices. Acknowledge the dedicated account and confirm. If the account is occupied,
   choose another one. Do not clear an account to make it eligible.
4. **Demo accounts** follows the job through import, Training and verification. Closing the tab is safe.
   Return by email or UID. Wait for **Ready** before testing. If a browser request times out, check the tab
   for the committed operation before submitting again. For the next tester, repeat from step 1 with their UID.
   Each account gets its own recordings, journal and OAuth grants.
5. The tester signs in normally. A banner identifies synthetic data and access status. The app reads real
   activity, Health, sleep, route and Training models. A separate approval is needed before a live test.

### MCP permissions

Ready, unexpired demo accounts can approve any [MCP read permission](mcp-server.md#oauth-and-authorization).
Request only what the integration needs. For a weekly calendar, select **Training plan** during setup and
request only `training-plans:read`. The [SaveSlot rehearsal](#saveslot-integration-rehearsal) uses only
`metrics:read` and `sleep:read`. A permission does not generate sample records for an empty source.

If a client also requests write permissions, deselect them before approval. A selection containing any write
permission is rejected, including delivery to a device. Existing connections keep their approved permissions
until the tester authorizes a change.

### Lifecycle actions

| Action | Result |
| --- | --- |
| Refresh history | Append completed UTC days since the previous run. Existing file generations, days, saved routes, plan dates and expiry stay fixed. |
| Verify data | Rebuild Training from source when recordings exist. Check source ownership, file generations, bytes, reparse and snapshot readiness. |
| Extend access | Add the selected duration from the later of current expiry and preview time. A previously interrupted job still needs Retry. Revoked clients must authorize again. |
| Expire now | End data access and revoke MCP grants. Scheduled expiry enforces the deadline on reads even before recovery runs. |
| Retry | Resume the same operation and seed under a new lease. Check the failed phase first. If the failed operation changes while the dialog is open, reopen the account. Destructive retries require a fresh acknowledgement. |
| Reset and populate | Confirm removal of the prior verified season and MCP grants, then generate a fresh season with the reviewed choices. Access duration stays fixed. |
| Remove demo and synthetic data | Confirm revocation and cleanup. Restore an ordinary Starter account with its sign-in, settings, policies and private operator history intact. |

Each action requires a server preview and confirmation. During processing, failure or expiry, the account cannot
read demo sources through Rules, app callables or MCP. Already displayed, cached or externally imported copies cannot be recalled.
Agree on partner retention before sharing access. The operator owns removal after evaluation. Expiry preserves
the sources until confirmed removal or standard account deletion. Account deletion follows the existing tombstone,
recursive cleanup and authorization process. Do not disable Auth or edit billing records to manage demo access.

Starter limits remain 100 activities and ten routes. The longest starting history has 95 workouts.
Refresh stops before exceeding quota or 365 total days. Start a new season with reset when necessary.
There is no trial, paid entitlement or automatic provider connection. A hosted public sandbox is out of scope.
Beta uses the production Firebase backend and must be treated as live.

## Implementation and safeguards

- [Admin commands](../functions/src/demo/management.ts) use the admin callable, App Check, current claims and
  an exact Auth identity. Impersonation, self-targeting, disabled, elevated, subscribed, connected and populated
  accounts are rejected. The ten-minute preview binds operator, selection, identity, seed and current marker
  version. The confirmation transaction repeats eligibility checks and binds retries to the failed operation.
  The list uses a UID cursor so a changed status or a removed demo does not shift other accounts across pages.
  The browser has no privileged writer.
- The owner-visible `users/{uid}.demoAccount` shows the operation and progress. `demoWakeAt` is an indexed deadline.
  Both fields are server-owned. `demoProvisioning/current` beneath that user stores the private run, lease and seed.
  Its `history`, `originals` and `demoManifests` children hold the audit record, file checkpoints and version ledger.
  Keep the ledger exempt from indexing. Add version migration support before changing generator output.
- [The worker](../functions/src/demo/worker.ts) takes a 12-minute lease for a task with a ten-minute deadline.
  The account deletion fence, run identity and transaction preconditions protect delayed writes. Stale deliveries
  exit. A scheduled sweep checks up to 25 due accounts every five minutes and redrives abandoned work.
  Observations use the normal Sleep, Health, manual-measurement and schedule writers. The worker coalesces
  Training calculation after ingestion. The authoritative schedule suppresses delivery for demo users.
- [Cleanup](../functions/src/demo/ownership.ts) checks sealed document versions, paths and Storage generations.
  Recursive deletion uses a version-constrained writer. Protected synthetic event and route flags keep delayed
  normal delete triggers from starting a second cleanup. Never edit the ledger to bypass a conflict. For a changed
  or missing source, keep access locked and review the current and previous run before any separately approved repair.
  Automatic activity and route reparses skip sealed demo sources. To exercise a newer parser, provision a new
  season after confirming the reset and its effect on existing grants.
- The MCP connection limit is 400 stored client identities per demo, including pending and revoked records.
  This keeps grant revocation and disabling access in one transaction. Reauthorizing an existing client reuses
  its identity. The limit does not apply to ordinary accounts. After removal, an otherwise eligible account
  can be marked again for the same tester. Admin verifies the removal record against the original identity
  and checks that every retained connection is fully revoked with no pending authorization. The tester must
  authorize the client again. An account without a verified removal record must have no MCP connections.
- Source edits, uploads, provider authorization, checkout, gifts, Assistant spending, marketing and app analytics
  are restricted for marked users. The banner explains provider-format data. Required registration, security
  and account-deletion communications are separate from synthetic provisioning. Use no real provider credentials.

## Monitoring

[Monitoring definitions](../tools/demo-account-monitoring/definitions.mjs) cover the three europe-west3 services.
Use `node tools/demo-account-monitoring/cli.mjs --project=demo-account-monitoring` for a credential-free preview.
Run `node --test tools/demo-account-monitoring/monitoring.test.mjs` to check ownership, reapplication and filters.

The operator reviews committed failures and enqueue errors immediately. An actionable job idle for 15 minutes,
repeated capped samples, three HTTP 5xx responses in 15 minutes or a missing 30-minute heartbeat warrants checking
queue depth, dispatch attempts, scheduler health and the last committed Admin phase. A task acknowledgement alone
does not prove readiness. Expected stale leases, deletion skips and future expiry dates do not count as failures.
Only fixed outcome labels belong in alerts. A capped sample gives incomplete coverage. Inspect the next recovery
cycle before intervening. Avoid automatic purge, blind replay or logging payloads.

### Release gates

Obtain explicit approval for each target. Run the existing [Functions release checks](function-secret-management.md#complete-production-deployment)
and review index changes, retained data and the demo queue's invocation permissions. Apply Rules and indexes before
backend writers, verify all affected backend guards together, then enable the Admin UI through the separately
approved Hosting release. The following commands show the release targets for a reviewed full backend rollout.
Do not approve or perform unrelated index or function deletions.

```bash
npm run firebase -- deploy --only firestore:rules,firestore:indexes,storage:production --project quantified-self-io
npm run firebase -- deploy --only functions --project quantified-self-io
node tools/demo-account-monitoring/cli.mjs --project=quantified-self-io --notification-channel="$VERIFIED_CHANNEL" --apply --confirm-project=quantified-self-io
```

Before exposing the Admin UI on its first rollout, verify `manageDemoAccounts` and the `processDemoAccount`
worker and queue are ready, and the `recoverDemoAccounts` schedule is enabled in Frankfurt (every five minutes UTC).
Apply the monitoring bundle before Hosting publication. Verify a normal recovery heartbeat from Frankfurt,
including the corresponding log metric, and read back the enabled heartbeat, dispatch-failure and other demo policies
with the reviewed verified notification channel. The core isolated Admin rehearsal must pass an initial failed enqueue
followed by scheduled recovery to a committed ready state without another operator confirmation. Hold the Hosting
release if any of these checks are incomplete. Rehearse hosted operation only on an explicitly approved empty UID.
Verify hosted OAuth discovery, consent, daily reads and revocation separately.
If rollout fails, stop new provisioning, keep the access fences and expiry worker in place, and investigate
before reverting writers. Never roll back the rules protecting active accounts.

## Isolated Admin rehearsal

```bash
npm run test:demo-account -- --admin --core
npm run test:demo-account -- --admin
```

The first command exercises lifecycle, conflicting data, failed enqueue and scheduled recovery through the real
regional loopback task handler, retry, authorization and expiry. Both commands check a limited grant, rejection of
a delivery request, reauthorization with all read permissions, token rotation and a week of planned workouts.
The second uses Chrome, the real Admin callable and the loopback task handler before signing in as the tester.
Both use the isolated
`demo-qs-mobile` services and synthetic identities. They do not invoke hosted Cloud Tasks, public OAuth,
scheduled production triggers or real client metadata URLs.

## Local CLI

The separate operator CLI below accepts only disposable emulators. Never point it at real Auth, Firestore,
Storage, provider accounts or billing. Its local Alex profile uses the same generator and writers.

## Run the complete rehearsal

Use the repository Node version, both dependency installs, the [pinned Firebase CLI](firebase-tooling.md), Java and
Chrome as for [browser checks](ci-testing.md). From the root run one of these commands.

```bash
npm run test:demo-account
npm run test:demo-account -- --core
```

The first command also builds Angular and opens a disposable browser profile. Set
`QS_WEB_E2E_EVIDENCE_DIRECTORY` to an absolute directory outside the checkout for screenshots.
The second command skips Angular and Chrome. Both compile Functions, start isolated Auth, Firestore, Storage and
Functions, and verify two owners, interruption recovery, repeated reads, a real upload request and local MCP.
The runner also checks rejection of an occupied owner. It discards the emulators on exit. The web build has no Mapbox
token, so the Routes check covers the saved routes and the offline state. It cannot verify external tiles.

## Provision another tester locally

1. Keep `npm run demo:session` running in one terminal. Wait for the emulator ready message. This builds the
   local CLI and stages only the demo Functions. It refuses to attach to occupied ports.
2. In another terminal at the root, run `npm run --silent demo:account -- enroll`. Copy the printed
   `DEMO_UID=...` assignment into the shell. Enrollment always creates a fresh throwaway identity. It takes no UID.
3. Preview the account. The default action is `plan`. Read the counts, UTC dates, limits, original bytes and
   expected daily coverage. Copy the full `run` digest. The preview makes no writes.
4. Only after checking that exact UID and preview, supply the matching confirmation and digest.
   Use the same optional profile, seed, anchor and expiry on both calls. Pin dates if working across midnight.

```bash
demo_account() {
  npm run --silent demo:account -- "$@" --project demo-qs-mobile --uid "$DEMO_UID"
}

demo_account plan
DEMO_RUN='<run from the preview>'
demo_account apply --confirm-uid "$DEMO_UID" --plan-digest "$DEMO_RUN"
demo_account status
demo_account verify
```

Use `--profile partner-112 --seed alex-v1 --timezone UTC` for the defaults. The anchor defaults to today at
00:00 UTC and marks the first day without recordings. The expiry defaults to 30 days after the anchor.
`--anchor YYYY-MM-DD` and `--expires YYYY-MM-DD` accept explicit UTC dates. A future anchor, an expired window,
or more than 30 days of evaluation is rejected. Each account owns a separate approval, digest, files and grants.

For an interrupted run, read `status` and use the original run ID. A caught failure releases the lease. A process
that disappeared without releasing it can be resumed after its last 12-minute lease expires.

```bash
demo_account resume --confirm-uid "$DEMO_UID" --run "$DEMO_RUN"
demo_account verify
```

A successful repeat of the same apply verifies the existing sources. A changed or missing verified source,
a different seed, or an incompatible generator version stops the run. Use a fresh enrollment for a clean reset.
For the next tester repeat steps 2–4 with their new UID and digest. Stop the session with Ctrl+C to discard the
local project. There is no hosted reset or delete command.

## What to expect

| Source | Version 1 |
| --- | --- |
| 112 complete UTC days | 76 private workouts, including indoor rides, intervals and recovery weeks |
| Retained originals | 68 FIT, eight TCX and four saved GPX routes in a public park |
| Sleep | 106 primary nights, six naps, stage sequences, gaps and recovery signals |
| Health | 112 daily summaries, 48 heart-rate samples per day, 24 manual measurements |
| Training | One active plan with seven upcoming workouts, spanning 14 days |
| Last 14 complete UTC days | Nine daily distance totals, 13 primary sleep summaries, 22 combined keys |

The generated FIT profiles carry independent heart-rate calibration. The normal Training pipeline calculates
load from streams. TCX files intentionally omit calibration and may contribute distance without contributing
Form. Expect 68 positive Form days for this version. The dashboard can show that today's sleep is pending.
The `expected` section in each preview gives the exact reconciliation dates and counts for that run.

The sleep and daily Health records use a simulated Garmin format with fictional source identities because the
normalized models require a provider. The app can show a provider label. No device is connected. Activity
originals use manual import. No real provider tokens, bindings, sync state, callbacks, deliveries or receipts
are created. The schedule writer requests one internal training delivery reconciliation per account. The rehearsal
checks its kind and generation, and starts no provider worker. Only the local disposable identity helper simulates completed onboarding and policy acceptance.

## Local baseline

In a two-owner run with the default seed and a 2026-12-27 UTC anchor, each profile retained 2,233,594 original
bytes. One ready user subtree contained 904 documents, including checkpoints and metadata, plus a separate
reconciliation job. Repeated writes and retries require separate accounting. The following wall times include
starting the CLI for each command. They exclude the initial build and emulator startup. Other tests ran concurrently.

| Operator command | First owner | Second owner |
| --- | ---: | ---: |
| Enroll | 2.4 s | 1.3 s |
| Plan | 1.5 s | 1.8 s |
| Apply | 27.9 s | 38.7 s |
| Verify | 5.4 s | 3.8 s |
| Repeat apply | 7.4 s | 3.3 s |

Measure real queue delay, database operations, indexes, egress and compute separately before quoting hosted costs or times.

## SaveSlot integration rehearsal

Use [the MCP guide](mcp-server.md) and [the executable example](../tools/test-demo-mcp.mjs).
The example exercises the OAuth service with Firestore, a synthetic HTTPS client metadata response,
PKCE S256 and a public client. It connects a real MCP client and server through paired in-memory transports.
It does not exercise hosted discovery, the browser consent redirect, external client metadata retrieval or a deployed build.

For a separately authorized pilot, the tester registers their own dedicated Starter identity, chooses their own
policies and completes onboarding. The operator verifies the exact UID and confirms the synthetic profile.
The tester connects SaveSlot through [QS MCP](https://quantified-self.io/mcp) with `metrics:read` and
`sleep:read`. Use the exact registered redirect, advertised resource and supported OAuth metadata. Confirm
the deployed inventory with `tools/list` and `list_metrics` before relying on any metric. No write permission,
Health permission, permanent activity ID, delta API or pending catalog addition is needed for daily totals.

1. Freeze both endpoints for the last 7–14 completed UTC dates. Use ISO timestamps through the final
   millisecond of the last day. Request `query_metric` with `Distance`, `total`, `date`, `daily` and `UTC`.
   Use the metric's returned units. Read each `aggregation.buckets[].bucketKey` and `aggregateValue`.
2. Call `get_sleep_trend` with the same range, `groupBy=day`, `includeNaps=false` and `timeZone=UTC`.
   Use `bucketStartMs`, duration in seconds, available score and vitals. A missing vital stays missing.
   Optional Form uses `get_training_metric` with `metricKind=form` and `payload.dailyLoads[].dayMs` in UTC.
   Filter those loads to the requested dates and retain their distinct modeled meaning.
3. Upsert by the partner's persistent linked account, reporting zone, local calendar date and complete series
   selection including aggregation, filters and nap policy. Keep secrets, grant IDs and encrypted activity
   references out of persistent entity keys. Use calendar boundaries for local time, including 23- and 25-hour days.
4. Stage all pages and validate the complete response before reconciling just that successful series and window.
   Preserve explicit zeros. Remove a previously imported value only when a complete successful reread shows it
   absent. Retain the prior data on errors, partial pages, unavailable snapshots or expired access.
5. Repeat unchanged, then correct a night, upload a recording on a rest day and remove it. Only the relevant
   keys change. Check the other owner stays independent. Serialize refresh and atomically replace rotated tokens.
   Replay invalidates the grant. After revocation in Connections → MCP, stop syncing and require consent again.
   Revocation cannot erase partner-held copies. Agree retention and deletion separately before a live test.

## Operator and maintenance boundaries

- [Target and manifest](../functions/src/demo/target.ts) bind a verified synthetic UID, Auth creation time,
  dataset version, seed, dates, source payloads and original hashes. The local project uses Auth 19099,
  Firestore 28081, Storage 19199, Functions 15001 and hub 14400 on loopback. Personal profiles are excluded.
- [Provisioning](../functions/src/demo/provisioning.ts) stores its private journal under
  `users/{uid}/demoProvisioning/current` with per-original checkpoints beneath it. Ordinary clients cannot
  approve or edit this state. Import transactions check the lease and account deletion fence. Uploads use
  create-only Storage writes and verify existing bytes on retry. The source writers retain their quota,
  validation, stable identity, idempotency, metadata and sanitization rules.
- The isolated Functions set omits automatic source triggers. The CLI coalesces one generation and runs the
  actual derived worker locally. [Verification](../functions/src/demo/verification.ts) compares source update
  times, child ownership, file generations and bytes, reparses originals, checks snapshot freshness and rejects
  an empty Form series. Measure elapsed time and bytes per run. Emulator timings exclude production trigger,
  queue, network, index, billing and external service costs.
- The pilot uses existing Training planning operations and read projections. It adds no MCP tools, schemas,
  scope changes, Assistant behavior, delivery actions or public settings. Keep production HTTP authentication
  and App Check in the existing endpoints. Never expose the local operator helper as a callable.
- Local CLI expiry protects local runs. Hosted access and cleanup use the Admin lifecycle above.
