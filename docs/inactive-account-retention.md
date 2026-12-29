# Inactive Free account retention

Implementation status: prepared in source, **off by default**. This document is not evidence of production deployment,
email delivery, TTL activation, monitoring activation or account deletion. Each live rollout action requires separate
explicit approval. No backfill or immediate deletion accompanies deployment.

## Product rule

The independent `processInactiveAccounts` schedule runs every 24 hours, matching subscription enforcement's cadence
without coupling either job's availability or execution order. In all three active modes, a batch that uses its time
allowance hands unfinished work to `continueInactiveAccounts`. The next batch can start as soon as Firestore delivers
the event. Eligibility uses the latest Firebase Auth `lastSignInTime` or
`lastRefreshTime`. A remembered app session refreshing protects the account. Provider sync and MCP activity do not
update this clock. No frontend heartbeat or activity collection is added.

Eligibility for a new warning requires strictly more than 12 calendar months in UTC, clamping month-end dates. Existing
queued and warned notices issued under the earlier six-month policy keep that cutoff and their original 30-day return
period. Each new episode stores its own `inactivityMonths`. Missing values on legacy episodes imply six months and
explicit invalid values require a fresh warning before deletion. Once a warning is cancelled, any future warning
requires the 12-month cutoff. Creation time validates
the identity but never substitutes for missing activity. Missing, malformed, future or inconsistent dates, disabled or
tenant users, admins, missing email, unknown roles and any Basic/Pro claim are protected.

Currently Free accounts include former subscribers only after every access/grace period has ended. Both Auth claims
and canonical grace fields, subscription records, gift operations, checkout history and pending billing work are checked.
Every nonterminal subscription is protected, including trialing, past_due, unpaid, paused and incomplete. A canceled
subscription is terminal; a cancellation scheduled for the end of an active term is protected.

The warning goes to the current Auth email and is transactional, independent of marketing consent. A `mail` record
alone does not start the countdown. Matching UID, generation, template and recipient, `delivery.state=SUCCESS`, a single
accepted address, empty rejected/pending recipients and a valid extension `endTime` are required. That time starts a
full 30 days. SMTP acceptance does not establish inbox placement or opens. Missing/error/ambiguous mail prevents deletion.
After acceptance, the worker checks that the original queue time precedes or equals acceptance and that the stored
deadline allows at least 30 days. A missing or inconsistent timestamp invalidates that notice and requires a fresh warning.

Returning, an email change or restored entitlement invalidates the notice. Subscription events invalidate active
notices even if a short membership ends between daily scans. Old redeliveries cannot invalidate a newer notice.
Unchanged daily claims signals do not reset warnings. A later eligible episode receives a new warning and full 30 days.
There is no hourly requirement or exact deletion-time promise: caps, outages and daily scheduling can delay processing.

The daily due lane also attempts **one final reminder during the last seven days before the original deadline**.
The worker schedules the next check by the opening of that window. If a sweep first observes SMTP acceptance during
the final week, it can recheck the account and queue the reminder in the same sweep.
It requires a still-valid accepted notice and repeats the Auth, billing, deletion-guard and lease checks used for
initial warnings. A delayed scan sends the exact existing deadline, including UTC time, rather than promising
another seven days. No reminder is queued at or after that deadline. The reminder is supplemental: its delivery failure,
absence or delay neither extends the original 30-day period nor replaces the initial SMTP-acceptance evidence.
Returning or losing eligibility cancels a reminder that has not yet been queued. Already queued mail cannot be recalled.

## State and safety boundary

- `configuration/inactiveAccounts`: private runtime state, global expiring lease, UTC counters and resumable Auth cursor.
  Missing/unknown mode is `off`; other modes are `dry-run`, `warnings-only` and `enforce`.
  Admin settings writes can change only the mode, bounded daily limits and revision/attribution fields; raw reads,
  counter/cursor/lease edits and deletion remain denied to every browser client.
- `configuration/inactiveAccounts/work/continuation` holds one private, single-use request. The batch creates it in
  the same transaction that releases the lease. The Firestore creation handler matches its ID, mode and settings
  revision before consuming it and acquiring the next lease. Duplicate or superseded events cannot start a fresh
  inventory. A daily run can take over pending work from the saved Auth position and check all notices due that day.
- `users/{uid}/inactivityRetention/state`: one UID-owned episode with generation, activity/creation snapshots, email
  fingerprint of the exact Auth address, billing revision, inactivity period for the notice, mail ID,
  queue/acceptance/deadline timestamps and state.
  Even case-only Auth address edits require a fresh warning. No plaintext email is stored here.
  The `expireAt` TTL is 90 days; recursive account cleanup also erases it. Expired or missing expiry evidence requires
  a fresh notice even if asynchronous TTL cleanup has not removed the record yet.
- `mail/inactivity_{generation}`: existing mail lifecycle with UID, current recipient and 90-day TTL.
- `mail/inactivity_reminder_{generation}`: one supplemental mail per episode, also UID-owned with 90-day TTL.
  The episode's `reminderMailId` and `reminderQueuedAt` are committed atomically with this mail. They remain as
  deduplication evidence even if the mail fails or expires; scheduled processing never resends that reminder.
  A new episode replaces these markers and must earn its own initial accepted notice and 30-day deadline.
- `userDeletionTombstones/{uid}`: existing durable writer fence, created only when deletion is due. Pending fences
  have no TTL. The existing cleanup owner creates its expiring completed receipt only after verified cleanup.

State proceeds queued → warned → deletion_requested; cancellation permits a later new episode. Auth scanning uses
pages of up to 100 and a durable cursor. Within each four-minute batch, the first two minutes are available for due
notices. A continuation resumes after the last notice's time and document path. It keeps the original due-time cutoff.
If recording a delivery receipt uses the remaining time, the continuation retries the final reminder only for that
notice generation and only while its reminder window is open.
It can finish checking notices after Auth discovery is complete. Discovery resumes at the last fully committed page.
If no page fit before timeout, the next batch tries a smaller page down to one account. When a batch makes no progress and has identical work left,
it schedules one retry at that position. If that retry also makes no progress, the worker records a failed run with
`continuationStalled` and leaves recovery to the daily job. Discovery skips existing active notices, so an exhausted deletion budget cannot block new warnings. Capped deletions yield their due-queue position until the next daily check so an older backlog
cannot repeatedly starve newer warning receipts. A global lease prevents overlap. The UTC-day warning limit covers
initial warnings and final reminders combined. It defaults to 100 and can be set from 0 to 300. The deletion initiation
limit defaults to 25 and can be set from 0 to 25. A timeout can start another batch during the same UTC day. Every batch
draws on the same counters. A quota stop alone creates no continuation. A warning-capped discovery page waits for the
next daily run, while unfinished due-notice work can continue independently. Missing limits use the defaults. Invalid limits fail closed.
A cap reservation is not refunded after failure.
The budget day and queue timestamps use the current transaction attempt's time after eligibility reads, including
when those reads or a retry cross UTC midnight.

`dry-run` checks eligibility using a transient native billing lease, saves scan progress, and records first-warning
candidates in a private admin report. It creates no warning, episode or deletion fence.
`warnings-only` queues/observes warnings but cannot initiate
deletion. Switching to `enforce` can act on already elapsed warnings, so inspect their ages before changing mode.
`off` stops new scans and is rechecked inside mutation transactions. It does not recall queued mail or undo an Auth
deletion already attempted; existing cleanup must continue.
Final reminders run in both `warnings-only` and `enforce`, subject to the shared warning cap. After the cap is reached,
the reminder becomes due for another check at the next UTC midnight or the original deadline, whichever comes first.
`dry-run` checks eligibility without queuing a reminder or changing its episode.

Native billing ownership and a valid handover timestamp are required. The scanner holds the same customer lease as
native billing, rechecks guarded Firestore state transactionally and reads Stripe without mutating or linking customers.
An email matched to a different customer, conflicting bindings, missing former-paid bindings, unknown billing data,
open/ambiguous checkout, nonterminal schedule, provider error or truncated history is a hold. Histories over 100
subscriptions, schedules or sessions require review instead of assuming that an incomplete page proves Free.
Live Stripe history also rejects subscriptions/checkouts begun or ended since the warning.

After the final checks, the scanner uses the shared initiation helper extracted from `deleteSelf`: an individual
`auth.deleteUser(uid)` triggers the existing `cleanupUserAccounts` flow. Never replace it with bulk `deleteUsers`,
which does not deliver the required per-user Auth deletion events. Confirmation mail means Auth access was removed,
not that background cleanup finished. Provider disconnects, recursive account/customer/MCP/mail cleanup, Storage
cleanup and completed receipt verification retain their existing owner and scope.

The scanner checks Auth again after preparing the fence. A detected return/change before the RPC removes only its
own untouched prepared fence. A competing cleanup attempt or another initiator's marker always wins. Once the Auth
RPC may have started, failures keep the fence and require review; scheduled scans never blindly repeat that RPC.
Firestore, Firebase Auth and Stripe do not support one distributed transaction. The final Auth observation and
customer lease narrow races but cannot eliminate a sign-in or externally initiated payment in the final RPC window.
This residual boundary must be understood before enabling enforcement.

## Admin route

**Admin → Inactive accounts** opens `/admin/inactive-accounts`, independently of Maintenance. It is admin-guarded,
client-rendered and noindexed, and links directly from the Admin dashboard. The page provides:

- **Change mode** opens the mode and daily-limit editor at the top. Confirmation shows the saved mode, proposed mode
  and limits. Enforcement confirmation explains when elapsed notices can become actionable. Saving takes effect on
  subsequent work. Loading, paging or retrying the account list leaves the editor available.
- Scan status uses a single consistent read of the control document and the private continuation. An active lease
  identifies a running batch. A continuation matching the current mode and settings revision is pending. Full scan
  completion requires a finished Auth inventory. Failures and unfinished scans without a handoff have distinct labels.
  A denied warning or deletion reservation records its UTC day, mode and settings revision on the control document
  once per day and configuration. This keeps a confirmed cap visible across batches until midnight or a settings
  change. A completed inventory can still have deferred warnings or deletions. The page shows both outcomes.
  Earlier workers supply cap evidence through the last batch's denied reservation count.
- **Processing details** holds the latest batch outcome and counters, scan timestamps and current UTC-day reservations. Cloud
  Monitoring remains authoritative for missed invocations and timeouts.
- Every account view shows email, UID, last login and event count in pages of 25. The default order is oldest login first.
  Select **Last login** to reverse the order. Missing login dates stay last in both directions, with UID breaking ties.
  Warning, deadline, cancellation and deletion follow-up views also show the notice or cleanup details. Pending tombstones
  remain visible after user-root cleanup. Firebase Auth supplies the current email. A failed Auth lookup fails the read.
  Hold counts are observations from the
  last run, not a complete per-account billing investigation or a global candidate inventory.

**Last completed dry run.** Dry-run mode opens the eligible view by default, with the published total and completion
time above the table. Other modes default to warning delivery. An explicitly selected view survives refresh.
**Review eligible accounts** opens the same report from other views. The total counts distinct accounts at scan time. Account cleanup removes
that account's row, and Firebase Auth supplies the current sign-in email when the page is viewed. Warning and deletion
decisions always run their own eligibility checks.

Opening or refreshing a view reads its membership in groups of up to 100. Each batch returns only the UID and
Firebase Auth last sign-in time for ordering. The browser sorts the complete list once per sort direction and
keeps it in memory for that view. Session refreshes can protect an account even when its last login is old.
Each page read verifies that the selected accounts still belong to the view and uses the same Firestore event-count
aggregation as Admin Users. A failed count appears as unavailable. This works with existing published memberships.

During a dry run, each complete Auth page commits its cursor and eligible memberships in the same lease-checked
transaction. A partial page is retried. A failed or contended discovery check also leaves that page for a later
invocation. Only the final page publishes the new report and total. Until then the previous completed report remains
available. Page requests carry its report ID so a newer published report starts the viewer on page one.

The worker alternates two private leaves under `users/{uid}/inactivityDryRunMatches`. Each stores only a scan ID.
Overlapping pages count a UID once per report. The account deletion guard protects these writes and recursive user
cleanup removes both leaves. The control document holds the draft and the last published report. Changing settings
during a scan discards the partial draft on the next dry run. Legacy cursors start a fresh report from the beginning.

Completed dry-run reports retain their original inactivity cutoff for the admin display. Drafts created under the
six-month policy restart their Auth inventory when the new worker first resumes them.

For rollout, deploy the collection-group ascending index on `inactivityDryRunMatches.scanId` and verify it is ready.
Deploy the private `continueInactiveAccounts` trigger before updating `processInactiveAccounts`, so the first
handoff has a listener. Release the scheduler and `getInactivityAdmin` before the admin frontend. Complete a fresh
dry run to populate the first report. Earlier scans retained batch counts only and cannot supply a list of accounts.

The read-only `getInactivityAdmin` callable applies existing admin authentication/App Check and rejects impersonation.
It returns an explicit bounded projection combining private retention/mail/cleanup records with current Auth identities;
direct client reads cannot supply that cross-system projection without exposing the private source records. It never
returns lease tokens, generation/hash evidence, mail bodies or billing identifiers, and performs no Stripe calls or writes.
Settings use the existing Firestore SDK directly. Rules enforce their exact field set, integer caps and monotonically
incremented `settingsRevision`, preserving runtime state and rejecting concurrent/stale edits. Only genuine administrator
sessions may write; impersonated sessions are denied. The page discards pending responses and confirmations after an
account change or destruction. Returning to the same UID cannot revive an old confirmation or let an old save result
clear a newer dialog or its pending state. There are no manual-delete, retry, reset-counter or send-email buttons.

The Help page explains the supplemental reminder and unchanged original deadline. Admin account details distinguish a
queued final reminder from the initial accepted warning. Daily warning reservations and queued counts include both
email types; accepted counts still describe initial notices that establish the deadline.

## Monitoring and recovery

The existing cleanup monitoring owner gains nine metrics, five policies and dashboard panels via
`tools/cleanup-monitoring/inactivity.mjs`; the full source bundle is 18 metrics and 12 policies. Existing identities,
conditions and the independent Alerts channel are retained. This source change does not apply them to production.

`[AccountInactivity]` summaries contain fixed outcome counts and bounded ages, without recipient identifiers or raw
errors. Only the daily scheduler supplies the heartbeat. Both workers supply scan outcomes, including real
scan/provider failures and native 5xx/timeouts. The existing progress policy flags a current request that waited
30 minutes or longer when either worker picks it up. Monitoring also covers unconfirmed warnings, pending inactivity
fences older than 24 hours, observed overdue deadlines, an Auth scan without progress for seven days and a missing
daily heartbeat for 48 hours. An Auth page checkpoint or a new initial warning from discovery records progress,
including when a daily warning limit defers the rest of a page. A legacy scan starts measuring progress in its first
upgraded Auth batch. Existing-notice work and due-only continuations do not advance the Auth inventory clock.
Deploy both retention workers before applying the updated cleanup monitoring bundle so the existing stall metric
can use the new no-progress field. Holds/caps/contention are not failed deletions.
Samples are bounded; queued mail, Auth initiation and cleanup completion are distinct. Existing email-delivery and
native cleanup policies remain authoritative for their stages.

Final-reminder monitoring impact: **covered by existing telemetry; no new policy or label**. Queued reminders use the
existing `counts.queued` warning metric and shared warning cap. Transaction/provider failures flow into `counts.failed`;
the existing daily heartbeat and due-lane coverage apply. The ordinary `mail` record initializes `queuedAt` and pending
delivery metadata, so the existing transactional email backlog, unknown-state, SMTP failure and partial-acceptance
monitoring includes it automatically. The initial-notice-unconfirmed metric remains specific to deletion-blocking
first-warning evidence. Protective cancellations, caps and contention remain excluded from failure pages.

The 48-hour alert counts successful requests across revisions of the daily scheduler. Cloud Monitoring checks every
five minutes and alerts when the preceding 48 hours contain zero successful responses, including when no series exists.
The worker logs its summary before returning success. The dashboard and rollout check use that application heartbeat
directly. The alert uses the native Cloud Run metric because [log-based PromQL alerts can look back at most 25 hours](https://docs.cloud.google.com/monitoring/promql/promql-in-alerting).
Warning/deletion/hold
distribution charts show per-run p95 counts, not totals; their percentile alignment produces numeric series as required
by the [Monitoring aggregation contract](https://docs.cloud.google.com/monitoring/api/ref_v3/rest/v3/projects.alertPolicies#Aligner).
On first creation, the metric has no history: [log-based metrics do not backfill earlier logs](https://docs.cloud.google.com/logging/docs/logs-based-metrics).
The enabled policy can open an initial absence incident until the new service returns its first successful response.
Verify the application heartbeat metric separately after the scheduled run.

After a worker failure, the daily job recovers from the durable Auth cursor and due notices once the lease expires.
A worker whose lease has expired cannot issue another continuation. Changing the retention settings during a batch
supersedes its work and preserves the previous run summary. The off-mode heartbeat clears any undelivered request.
A redelivered event for an already claimed request does not repeat a batch. An ambiguous Auth deletion remains fenced
for operator review.

On an alert, inspect the exact episode, mail acceptance, latest Auth metadata, billing history, marker/checkpoints and
native cleanup logs using read-only access. Do not infer an absent Auth user or finished cleanup from a network error.
Preserve pending fences and uncertain Stripe operations. A prepared marker left by a crash, an attempted RPC without
confirmed outcome, or an orphaned user requires exact-target review. Any replay, marker removal, email resend, account
deletion or infrastructure change requires separately approved scope. No general-purpose destructive recovery command
is supplied. Reconcile through the existing deletion runbook after establishing what actually committed.

## Verification and rollout

Local tests cover calendar boundaries, identity/recipient changes, refreshed sessions, billing ambiguity, paid/grace
protection, delivery evidence, exact deadlines, repeated/concurrent runs, caps, cursor progress, guarded cancellation,
ambiguous Auth failure and recursive cleanup. Reminder checks cover the seven-day boundary, exact UTC deadline,
concurrent deduplication, shared caps, all modes, changed Auth/billing state, deletion fences and failed/missing reminder
mail without extending the deadline. Lifecycle emulator tests use real loopback Firestore with fake Auth
and Stripe; the existing cleanup suite verifies its recursive data boundary. These do not prove real SMTP delivery,
remote Stripe permissions or production Auth trigger delivery.

For an approved 12-month policy cutover:

1. Record the current mode and daily limits. Use the existing admin settings to switch to `off`, incrementing the
   settings revision. Keep both retention entry points paused for the entire cutover. A scheduled invocation in
   `off` mode skips discovery, warnings and deletion. An earlier continuation is superseded by the new settings revision.
2. Drain both workers before changing their code. Verify that there is no active lease or pending continuation and
   that previous invocations have finished using the worker logs. Let any already-initiated account cleanup continue.
   If a continuation is still pending, wait for the off-mode scheduler heartbeat or separately approve a manual
   off-mode invocation to consume the ticket. Verify the mode remains `off`.
3. Seed the updated `account_inactivity_warning` template before deploying either worker. The HTML and plain-text
   templates use `inactivity_months` from new mail records and fall back to six months for older queued mail.
4. While still paused, deploy `continueInactiveAccounts` followed by `processInactiveAccounts` and `getInactivityAdmin`.
   Verify that both workers' updated revisions serve traffic and previous invocations have drained. A scheduler
   invocation between deployments must observe `off`. Publish the updated Hosting copy with the normal release workflow.
5. Restore the recorded mode with another settings revision and keep the recorded limits. This supersedes any
   remaining legacy continuation or unfinished dry-run draft. Verify a fresh dry-run report or the next active sweep
   against the new cutoff, with existing notice generations and deadlines intact.

Existing notices and completed reports require no production data migration. Initial warnings from this cutover use
the new eligibility cutoff, with the original 30-day return period and seven-day reminder window.

Before an approved initial rollout:

1. Review current native billing ownership, indexes, TTL configuration and existing cleanup health. Verify
   `STRIPE_BILLING_KEY` permits Customers, Subscriptions, Subscription Schedules and Checkout Sessions reads. The new
   Subscription Schedules read permission must be verified; this PR does not modify a key or secret.
2. Before deploying the reminder-capable scheduler, with separate template-write approval, seed both retention
   templates and their required partials using
   `npm --prefix functions run seed-emails -- --templates=account_inactivity_warning,account_inactivity_final_reminder` under an explicitly verified
   target project environment. The seeder does not select a project from a `--project` argument. Verify HTML/plaintext
   previews first, then read back the seeded templates and partials before proceeding. A controlled-inbox SMTP test
   needs its own mail authorization.
3. After the template readback, with separate deployment approval, use Node 22 and the repository's pinned CLI:
   `npm run firebase -- deploy --project quantified-self-io --only firestore:rules,firestore:indexes`, then
   `npm run firebase -- deploy --project quantified-self-io --only functions:continueInactiveAccounts`, then
   `npm run firebase -- deploy --project quantified-self-io --only functions:processInactiveAccounts,functions:getInactivityAdmin,functions:onSubscriptionUpdated,functions:deleteSelf`.
   Verify the due/state collection-group query indexes and 90-day episode TTL are active, not merely present in source.
   Deploy the help/policy changes with the normal approved Hosting build.
4. Preview monitoring offline with `node tools/cleanup-monitoring/cli.mjs --project=quantified-self-io`. Apply only
   under separately approved configuration authority with the verified existing independent notification channel.
   The bundle enables policies during apply; allow for the initial absence incident described above. Keep retention off
   until the first post-creation scheduled heartbeat appears in the metric and its alert clears. Any manual off-mode
   invocation to accelerate that check requires separate approval.
   Read back all owned resources and prove old identities/conditions are preserved. Verify actual heartbeat series.
5. Keep mode off until those prerequisites pass. Separately approve `dry-run`, inspect aggregate holds and scan
   completion, then separately approve a bounded `warnings-only` phase. Do not backdate acceptance or shorten deadlines.
   Review current evidence and aged notices before separately authorizing `enforce` and exact operational limits.

No new MCP tools, data contracts, consent or provider mutations are exposed. Existing account-deletion coverage removes
the new user subtree; provider sync and Training calculations are unchanged.

See [native account cleanup](delete-user-data-migration.md), [email lifecycle](email-lifecycle.md),
[billing ownership](stripe-billing.md) and [cleanup monitoring](account-cleanup-monitoring.md).
