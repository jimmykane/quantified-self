# Email lifecycle

This document is the source of truth for Quantified Self transactional and admin marketing email ownership, copy, template rollout, and verification. Marketing campaigns are outside the automatic transactional lifecycle. The existing `development_update` template remains intentionally excluded from every seed path. Explicitly reviewed manual campaigns, such as `coros_delivery_update`, are excluded from the default seed and smoke-test flows and can be selected only by exact template ID.

## Lifecycle and ownership

Cloud Functions and admin jobs queue application mail in `mail` for `processMailOutbox`. Firebase Authentication
sends the sign-in and password-reset emails directly.

| Event | Producer | Template ID | From | Reply-To |
| --- | --- | --- | --- | --- |
| Inactive Free account warning and final reminder | `processInactiveAccounts` / `continueInactiveAccounts` | `account_inactivity_warning`, `account_inactivity_final_reminder` | Standard transactional sender | Standard transactional reply address |
| Onboarding first becomes complete | `sendRegistrationWelcomeEmail` | `registration_welcome` | `Dimitrios from Quantified Self <hello@quantified-self.io>` | `dimitrios@quantified-self.io` |
| Subscription starts or trial starts | `onSubscriptionUpdated` | `welcome_email` | `Quantified Self <hello@quantified-self.io>` | `support@quantified-self.io` |
| Subscription upgrade | `onSubscriptionUpdated` | `subscription_upgrade` | Standard transactional sender | Standard transactional reply address |
| Subscription downgrade | `onSubscriptionUpdated` | `subscription_downgrade` | Standard transactional sender | Standard transactional reply address |
| Cancellation scheduled | `onSubscriptionUpdated` | `subscription_cancellation` | Standard transactional sender | Standard transactional reply address |
| Subscription expiring soon | `checkSubscriptionNotifications` | `subscription_expiring_soon` | Standard transactional sender | Standard transactional reply address |
| Admin grants complimentary subscription time | `grantAdminSubscriptionGift` | `subscription_time_gift` | Standard transactional sender | Standard transactional reply address |
| Account deletion accepted | `deleteSelf` | `account_deleted_confirmation` | Standard transactional sender | Standard transactional reply address |
| Admin marketing campaign | Admin workspace + scheduled dispatcher | Inline-rendered `marketing_campaign` | `<campaign sender name> <updates@quantified-self.io>` (default: Dimitrios from Quantified Self) | `Dimitrios <dimitrios@quantified-self.io>` |
| Passwordless sign-in | Firebase Authentication | Firebase email-link template | `Quantified Self <noreply@quantified-self.io>` | `support@quantified-self.io` |
| Password reset | Firebase Authentication | Firebase password-reset template | Firebase Auth sender above | `support@quantified-self.io` |

The founder welcome is sent once, only when `users/{uid}.onboardingCompleted` first changes to `true`. It combines a formal welcome to the Quantified Self platform with Dimitrios's personal introduction and asks which one question the recipient would ask their training history. The hypothetical wording does not claim that connected data is complete, and the invitation to reply also covers support needs, feature requests, and other product feedback. The copy deliberately avoids assuming why someone joined or how they intend to use the platform. Its recipient and greeting come from Firebase Auth, not profile email data supplied by the client. The TTL-managed mail document is `registration_welcome_{uid}`; durable deduplication is stored in the server-owned `users/{uid}/system/emailLifecycle` document and is created atomically with the mail item. There is no existing-user backfill, generic registration email, delayed follow-up, or marketing-consent dependency.

The subscription-time gift email is optional and defaults on in the admin dialog. It names the existing plan, gifted calendar-month count, and new access date, but never receives or renders the internal admin reason. Mail is queued only after Stripe is confirmed successful. Its deterministic document ID includes a digest of the user and operation plus a bounded attempt number; a retry reuses the same operation, deduplicates a pending or delivered message, and creates a new attempt only after the mail worker records an error. While requested delivery is queued or remains retryable, the preview API restores the successful operation and the dialog exposes a notification-only check or retry action; that path cannot apply the Stripe gift again. Email failure is recorded on the audit operation and never rolls back access. New gift mail addresses the current Auth email once in `to` and carries an inert top-level `uid` so normal account deletion can remove it even if the Auth email lookup later becomes unavailable. Do not also set `toUids`: the mail worker expands it into additional recipients. Retained mail is not rewritten; a new retry attempt uses the same single-address contract.

## Admin marketing campaigns

Admins use `/admin/marketing` to create a structured email in a constrained rich editor (paragraphs, emphasis, lists, links and one optional button). A debounced live preview uses the server renderer and shows the complete HTML, including the fixed footer, at desktop and phone widths or plaintext beside the editor; the preview uses a sample greeting and never submits mail. The preview frame grows with the email, and HTTPS and mailto links open separately instead of replacing the preview. Admins can choose Free, Basic or Pro plus an inclusive UTC Auth signup-date range. Server validation accepts only the supported document nodes and HTTPS or `mailto:` links; button links require HTTPS. The server renders the local `marketing_campaign` template using the founder welcome's header layout and a separate marketing footer. The onboarding welcome and its footer stay unchanged. The local template files are copied into the Functions deployment bundle by `npm --prefix functions run build`; the campaign does not depend on seeding a Firestore template. The mail worker receives a trusted inline `message` with HTML and text. Its top-level `headers` include `List-Unsubscribe` and `List-Unsubscribe-Post: List-Unsubscribe=One-Click`.

### Sender name

Each campaign stores `senderName`, defaulting to **Dimitrios from Quantified Self** for new drafts and existing documents without the field. Admins can change this display name in drafts or paused campaigns. The actual sending address remains `updates@quantified-self.io`, Reply-to remains `Dimitrios <dimitrios@quantified-self.io>`, and the founder signature, header and marketing footer stay unchanged. The live preview returns and displays From, Reply-to and Subject; saved and unsaved test sends use the same sender formatter as campaign submissions.

The server trims the name and requires 1–120 printable characters, rejecting control characters before trimming. Punctuation, quotes, backslashes and Unicode names are quoted and escaped for SMTP address parsing; clients cannot change the sending address through this field. Cloning preserves the name. A save from an older client that omits `senderName` preserves the stored name. A sender-only edit clears the saved test approval, and sender names participate in the stale-composer comparison for test, Start and Resume requests. Already queued mail keeps its original From header; remaining recipients and explicit retries use the sender read from the current campaign inside the reservation transaction.

The form and server share sender-name validation. Whitespace-only names and control characters produce an accessible error beside the field, including before a subject or body has been entered. Deploy the marketing Functions before the frontend: an older server ignores `senderName`. The frontend rejects preview responses missing From or Reply-to instead of enabling a test with an unverified sender.

Rollout requires the frontend and the existing marketing Functions (`listMarketingCampaigns`, `saveMarketingCampaign`, `cloneMarketingCampaign`, `previewMarketingCampaign`, `prepareMarketingCampaign`, `sendMarketingTest`, `changeMarketingCampaignStatus`, `dispatchMarketingCampaigns`, `trackMarketingDelivery`, and `setMarketingDailyCap`, which returns the campaign list). No migration, new secret, DNS record, permission or Function is required. Production deployment needs separate approval. Queue monitoring is unchanged: sender payload formatting and saved email-test approval change; queue states, worker identity, daily limits, schedules, retries and delivery tracking retain their current behavior and telemetry.

`marketingCampaigns/{id}` is server-owned. An unsaved composer, saved draft, ready campaign, or paused campaign can be test-sent to one admin-selected email address. An unsaved test validates and renders the supplied message, reserves a daily slot and creates only the mail document; it does not create a campaign or satisfy a later campaign's launch requirement. The server validates the address, marks the subject `[TEST]`, and uses a test-only unsubscribe link whose GET and POST never change consent. The admin-only send still consumes a global UTC daily slot. Saving changes to the sender name, subject, body, formatting, links or button clears the previous test result; Start and Resume require the latest saved-campaign test to be SMTP accepted. Saving only the internal name, audience filters or sending schedule preserves the current test reference and delivery state. Paused audiences remain fixed. Comparison uses validated, normalized email fields inside the save transaction, after preserving sender names omitted by older clients. Pending tests remain pending until the extension accepts them; a metadata save never creates approval. Approval already cleared by an earlier save is not reconstructed from mail history.

The test address has its own form and autocomplete section. Internal name, subject and sender name explicitly disable autocomplete to keep mobile contact autofill separate from campaign content. Editing the recipient does not edit the message or invalidate its saved test approval.

Saved and unsaved test mail resolves the selected recipient's Auth UID into `marketing.uid`; it never uses the initiating admin as recipient ownership. Registered recipients must still have a user root and no active deletion fence inside the mail/quota transaction. Missing-account lookup is permitted only as the existing explicit external-inbox test path, with expiry and no UID; other Auth errors abort without mail, quota consumption or a new saved-test reference. Test unsubscribe links remain inert. Existing mail is not backfilled. Deploy this `sendMarketingTest` writer fix before the replacement account-cleanup owner under separate approval; dispatch/tracking telemetry and expected callable-error exclusions remain unchanged.

**Prepare audience** queries the canonical `users/{uid}/legal/agreements.acceptedMarketingPolicy === true` document, excludes missing/disabled/admin Auth accounts, missing email/profile, deletion tombstones, and mismatched plan/signup dates, then writes a fixed `recipients/{uid}` snapshot with exact eligible and exclusion counts. Auth provider and `emailVerified` are deliberately not filters. New opt-ins do not enter a prepared campaign. Prepared filters and the recipient snapshot remain fixed; Clone creates a new draft with an editable audience.

Recipient creation rechecks the user root, deletion fence and preparation lease in transactions of at most 100 recipients. A previously selected account cannot be recreated in the audience after cleanup. Account cleanup may remove partial snapshots while preparation is running or has failed back to draft, before counters exist. The final preparation transaction counts the remaining snapshot identities before publishing the ready audience; retries do not double-count deletion exclusions. Deploy the updated `prepareMarketingCampaign` writer before the replacement `cleanupUserAccounts` owner, under separate deployment approval. Monitoring coverage is unchanged: account-stage failures retain the existing cleanup alerts, while mail dispatch, tracking, submission states, caps and their email alerts are unchanged. Expected deletion exclusions are not delivery failures.

Users manage marketing consent and usage analytics in **Settings → Privacy** (`/settings?section=privacy`), then select **Save changes**. Both controls use the existing owner-scoped legal-agreements write path and persist only explicitly changed booleans. Turning marketing consent off does not stop transactional account or billing messages. Newly rendered campaign emails link **Email preferences** directly to this section; already queued mail retains its original link.

Campaign HTML reuses the founder header and body shell, with a separate marketing footer. At phone widths (620 px and below), campaign body and footer use aligned 16 px side gutters and the outer gutter is removed; desktop spacing and onboarding welcome spacing are preserved. Already queued mail retains its rendered layout.

**Delete draft** and **Delete campaign** are available beside draft and prepared campaign rows and in the selected campaign's header. Prepared (`ready`) campaigns can be deleted before Start, removing their fixed recipient snapshot too. It requires confirmation and uses the existing admin-only `changeMarketingCampaignStatus` callable with `action: "delete"`. Deleting a different campaign preserves the current composer and unsaved edits. A failed deletion refreshes server state before showing the original error, exposing `Retry deletion` and locking edits if cleanup already began. Responses after navigating away do not update the detached composer or emit feedback. The shared UI/server eligibility check permits `draft`, a retry of `deleting`, or `ready` with no `startedAt` and zero queued, accepted, failed and skipped recipients. Pending/eligible recipients and saved test results do not block deletion. The server transaction atomically marks the campaign `deleting` and serializes with Start; a started campaign stays protected even if its scheduled sending time has not arrived. Saves, preparation, cloning, Start and saved tests reject that state. It recursively deletes every descendant collection before recursively deleting the campaign root, keeping the marker visible for retry if subtree cleanup fails. The list includes all `deleting` campaigns alongside other active campaigns. Repeating a completed deletion safely cleans any remaining orphaned descendants. Already submitted test mail, its delivery lifecycle and reserved daily slots remain intact; delivery callbacks do not recreate the removed campaign. Preparing, running, paused and completed campaigns cannot be deleted through this action. No new Function, Firestore permission or index is needed; rollout requires deploying `changeMarketingCampaignStatus` and the frontend with separate approval.

Admins can pause a running campaign, edit its internal name, sender name, subject, body, links, button or sending schedule, and save changes. A new SMTP-accepted test is required only when the email itself changes. Internal-name or schedule-only saves retain the previous approval and allow Resume without another test. Saving while paused preserves the recipient snapshot, progress counts, exclusions and original start time. It never rewrites mail already queued, which may still be sent by the extension while the campaign is paused. Remaining pending recipients and explicit retries use the newly saved message. Pausing, resuming, changing the daily cap, and saving only metadata retain the existing successful test. Locking or unlocking the rich editor does not emit a content change or mark the composer as edited.

### Daily sending time

**Send now** is the default, including for existing campaigns without a schedule. Start and Resume can immediately submit mail under the global cap. **Send daily at…** stores a validated `schedule: { time: "HH:mm", timeZone: "Europe/Helsinki" }` on the campaign. Choose the schedule before preparing the audience, or pause to change it. Start arms `nextScheduledSendAt` for the next occurrence in the selected IANA timezone. The existing five-minute worker begins the batch on its first run at or after that time; it is not a guarantee of exact SMTP or inbox delivery time. Tests bypass the schedule and still consume a daily slot.

The first mail reservation of a daily batch atomically advances `nextScheduledSendAt` and stores `scheduledDispatchUtcDate`. The batch can continue across worker invocations and cap increases within that UTC day, up to the shared limit. A UTC quota reset does not release another batch before the next selected daily time. The worker catches up a missed occurrence during its UTC day, with five minutes of grace for a tick just after UTC midnight; expired occurrences are skipped. With multiple campaigns, the oldest campaign eligible to send runs first; a future scheduled campaign does not block immediate campaigns. Daily caps remain UTC-based regardless of the campaign timezone.

Resume continues a batch already opened on the current UTC day. Otherwise it waits for the next occurrence, skipping times missed while paused. Saving a changed schedule clears the scheduling cursor and current batch marker while retaining the current email test; Resume then arms the new time. Message-only edits preserve those markers. Clone copies the selected schedule into a new draft without its cursor or progress. Older clients that omit the schedule on Save preserve the existing setting; explicit null selects immediate sending.

Timezone offsets follow daylight-saving changes. A nonexistent local time moves forward by the clock-change gap (for example 02:30 becomes 03:30). A repeated local time uses its first occurrence, once per local date. No new Function, secret, index or scheduled job is required: deploy the updated frontend and existing marketing Functions through the normal approved deployment process.

### State consistency and dispatch

Composer controls stay disabled during mutations so a save response cannot discard text typed during the request. Status refreshes reload changed saved content only when the composer has no unsaved edits; delivery-only updates preserve the current preview and chosen test address. Reads that started before a mutation, or before a newer refresh, cannot replace the latest state. The current admin UI includes its draft in saved-test, Start and Resume requests. The server validates and compares it with the saved campaign before submitting a test or changing sending state, rejecting a stale browser message with an instruction to refresh and review. The draft parameter is optional for existing callers; their saved-test and successful-test requirements remain enforced.

If preparation fails, the campaign returns to draft. A hard timeout may prevent that cleanup; after an 11-minute lease expires, admins can retry preparation. The retry replaces any partial recipient snapshot before marking the campaign ready. The worker pages through running campaigns in creation order, and through each campaign's pending recipients before moving to a newer campaign, so queued or skipped recipients do not hide later work. If an in-flight worker observes a pause or a future sending time, it stops processing that audience and moves to the next campaign. Account-based skips recheck the campaign status and schedule transactionally, leaving recipients pending until the edited schedule is due. The admin list retains all active campaigns alongside the newest 100 campaigns.

The worker runs every five minutes in UTC, processes running campaigns oldest first, and submits at most 25 messages per invocation. Before each submission it re-reads Auth state, consent, profile/deletion guard and current active subscription plan. A Firestore transaction reads `marketingControl/global.dailyCap` (default 10), the day's `marketingDispatchDays/YYYY-MM-DD.used`, recipient and campaign state, and creates a deterministic `mail` document together with the slot reservation. Rendering uses the campaign content read in that transaction, so a worker that began before pause/edit/resume cannot submit its earlier cached text. Tests and explicit failed-recipient retries consume the same global cap. Lowering the cap below already used slots blocks further submissions until a later UTC day. A campaign may be paused or resumed. `mail/{mailId}.delivery.state` updates recipient counts idempotently; `SUCCESS` means SMTP acceptance, not inbox delivery or opens. Failed recipients require an admin retry. Open, click, bounce and inbox placement metrics are not collected here.

The signed `/email/unsubscribe?token=...` endpoint is public: GET only shows a confirmation form; POST changes the canonical marketing preference to false and is idempotent. The same POST supports one-click mail client requests. It does not affect transactional mail. The signing key is the bound `MARKETING_UNSUBSCRIBE_SIGNING_KEY` Secret Manager parameter. Account deletion removes recipient records and marketing mail documents by their server-owned UID marker; historical aggregate campaign counts remain without the deleted recipient's details. All marketing collections are inaccessible to clients through Firestore Rules.

Rollout requires separate approval. Before deployment, an operator must provision the signing secret, verify `updates@quantified-self.io` as an allowed sender with the existing SMTP provider, deploy Functions/Hosting/Rules/indexes, inspect desktop and phone previews, and perform a controlled-inbox test. Neither local tests nor a PR prove sender-domain authorization or inbox placement. Do not launch a live campaign without separate approval.

## Cloud Monitoring (#835)

The email monitoring dashboard, twelve metrics and seven policies were activated on 12 October 2026 with explicit
owner approval. Configuration readback, all chart/condition queries and duplicate-free serial reapplication passed.
Following the approved dispatcher timing correction, both source heartbeats and live sampled-count/age series were
verified from a natural scheduler run. Production acceptance evidence is recorded in #835. Monitoring covers the Firestore
`mail` outbox and the Gen 2 worker. Keep the deployed dual-sender bundle while the legacy extension is parked. Follow
the [retirement procedure](#retire-the-parked-extension) before applying the Gen 2 bundle in this checkout.
Future production deployments, monitoring changes and controlled email sends require separate approval.

### Lean storage and lifecycle

Every new application/operator mail producer spreads `newEmailDeliveryFields()` into its **existing** mail write.
It supplies `queuedAt` and a complete initial `delivery` object: `PENDING`, `startTime`, zero attempts and null error.
Both timestamps are server commit timestamps. This lets a read-only state query see mail even if the worker has
not picked it up. It adds fields, not another write, collection, projection, observer Function or recipient history.
Never use the helper to update retained mail: resetting a terminal state can resend it. Existing deterministic IDs,
deduplication, deletion guards, consent, sender/template content and retry controls remain unchanged.

Mail retention uses the existing top-level `expireAt` field and 90-day policy. Existing account cleanup owns the
original mail records.

The existing `trackMarketingDelivery` updated-document trigger emits fixed-category observations for all mail, while
preserving its marketing-only tracking behavior. `PENDING` is queued work. `PROCESSING` is a claimed attempt.
`SUCCESS` is SMTP acceptance. Nonempty rejected/pending recipient arrays make it
partial acceptance. `ERROR` is failure. None proves inbox delivery, reading, opens or clicks. Only state categories
are emitted, never those arrays or SMTP response/error text. Unchanged state/attempt updates do not count as a new
transition. Eventarc notifications are at-least-once; counters are observations, not unique recipients or messages.

`dispatchCampaigns` emits completed/failed invocation categories and completed-run submission counts, including the
existing Start/Resume path. A submission is not SMTP success. Normal daily caps, future schedules and consent/account
suppression do not become failures. The existing scheduled dispatcher remains every five minutes, UTC, with its
current resources/secrets. In the first five-minute slot of each UTC quarter-hour it additionally runs `observeEmailOutbox`
in `finally`, so interval jobs with an offset minute phase still sample every fifteen minutes. Idle,
capped and failed dispatches still produce observation heartbeats. Monitoring/client/logging failures cannot replace
the dispatcher's result or original exception. No new Function, secret, scheduler, SMTP call or automatic retry exists.

### Read bounds, exclusions and privacy

One field-masked query reads at most 21 actual mail records with `delivery.state` in `PENDING`, `PROCESSING`, `RETRY`;
20 are classified and one is a saturation sentinel. It uses the existing single-field index, without a new composite
index or Rules change. It has a five-second waiting budget and suppresses late observations after a timeout. No
message/subject/template, address, unsubscribe token, SMTP error/response or credential fields are fetched by the probe.
Source markers are used only to select the fixed `transactional`/`marketing` category; their values never reach logs.

- Pending age uses `queuedAt`; legacy pending records without that field use document creation time.
- Explicit `RETRY`, or `PENDING` resend with prior attempts, ages from the latest document write, not the original message.
- A live processing lease is excluded. An expired lease is due only from its expiry; a missing/invalid lease is unknown.
- Terminal states and deleted mail are not queried. Unavailable/invalid observations and capped zeroes are **not**
  healthy empty backlogs. Positive samples remain lower bounds, never complete queue totals or oldest-mail guarantees.
- Pending campaign recipients are not mail backlog: daily caps, schedules, pauses, unsubscribed/suppressed accounts and
  empty audiences cannot create stalled-campaign alerts. Pausing a campaign does not pause mail already submitted.
- Legacy mail with **no delivery state at all** is outside the indexed sample. New mail prevents this gap by starting
  PENDING. Activation must record a bounded, read-only legacy audit; never initialize/resubmit old mail merely for
  monitoring. Do not claim historical outbox coverage from a healthy sample.

The fixed log envelope is `[EmailDelivery]`, `telemetryVersion: 1`, with events `state_observed`, `operation`,
`dispatch_deferred`, `outbox_sample`, `outbox_sample_unavailable`. Labels are fixed source/state/operation/outcome
categories, not IDs or payload-derived strings. Native ERROR metrics select the exact Gen 2 mail worker, dispatcher
and delivery tracker without free-text extraction. Callable Auth/validation/test-approval failures are excluded
from native runtime pages; actual callable-triggered dispatch exceptions still have their structured dispatch signal.
Keep private diagnostics in the authorized console and record only sanitized evidence in incident documentation.

### Bundle, initial thresholds and cost

`tools/email-monitoring/` reuses the shared ownership-checked, paginated provisioner. Owner is
`qs-email-monitoring-v1`: one dashboard, twelve versioned log metrics and seven policies (eight conditions after
retirement). It preserves
other bundles/channels and retained policy/condition identities on serial reapplication; it has no DELETE operation.
Alerts use the existing **direct Cloud Monitoring Alerts email channel**.

| Policy | Initial condition |
| --- | --- |
| Submitted-mail stall | Three positive samples at least 15 minutes overdue, per source, within one hour |
| SMTP/delivery errors | Three observed ERROR/partial-success attempts per source in 15 minutes |
| Email runtime errors | Three native ERROR log observations in 15 minutes across the Gen 2 worker, dispatcher and delivery tracker |
| Marketing dispatcher failures | Three actual dispatch exceptions in 15 minutes |
| Delivery tracking failures | Three existing-tracker exceptions in 15 minutes |
| Observation unavailable | Two unknown/unavailable samples per source within one hour |
| Missing heartbeat | No observation for one hour, separately for both source groups |

Thresholds are initial operational values to tune from measured volume. Idle mail is not an outage. Absence conditions
need an initial post-activation series. The dashboard distinguishes supported states, submissions, SMTP errors,
runtime failures, bounded backlog/age, heartbeats and requests to the Gen 2 runtimes.

No extra document write or Function invocation is added to a mail producer; the existing trigger adds bounded logs.
At the normal 96 quarter-hour sampling slots/day, the probe reads at most 2,016 mail documents (an empty query still incurs its
minimum read). Scheduler duplicates/retries can add invocations. Standard Firestore, Logging, custom-metric and alert
charges apply; no cost-free claim is made. Metric labels have fixed, small cardinality. Existing SMTP pricing and mail
retention are unchanged.

### Verification and separately approved activation

Local checks: `npm run test:email-monitoring`, focused Functions email/marketing tests, the isolated `mcp-data`
emulator group (including caps, schedules, consent, idempotency and a 100-mail bounded sample), emulator/workflow guards,
Functions build, entrypoint/secret/deployment-file checks, targeted lint and `git diff --check`.
The demo runner starts only loopback Auth/Firestore, never Functions/Extensions or SMTP, and scrubs real credentials.
Production policy readback and controlled sends establish the live evidence.

After separate approval:

1. Deploy the affected existing Functions: `sendRegistrationWelcomeEmail`, `onSubscriptionUpdated`,
   `checkSubscriptionNotifications`, `previewAdminSubscriptionGift`, `grantAdminSubscriptionGift`, `deleteSelf`,
   `sendMarketingTest`, `changeMarketingCampaignStatus`, `dispatchMarketingCampaigns`, `trackMarketingDelivery`.
   Preserve their current generations, regions, resources, schedules, retries and secret bindings. No Hosting, Rules,
   indexes, extension update or resource deletion is needed for this ticket. Operator scripts use the updated build.
2. Record the bounded read-only audit of retained mail/legacy missing-state coverage and verify deployed configuration.
   This authorizes no backfill, state reset, resend, purge or new campaign.
3. Preview without credentials/network: `node tools/email-monitoring/cli.mjs --project=quantified-self-io`.
   With separately approved configuration authority, apply using `--apply`, matching
   `--confirm-project=quantified-self-io` and `--notification-channel=projects/quantified-self-io/notificationChannels/CHANNEL_ID`.
   Verify that channel is the existing independent Alerts channel; do not create another sender/channel.
4. Read back the owned dashboard, metrics and seven policies, validate every chart and condition query, then reapply
   serially and prove no duplicates or changes to unrelated configuration. Record the deployed Gen 2 revision and
   heartbeat, count and age series from a natural first-slot tick in a UTC quarter-hour. Use SMTP outcomes to verify sends.
5. Reuse #655's same-channel alert-email proof where valid. Any new controlled SMTP email, temporary test policy,
   deliberate fault or resource deletion requires separate exact-scope approval. Record representative real delivery
   state/dispatcher evidence and exclusions on #835 before operational completion.

MCP/Assistant impact: **none**. Monitoring changes no tools, schemas, responses, permissions, consent, metrics exposed
to athletes, provider actions or product availability. Help reviewed: existing notification and marketing-consent
guidance remains accurate, so no user-facing copy change is needed. Fitness-provider queues, Training plans and their
monitoring bundles are unchanged. Approved production activation/readback and natural-heartbeat evidence are recorded
in #835 separately from local test results; no simulated outage or new test email is claimed.

## Firestore template source of truth

The off-by-default [inactive account retention](inactive-account-retention.md) flow selects `account_inactivity_warning`
and the supplemental `account_inactivity_final_reminder`.
Its UID-owned mail and separate user-scoped episode both carry 90-day expiry, with explicit recursive cleanup and
collection-specific TTL configuration. Only matching successful SMTP acceptance starts the full 30-day warning period;
queued, missing, failed or ambiguous delivery never permits account deletion. Changed Auth email or restored access
invalidates the prior episode. The notice is transactional and does not depend on marketing consent. Its selected
template and partials must be seeded under separate approval before warnings are enabled; source availability and local
render tests do not prove live delivery. The existing confirmation follows individual Auth deletion and makes no claim
that background cleanup has completed. The daily job attempts one final reminder in the last seven days, with the
original deadline including UTC time. It shares the warning cap and repeats eligibility checks. Atomic episode/mail
creation prevents duplicate reminders; failed or missing reminder mail is not resent and does not change the original
deadline. Both templates must be seeded before the reminder-capable scheduler is deployed. Existing transactional
email monitoring covers the reminder's pending/unknown state, backlog and SMTP outcome without new labels.

The allowlisted template and partial catalog is in `functions/src/email/template-catalog.ts`. HTML and plaintext sources are under `functions/templates/`. Standard sender addresses, URLs, date formatting, grace-period calculation, and plan descriptions are centralized in `functions/src/email/config.ts`; numeric limits and device-sync entitlement come from `shared/limits.ts`.

The Gen 2 worker renders templates with escaped Handlebars expressions, responsive table layouts, plaintext alternatives
and partials from `email_templates`. Unknown plan roles intentionally render without a benefits list.

Manual campaign templates live in the same source directory so their HTML, plaintext, URLs, and Handlebars variables receive the same local verification. They are cataloged separately from transactional templates. Running `seed-emails` or `test-emails` without `--templates` never selects a manual campaign. A controlled test can queue an explicitly named manual campaign only after copy review, for example:

```bash
npm --prefix functions run seed-emails -- --templates=coros_delivery_update
npm --prefix functions run test-emails -- controlled-inbox@example.com --project=quantified-self-io --inline --templates=coros_delivery_update
```

`mcp_connection_update` is a manually approved service notice for current Basic and Pro subscribers affected by the August 14–17, 2026 ChatGPT custom-app authentication compatibility issue. It is not a marketing campaign and must never be queued by a default or consent-based campaign job. It tells recipients with a failed connection to remove and recreate their custom ChatGPT app, then scan tools and authorize again so ChatGPT refreshes its OAuth configuration. Existing working connections and health data were unaffected. Seed it only after copy review:

```bash
npm --prefix functions run seed-emails -- --templates=mcp_connection_update
npm --prefix functions run test-emails -- controlled-inbox@example.com --project=quantified-self-io --inline --templates=mcp_connection_update
```

The reviewed bulk queue is intentionally separate from generic campaign tooling. It reads active (`active`, `trialing`, or `past_due`) Basic and Pro Stripe subscription records, deduplicates by Firebase UID, confirms the Auth account and user document are still present, excludes disabled or deletion-marked accounts, and renders the local source inline for the Gen 2 worker. It defaults to dry-run and requires the exact live recipient count before it can queue mail. It uses deterministic `mail` document IDs plus the existing cleanup-recognized `uid` marker so account deletion can remove pending mail. It queues one message at a time, 200 ms apart by default, to stay below the provider's per-second limit.

```bash
# Inspect only: prints counts by role and exclusion reason, without writing mail.
npm --prefix functions run queue-mcp-connection-update -- --project=quantified-self-io

# Queue exactly the count reported by dry-run; this is the only write mode.
npm --prefix functions run queue-mcp-connection-update -- --project=quantified-self-io --expected-recipients=COUNT --dry-run=false
```

The COROS product update presents activity and route delivery as generally available and has no per-recipient rollout variable. Broad campaigns normally require `acceptedMarketingPolicy === true`; a connected provider is not marketing consent. The explicitly approved August 2026 COROS bug-exception campaign may include a missing legacy consent field, but must still exclude `acceptedMarketingPolicy === false`, revalidate the active COROS connection immediately before queueing, and use connection-based footer copy rather than claiming the recipient opted in.

Cancellation emails and the subscription trigger share one grace deadline. `onSubscriptionUpdated` transactionally re-reads the current active subscriptions plus the user-deletion guard before changing grace state. When every active subscription is scheduled to end, it stores the latest `current_period_end + 30 days` as `scheduledGracePeriodUntil`; any continuing subscription clears that scheduled deadline. Subscription mail creation performs the same current-state and deletion-guard reads in its own transaction, preserves existing deterministic mail documents, and queues cancellation copy only for the canonical latest end when every active entitlement is ending. The expiring-reminder job uses the same aggregate rule, so it skips earlier-ending subscriptions and any user with a continuing entitlement. When paid access ends, `onSubscriptionUpdated` promotes the exact timestamp to `gracePeriodUntil`. If subscription-event processing exhausts its retry window, the daily `enforceSubscriptionLimits` job uses the same stored deadline after confirming that no active/trialing Pro subscription or complimentary Pro entitlement remains. An expired deadline is enforced immediately. If no valid deadline exists, eligible previously paid or connected accounts retain the conservative detection-time plus 30 days fallback. Expired grace timestamps remain in `system/status` as downgrade evidence until renewal, so later scans and duplicate events cannot restart grace. Expired deadlines are omitted from Auth claims. The enforcement job clears stale grace state when paid access resumes and preserves a valid deadline while all continuing subscriptions are scheduled to end. Active-subscription grace updates set `claimsReconciliationPendingAt` to a server timestamp in the same status write. Daily enforcement retries that pending renewal even if the stale grace fields have already been cleared. The claims acknowledgement transaction compares the latest status revision to the subscription query read time. A stale overlapping Auth update advances the pending timestamp so another older reconciliation cannot erase it. A current successful reconciliation clears the pending field while publishing `claimsUpdatedAt`. Pending disconnect retries also protect future promised deadlines and any active/trialing Pro subscription. Deploy `onSubscriptionUpdated`, `restoreUserClaims` and `retryPendingServiceDisconnects` first, then `enforceSubscriptionLimits` from the same verified revision, so claims and pending-disconnect readers handle the grace state before daily enforcement starts retaining expired deadlines.

Local verification:

```bash
npm --prefix functions test -- src/email/template-catalog.spec.ts
npm --prefix functions run render-emails -- /tmp/quantified-self-email-previews
npm --prefix functions run build
```

The template spec compiles every approved subject, HTML body, plaintext body, and partial with Free, Basic, Pro, trial, conditional-device-sync, and unknown-role examples. It validates rendered URLs, rejects unresolved variables, and pins the SHA-256 of `development_update.hbs` so an accidental byte change fails the test.

To send local, unseeded template sources through `processMailOutbox`, use the explicit inline smoke-test mode with a controlled inbox:

```bash
npm --prefix functions run test-emails -- controlled-inbox@example.com --project=quantified-self-io --inline
```

Inline mode compiles the local subjects, HTML, plaintext, and partials before writing each message to the `mail` collection. It does not read or modify `email_templates`, and `development_update` remains excluded. The command uses Application Default Credentials and requires `--project` so the write target is explicit. Authenticate with `gcloud auth application-default login` or an approved service-account impersonation flow before running it. Use a template-based smoke test after seeding to verify the worker's Firestore template lookup and Handlebars rendering.

## Managed extension cutover and rollback

The repository-owned `processMailOutbox` is a Gen 2 Firestore write trigger in `europe-west3` for `(default)/mail/{mailId}`.
Mail producers keep their current document IDs, expiry and UID ownership. It uses `email_templates` and the existing
SMTP transport, including document sender/reply overrides, `users` email lookups for explicit recipient UID lists and
inline marketing headers. `SUCCESS` means the provider accepted at least one recipient. Acceptance records carry the
accepted, rejected and pending lists so inactivity notices still require the intended single complete acceptance.
The worker accepts the app's template/inline contract and inline attachment content. Before staging, confirm that any
additional operator-only payloads fit that contract. File and URL attachment loading is disabled. Authentication email
is handled by Firebase Auth. This backend change adds no user actions or MCP/Assistant surface, so existing Help applies.

`configuration/mailDelivery` is server-only. Until it has `owner: "native"` and a valid Firestore `nativeSince` timestamp,
the new worker makes no delivery writes and opens no transport. `owner: "paused"` stops new native claims and provider
admissions. `owner: "extension"` records legacy ownership for the handoff script. The managed extension does not consult
this document. Every native activation uses a new server timestamp. The worker claims a current revision once, checks
account deletion and expiry, and commits a private attempt ID and provider-start time before SMTP. For an explicit
rejection it records `ERROR`. If an SMTP acknowledgement or the completion write is uncertain, it retains the
`PROCESSING` attempt for reconciliation even after its lease expires. An expired native claim is eligible for requeue
when the provider-start checkpoint was never written or the worker recorded a DNS failure before opening an SMTP socket.
The worker records these DNS failures in the existing runtime error metric. Use the private `delivery.nativeAttemptId`
as the Message-ID local part at `quantified-self.io` when checking provider receipts. A known acceptance needs its real
provider outcome recorded on the original document under an approved revision-checked repair. A confirmed non-acceptance
can be recorded as `ERROR` under that same control before using the existing explicit retry path. Unresolved attempts stay held.

### Isolated staging rehearsal

These handoff steps apply when rehearsing with an installed legacy extension. Use the reviewed pre-retirement
monitoring bundle for a dual-sender rehearsal.

Select an approved Firebase project with its own default Firestore database in `europe-west3`. The
`quantified-self-io-beta` Hosting site shares the production Firebase backend. Stage with synthetic accounts, mail and
fixture templates. Use staging-only SMTP credentials whose relay routes only to a controlled inbox or mail sink. If
checking the marketing admin flow, stage the existing test sender and `trackMarketingDelivery` with stage-only bindings.
Install the same Trigger Email extension version in that project before testing the ownership handoff.

Set `MAIL_STAGING_PROJECT` to the verified project ID. The guard checks the ID with Google Cloud and refuses production,
beta Hosting, Firebase aliases and emulator projects. Credential setup, deployment and sends require their own approvals.

```bash
require_mail_staging_project() {
  case "${MAIL_STAGING_PROJECT:-}" in
    ''|quantified-self-io|quantified-self-io-beta|default|production|beta|staging|demo-*)
      printf '%s\n' 'Set MAIL_STAGING_PROJECT to the approved isolated Firebase project ID.' >&2
      return 1
      ;;
  esac
  test "$(gcloud projects describe "$MAIL_STAGING_PROJECT" --format='value(projectId)')" = "$MAIL_STAGING_PROJECT"
}

require_mail_staging_project && npm run firebase -- functions:secrets:set MAIL_OUTBOX_SMTP --project "$MAIL_STAGING_PROJECT"
require_mail_staging_project && npm run firebase -- deploy --only functions:processMailOutbox --project "$MAIL_STAGING_PROJECT"
```

Start with `configuration/mailDelivery` absent or paused. In staging, verify that the legacy sender delivers a synthetic
baseline while the replacement is dormant. Park the staging extension, verify the trigger filter and drain in-flight work.
Queue one synthetic message during the gap. Activate native ownership with a server timestamp, then preview and apply
recovery for that exact revision. Repeat the template and inline marketing canaries with the controlled inbox. Roll back
by pausing the native sender, draining and reconciling its attempts, and restoring the staging extension. Confirm the
legacy sender processes one reviewed gap record and each canary arrives only once. The isolated emulator suite also
covers interruption before SMTP admission, DNS failures and uncertain acceptance.

Use the staging project and the private inventory file for the recovery rehearsal. After reviewing the preview, an
approved write uses the same command with `--apply --confirm-project="$MAIL_STAGING_PROJECT"`. Use `--owner=extension`
only after restoring the legacy trigger and verifying its filter during the rollback rehearsal.

```bash
require_mail_staging_project && node functions/lib/functions/src/scripts/reconcile-mail-handoff.js \
  --project="$MAIL_STAGING_PROJECT" --owner=native --file="$MAIL_HANDOFF_FILE" \
  --from="$MAIL_HANDOFF_START" --until="$MAIL_HANDOFF_END"
```

### Production gates

1. Complete the isolated staging rehearsal before preparing the production handoff. Inventory the installed instance,
   exact trigger filter, active revision, invocation timeout, SMTP provider/settings, template catalog and pre-cutover
   queue/monitoring baseline. Keep extension config and the recovery inventory outside all checkouts.
2. With deployment approval, provision the bound [SMTP secret](function-secret-management.md#managed-inventory) and deploy
   just the new worker with the ownership control absent or paused. Verify trigger path, region, deployed revision,
   secret binding and the existing direct Alerts channel. Keep both senders covered during the rollback window. Use the
   reviewed [dual-sender bundle from the handoff](https://github.com/jimmykane/quantified-self/tree/49ecd1f612a4bce6d321b7c344e15f22424bc0f1/tools/email-monitoring)
   if that coverage has to be restored. A monitoring apply and readback require separate approval.

   ```bash
   npm run firebase -- deploy --only functions:processMailOutbox --project quantified-self-io
   ```

3. With cutover approval, pause campaign starts/runs and manual retries and record the start of the UTC handoff window.
   Transactional producers can keep writing. Reconfigure only `firestore-send-email` to watch a dedicated, empty,
   server-only parking collection. Verify actual trigger filters and the old revision's quiescence. Allow the verified
   invocation timeout from the last possible legacy admission and inspect active processing/leases before transferring
   ownership. Confirm that no legacy revision can still submit `mail` records. Keep the parked instance installed.
   Set `owner: "native"` with the server timestamp and record the end of the gap. Use the procedure below to recover
   confirmed unsent rows. A Firestore trigger change does not replay writes made during the gap.
4. With separate controlled-send approval, use a single template-based smoke test and a single inline admin marketing
   test at a controlled inbox. Match operator-visible provider receipts, one copy of each message, sender and reply-to,
   HTML/text, unsubscribe headers, Firestore terminal state and marketing tracking. After both canaries and the first
   monitoring observations pass, resume approved campaign operations. Check outbox age and accepted/error signals for
   24 hours including a normal send window. A duplicate, payload mismatch, sustained backlog or missing
   telemetry halts rollout. Capture sanitized evidence keyed to the deployed commit and follow the retirement procedure
   after a successful observation window.

### Retire the parked extension

1. Review the full 24-hour observation window, including a normal send window, against queue age, processing leases,
   SMTP outcomes, runtime errors and both heartbeats. Review failures and reconcile uncertain SMTP outcomes before
   retiring the legacy rollback path. Verify that `configuration/mailDelivery` records native ownership and the legacy trigger watches only
   the empty `mailExtensionParking` collection.
2. Coordinate retirement with the source cleanup. Verify that the deployment checkout omits the extension declaration
   in `firebase.json`, its etag in `.firebaserc` and `extensions/firestore-send-email.env`. The next full Functions deploy
   must use a `main` commit that includes `processMailOutbox`.
3. After separate approval, [uninstall](https://firebase.google.com/docs/extensions/manage-installed-extensions#uninstall_an_extension_instance)
   just the `firestore-send-email` instance in `quantified-self-io`. Read back the instance, its Function and its Eventarc
   trigger to confirm removal. Verify native ownership, the active `mail/{mailId}` trigger, the enabled
   `MAIL_OUTBOX_SMTP` binding and representative delivery evidence. Gen 2 uses the same Resend credential in its own
   secret. Update and verify Gen 2 before any provider-side rotation. Inventory any leftover extension-owned resources
   and obtain separate approval for their removal.
4. After confirming removal, preview `node tools/email-monitoring/cli.mjs --project=quantified-self-io`. Apply the Gen 2
   bundle only with separately approved monitoring authority. Reuse the existing direct Alerts channel and read back
   the dashboard, twelve log metrics and seven enabled policies. Verify the Gen 2 runtime condition was retained and
   that SMTP outcomes, queue age and both heartbeats are still covered.

Complete retirement before the March 31, 2027
[Extensions management sunset](https://firebase.google.com/docs/extensions/faq-and-troubleshooting).

### Handoff reconciliation and rollback

Review the exact UTC window and save a private batch of at most 25 candidate revisions outside all checkouts. Each JSON
array element has `id`, `seconds` and `nanoseconds` from the observed Firestore update revision. The script previews by
default and reports aggregate counts. It signals unexpired mail that is still in its reviewed revision and meets one
of these conditions:

- A first attempt is pending with no send evidence, or the legacy record has no delivery metadata.
- A native `PROCESSING` claim has expired and the provider-start checkpoint is absent or the worker recorded a DNS
  failure before opening the SMTP socket. The transaction clears that claim and restores `PENDING` for a first attempt
  or `RETRY` when the record already has earlier attempts.

The write preserves the original document ID, recipients, ownership, expiry and attempt count. An unexpired lease,
changed revision or uncertain provider outcome is ineligible. A later interruption outside the handoff should get a
separately reviewed window. Use the staging example above for the rehearsal. Production uses the command below and
requires `--apply --confirm-project=quantified-self-io` plus separate write/send approval for any write.

```bash
node functions/lib/functions/src/scripts/reconcile-mail-handoff.js \
  --project=quantified-self-io --owner=native --file="$MAIL_HANDOFF_FILE" \
  --from="$MAIL_HANDOFF_START" --until="$MAIL_HANDOFF_END"
```

To roll back while the extension is parked, set `owner: "paused"`, record the rollback window, and wait through the
verified native timeout and reconcile active/ambiguous attempts against the provider. Keep routing paused if an
attempt that the legacy sender could retry remains unresolved. Restore the legacy trigger to `mail`, verify the exact
filter and legacy activity, and set `owner: "extension"`. Dry-run the rollback window with `--owner=extension` and
signal only reviewed, confirmed unsent revisions. Verify results before resuming campaigns.

Use the source commit for the last verified native revision when rolling back after uninstall.

1. If rollback requires pausing delivery, record the UTC pause boundary and set `owner: "paused"` with approval. Wait
   through the verified worker timeout for admitted invocations to drain. Inventory queued mail and outstanding native
   `PROCESSING` claims, including claims written before the pause. Recheck each lease and reconcile provider receipts.
   Record each candidate's current Firestore `updateTime` after the drain. A claim with an active lease remains ineligible.
2. With deployment approval, redeploy only `processMailOutbox` from the last verified source commit using
   `npm run firebase -- deploy --only functions:processMailOutbox --project quantified-self-io`. Verify the trigger and
   secret binding. Preserve `nativeSince` if ownership stayed native. If it was paused, restore `owner: "native"` with a
   fresh server timestamp after approval and record the reactivation boundary. Read back ownership and `nativeSince`.
3. Preview recovery with `--owner=native` and private batches pinned to those observed revisions. Use the pause window
   for revisions updated within it. Review a separate UTC window for pre-pause claims and any other eligible revisions
   outside that interval. `--from` is inclusive and `--until` is exclusive. Bracket each candidate's recorded
   `updateTime`, including when the candidate was last updated before the pause and its lease expired during the pause.
4. Signal only approved revisions proven unsent. Leave terminal mail, active leases, and uncertain SMTP outcomes out of
   recovery. Verify recovered delivery states before resuming campaigns. Live mutations require explicit approval.

## Firebase Authentication templates

Keep magic-link and password-reset delivery in Firebase Authentication. This preserves Firebase's one-time action-code handling, expiry, abuse protections, and existing client SDK flow.

### Timestamp preservation rule

Firebase recommends retaining the timestamp in both the email-link subject and body so repeated sign-in messages do not collapse into one thread and hide the newest link. See [Firebase email-link guidance](https://firebase.google.com/docs/auth/web/email-link-auth#default_email_template_for_link_sign-in).

In the approved copy below, `⟦CURRENT FIREBASE TIMESTAMP TOKEN⟧` is an editorial marker, **not literal text to paste**. Before making any edit, copy the timestamp token or timestamp fragment from the currently active Firebase email-link subject and body. Replace both editorial markers with that exact Firebase value. Do not invent a placeholder: Firebase's publicly documented account-email placeholders do not identify a general timestamp placeholder.

If the console renders a timestamp but does not expose a reusable token, do not save the customized magic-link template until a Firebase preview or controlled send proves that a fresh timestamp remains in both the subject and body. Missing or static timestamps block rollout.

### Email-link sign-in

Subject:

```text
Sign in to Quantified Self — ⟦CURRENT FIREBASE TIMESTAMP TOKEN⟧
```

HTML body:

```html
<p>Use the link below to sign in to Quantified Self.</p>
<p><a href="%LINK%">Sign in to Quantified Self</a></p>
<p>This is a one-time sign-in link. Do not forward or share it.</p>
<p>If you did not request this email, you can safely ignore it.</p>
<p>Requested: ⟦CURRENT FIREBASE TIMESTAMP TOKEN⟧</p>
```

The `%LINK%` placeholder must remain exactly as shown.

### Password reset

Subject:

```text
Reset your Quantified Self password
```

HTML body:

```html
<p>We received a request to reset your Quantified Self password.</p>
<p><a href="%LINK%">Reset password</a></p>
<p>If you did not request a password reset, you can ignore this email and your password will remain unchanged.</p>
```

The `%LINK%` placeholder must remain exactly as shown.

### Firebase console procedure and release gate

1. Open Firebase Console → Security → Authentication → Templates.
2. Record the current email-link subject, body, timestamp token/fragment, action URL, sender, and Reply-To before editing.
3. Edit the email-link and password-reset copy using the approved text above. Preserve `%LINK%` and the existing email-link timestamp value exactly.
4. Set the public sender name to `Quantified Self`, sender address to `noreply@quantified-self.io`, and Reply-To to `support@quantified-self.io`.
5. Use **Customize domain** and complete the TXT/CNAME records Firebase provides. Follow [Firebase's custom Auth email domain procedure](https://firebase.google.com/docs/auth/email-custom-domain).
6. Wait until Firebase displays the green **Verification complete** state, then apply the custom domain.
7. Do not proceed with rollout unless a controlled email-link send shows a fresh timestamp in its subject and body, the newest link is visible, and the From/Reply-To headers are correct.

DNS and Firebase Console changes are manual production changes and must not be performed as part of a local implementation task.

## Manual rollout

All steps below require separate operational approval.

1. Confirm `dimitrios@quantified-self.io` receives external replies.
2. Apply and smoke-test the Firebase Authentication templates and verified sender domain as described above.
3. Seed only the refreshed Firestore templates and required partials. The default command selects the full refreshed transactional allowlist and cannot select `development_update` or any manual campaign:

   ```bash
   npm --prefix functions run seed-emails
   ```

   A narrower rollout can use a comma-separated allowlist:

   ```bash
   npm --prefix functions run seed-emails -- --templates=registration_welcome,welcome_email
   ```

4. Deploy only the functions whose email behavior changed:

   ```bash
   firebase deploy --only functions:sendRegistrationWelcomeEmail,functions:onSubscriptionUpdated,functions:checkSubscriptionNotifications,functions:previewAdminSubscriptionGift,functions:grantAdminSubscriptionGift,functions:deleteSelf
   ```

5. Queue all refreshed plan/trial variants to a controlled inbox:

   ```bash
   npm --prefix functions run test-emails -- controlled-inbox@example.com --project=quantified-self-io
   ```

6. Verify From, Reply-To, subject, plaintext alternative, links, 390px mobile layout, desktop layout, trial copy, complimentary gift copy, Free/Basic/Pro limits, grace dates, and device-sync conditions.

Do not deploy functions before the required Firestore templates and partials exist. Do not seed templates before reviewing the generated local previews.

## Help-page review

The in-app Help content covers magic-link troubleshooting, membership management, complimentary subscription-time gifts, marketing consent, and account deletion. Gift help explains that the plan, tax handling, and cancellation choice do not change and that the subscription page labels the gifted period as a complimentary extension.
