# Stripe billing

Repository-owned billing replaces the `firestore-stripe-payments` extension. The deployed `configuration/stripeBilling` document controls processor ownership and request admission; source deployment alone does not transfer ownership or reopen billing. This document is the architecture, test guide and operational source of truth. The email extension remains unchanged. Account erasure uses the existing native cleanup owner; the separate [Delete User Data retirement](delete-user-data-migration.md) is already part of `develop` and is not a Stripe cutover step.

## Runtime and ownership

For read-only first-payment, mature trial-conversion, and paid-retention analysis from existing Stripe
records, see [Paid growth measurement](paid-growth-measurement.md). Invoice/subscription status and
browser subscription events alone are not successful-payment evidence.

Functions use Node 22, Stripe Node `22.4.0`, API `2026-07-29.dahlia`. Native billing endpoints run in `europe-west3`, matching the old extension. Existing claims, renewal, gift and Auth cleanup functions retain their regions. Only the existing `onSubscriptionUpdated` path reconciles claims, grace periods and subscription emails; webhook processing does not write claims. Gifts keep the isolated admin key and absolute `trial_end` behavior. New Checkout subscriptions explicitly select classic billing mode to preserve gift eligibility; the pinned Stripe API otherwise defaults to flexible billing.

`configuration/stripeBilling` is server-owned. Its public fields are:

- `owner`: `extension` or `native`; absence means extension. Every native worker/dispatcher checks this.
- `requestsEnabled`: boolean, default false. Rules enforce checkout admission, including cached/old clients. The app reads it from the server and shows maintenance. Native portal also enforces it.
- `webhooksEnabled`: boolean, default false. Native ingress returns 503 until durable admission is enabled; it may collect events while processing remains extension-owned.
- `nativeSince`: Firestore Timestamp set at the handover. Native checkout ignores documents created before this boundary. This is a drain boundary, not permission for concurrent processors.

Deploying code does not activate these flags. Never enable native-owned checkout requests while the extension's checkout processor remains installed. Pausing requests permits already-admitted native work to drain. Changing owner to extension suspends native processing and retains outbox work.

## Contracts and trust

The browser continues creating `customers/{uid}/checkout_sessions/{id}` and waiting for `sessionId`, `url` or a safe `error: {code,message}`. Requests are immutable. Owners can read/delete their own records; deletion during processing prevents a result write from recreating the request. Parent customer records and all server results remain server-owned. Rules allow only registered, active prices and the configured trial length, matching mode, tax/promotions, own UID metadata and approved return URL shapes. Native processing independently fetches price/product and validates all policy, ownership and trial history. Only explicit local emulation permits loopback return URLs.

Customer IDs remain at `customers/{uid}.stripeId`. Existing trusted bindings and the verified-email linking callable are reused. Webhook metadata and browser-supplied customer IDs never establish ownership. More than one UID bound to the same customer fails closed. Creation is on demand, matching the former extension configuration.

Catalog stays at `products/{productId}/prices/{priceId}` and tax rates at `products/tax_rates/tax_rates/{id}`. `stripeBillingPrices/{id}` is a server-written, public Rules index: active, product, mode and trialDays. Freeze catalog changes during initial seeding/cutover. Trial days use the admin introductory policy below, falling back to trusted price metadata `trial_days`; histories with any subscription cannot claim a new trial. Trials, promotions and automatic tax remain supported; promotion entry is enabled in Checkout. Subscription checkout blocks existing nonterminal subscriptions.

Subscriptions remain at `customers/{uid}/subscriptions/{id}`. The projection includes product/price DocumentReferences, items, role, status, metadata, trial/cancellation dates and Timestamp period boundaries. New API item periods are translated into top-level minimum start / maximum end, consistent with renewal and gift calculations. App-owned fields are preserved. Product metadata supplies the extension-compatible role; the existing claim reconciler retains the same product-role authority. Invoice locations remain `subscriptions/{id}/invoices/{id}`; payment locations remain `customers/{uid}/payments/{id}` with amounts, status, metadata, receipt/refund information and Checkout prices/items. Subscription invoices use the newer `parent.subscription_details.subscription` relation. No mobile PaymentSheet or Eventarc event publishing is introduced.

`invoice.upcoming` is acknowledged without a projection or queued retrieval: Stripe's notification has no durable invoice ID, and upcoming amounts continue to come from the existing renewal callable. `invoice.deleted` concerns one-off drafts, outside the subscription-invoice projection. Reordered create/update events whose invoice is already missing also complete without a projection; other lookup failures remain retryable. These events therefore do not poison a bounded replay window. See Stripe's [event definitions](https://docs.stripe.com/api/events/types) and [invoice deletion constraints](https://docs.stripe.com/api/invoices/delete).

`createStripePortalLink` implements `{returnUrl} -> {url}` with Auth, production App Check, ownership and URL validation. The manifest uses this native name. After extension retirement only, deploy `ext-firestore-stripe-payments-createPortalLink` for cached clients. Firebase converts its endpoint ID into a dotted runtime target; the isolated loader and non-enumerable runtime alias preserve both discovery and invocation. Do not deploy this alias while the extension owns the old function.

## Checkout preparation and startup

`linkExistingStripeCustomer` loads directly through the isolated Function target loader. Its CORS and App Check policy lives in `shared/callable-policy.ts`; `utils.ts` re-exports the same policy for existing callers. This keeps activity/import utilities and the complete backend out of checkout's subscription-recovery startup. The handler, Auth/App Check checks, trusted binding/verified-email recovery, deletion guards, region, memory, scaling defaults and secret binding remain unchanged. The entrypoint check compares fresh isolated runtime metadata with full discovery and rejects heavy dependency regressions; the cold-import benchmark measures local module loading, not end-to-end production latency.

After maintenance admission and the recovery callable, each browser checkout attempt obtains fresh server subscription state. An offered trial uses one history query (at most 100 documents) for both trial eligibility and active/trialing detection. Any history, including an unknown status, suppresses another trial. If the page is full and contains no active/trialing subscription, a bounded active query checks beyond that page; it never assumes a truncated history is complete. Without an offered trial, only the bounded active query is needed. A failed required read stops checkout. Restored subscriptions short-circuit checkout, active subscriptions retain the management prompt, account changes abort preparation, and a stale-customer retry reads fresh state. No pricing-page snapshot is reused for admission. Pricing and connection-page trial offers use a separate one-document query for any subscription history, with the same status-independent eligibility policy; an unavailable read hides the offer. Stripe-side validation remains authoritative for concurrent changes and trial/customer policy.

Monitoring coverage is **unchanged**: this optimization changes imports and browser preparation reads, not native admission, queue lifecycle, retry budgets, processing outcomes or metric labels. Existing billing monitoring continues to cover the same workers and outcomes. Validate startup with `npm --prefix functions run entrypoint:check` and `npm --prefix functions run entrypoint:benchmark`; verify actual checkout latency separately after an explicitly authorized release. Minimum instances remain at their existing defaults.

### Billing entrypoint coverage

All native billing handlers, both portal names, customer linking, admin billing/gift handlers and the following supporting Functions have direct owner-module loaders. Runtime startup exports only the requested handler; Firebase deployment discovery still exports the complete inventory.

| Supporting Function | Owner module | Preserved runtime |
| --- | --- | --- |
| `restoreUserClaims` | `stripe/claims` | Gen 2 callable, europe-west2, default memory |
| `getUpcomingRenewalAmount` | `stripe/get-upcoming-renewal-amount` | Gen 2 callable, europe-west2, 512 MiB |
| `cleanupStripeCustomer` | `stripe/cleanup` | Gen 2 callable, europe-west2, default memory, 0–10 instances |
| `onSubscriptionUpdated` | `stripe/subscriptions` | Gen 2 Firestore write, europe-west3, 512 MiB, concurrency 5, retries enabled |
| `enforceSubscriptionLimits` | `schedule/enforce-subscription-limits` | Gen 2 daily schedule, europe-west2, 1 GiB, 540 seconds |
| `checkSubscriptionNotifications` | `schedule/notifications` | Gen 2 daily schedule, europe-west2, 512 MiB |
| `cleanupUserAccounts` | `users/cleanup` | Gen 1 Auth deletion, europe-west2, 1 GiB, 540 seconds, retries enabled |

Renewal and stale-customer callables use the same lightweight CORS/App Check policy as linking and claim restoration. Subscription updates and enforcement retain their existing provider lifecycle dependencies. Account cleanup retains its provider dependencies, OAuth grant revocation and marketing-recipient removal; the import check permits only the three required MCP/marketing implementation modules. Its existing 1 GiB allocation remains unchanged. Isolation removes full-backend discovery from these runtime imports; it does not make every owner module equally small or change handler execution.

Entrypoint verification compares each isolated handler's endpoint and trigger metadata with fresh full discovery, pins its runtime settings and secret names, and checks discovery and secret validation with inherited targets. The existing unit/emulator suites cover claims, grace periods, mail, provider enforcement and recursive account cleanup. Monitoring coverage is **unchanged**: this is import routing only, with no schedule, queue, retry, credential, claim-writer or deletion-policy changes. The app Help workflow is unchanged. These loaders take effect in production only after a separately authorized deployment of the affected targets.

## Admin introductory trial policy

**Admin → Billing policy** (`/admin/billing`) controls Pro introductory offers across monthly and yearly billing.
Available settings are **Off**, **7**, **14**, or **30 days**. The legacy Basic field stays fixed at its last value for compatibility with the policy and its audit history.
**Use price settings** preserves each active price's existing `trial_days` metadata; the initial absent policy
uses that behavior.

The public `configuration/billingTrials` document contains only `basicTrialDays`, `proTrialDays`, `revision`
and `updatedAt`. Null means use price settings; zero disables introductory trials. A single client Firestore
transaction updates it and creates the immutable `history/{revision}` entry with previous terms, actor UID
and server time. Rules enforce admin authorization (excluding impersonation), exact field/value allowlists,
revision increments, matching atomic history and immutable history. Ordinary accounts can get only the public
policy, never its audit history. This uses the existing admin CRUD boundary without a new callable, Stripe
credential, listener, schedule, queue or backend analytics event. Admins review the proposed terms before saving;
conflicting or unconfirmed saves require a refresh.

The same pure policy helper normalizes offers for Membership, Connections and live public pricing, and validates
checkout in the native worker. Stripe product metadata remains the plan-role authority, including when a price
has conflicting role metadata. No existing subscription, trial end, gift/complimentary extension, grace period,
price, promotion or tax setting is updated. Any subscription history still makes an introductory trial ineligible.
Pro trials continue to require a payment method; no-trial checkout omits `subscription_data.trial_period_days`.

Recurring requests include the displayed `trial_policy_revision`. Missing revisions mean zero for cached clients
before the first policy save. Rules, browser preflight and the worker reject stale revisions; the worker independently
checks the requested duration against the current policy and live Stripe history. Reservation, reuse and replacement
transactions recheck the revision of the worker's prepared request, closing the read-to-reservation race even if an
owner deletes and recreates the public request at the same path. That reservation is the acceptance boundary:
retries of an accepted operation retain frozen Stripe parameters and idempotency keys, including when an
admin later disables trials. Already-issued Checkout URLs keep their accepted terms until their normal expiry.
A durably recorded reuse of an existing Checkout follows the same recovery rule: a lost public-result commit
does not re-evaluate its accepted offer against a later trial policy. Each accepted request has an immutable reuse
receipt in the existing operations collection, so another tab's later selection cannot erase its acceptance.
The receipt pins the original operation, idempotency key and session; it cannot create a session, change the active
checkout or resume a superseded operation. Customer ownership, deletion and lease checks still apply, and
completed/expired sessions remain closed. Account cleanup recursively removes these receipts with the other
operations. This adds one Firestore document write per accepted reuse, with no new listener or Stripe call.
Older journals retain recovery through their latest recorded selection. A new stale selection cannot expire an
earlier offer, and a changed offer never silently becomes a paid checkout.

Public prerendered HTML deliberately omits exact introductory offers; the browser loads current terms after hydration.
Recurring prices/amounts remain prerendered. See [public pricing rendering](public-pricing-prerender.md). A policy read
failure cannot fall back to an old advertised trial or initiate payment. One public policy read is added per catalog
load and one per checkout preflight; the native worker reads it when preparing/reserving a new subscription offer.
There is no polling or change to recurring billing processing.

### Deployment and verification

This is code preparation, not approval to deploy or save a live policy. Deploy the updated checkout admission and
worker (`createStripeCheckoutSession`, `processStripeBillingTask`) before enabling the new Rules and frontend. Publish
Rules plus the updated app to the intended Hosting targets before using the Admin control. Leave the policy absent
until that rollout is complete; the defaults preserve existing offers. No Stripe metadata migration, secret, index,
claim change or new Function deployment is required. Public amount changes still require a Hosting rebuild, whereas
trial-policy changes take effect for new checkouts without another build. Existing open pages may show their previously
loaded terms until refresh; revision checks require review rather than charging under changed terms.

Local coverage exercises policy validation/defaults, independent durations, disabled and returning-member trials,
forged/stale Rules writes, atomic private audit, accepted-operation recovery, unchanged one-time checkout,
prerender hydration, confirmation and account-change races. The Stripe SDK/API remain pinned to the repository's
existing integration; automatic tax and its existing registrations are unaffected. Synthetic mocked Stripe responses
in the demo emulators verify outgoing parameters and durable behavior, not live Stripe payment processing.

## Payment methods for new Pro trials

New ordinary Pro trial Checkouts use Stripe `payment_method_collection: 'always'`. This collects a reusable payment method before the free trial starts, without charging the subscription during the trial. It does not restrict the customer to credit cards: eligible debit cards and other dynamically enabled Stripe payment methods remain available. It cannot guarantee that a later payment succeeds. See [Stripe Checkout trials](https://docs.stripe.com/payments/checkout/free-trials) and the [Checkout API](https://docs.stripe.com/api/checkout/sessions/create#create_checkout_session-payment_method_collection).

The worker determines Pro from the retrieved product's `metadata.firebaseRole ?? metadata.role`, and trial length from the current introductory trial policy, using the retrieved price only when that plan uses price settings. Browser/price role claims cannot choose the policy. An eligible, explicitly requested new Pro trial uses `always`. Non-trial checkout, one-time payments and existing subscriptions, trials and gifts retain their prior behavior. Promotions and automatic tax remain enabled; a discount does not waive payment-method collection on a new Pro trial.

The current app adds `checkout_terms_version: 'pro-trial-payment-method-v1'` to immutable requests after showing the updated offer. This is a client offer-version acknowledgement, not a new tracking event, policy consent checkbox, or authority to set Stripe parameters. Rules and native validation allow only that exact optional value. An older cached client remains readable/admissible but a new Pro trial fails safely with `checkout_terms_changed` before any Checkout operation is reserved or Session is created. It asks the member to refresh and review the new terms. The legacy browser `payment_method_collection: 'if_required'` field remains an accepted compatibility hint; the server alone chooses collection policy and never forwards the offer-version field to Stripe.

Frozen operation parameters and keys are never rewritten, including retries of pre-change no-card operations. Before a fresh request reuses an open session, the worker revalidates current price/product availability and subscription history, then compares the trial length and payment-method policy with the frozen offer. A different request cannot silently reuse a paid checkout for a trial, a different trial duration, a card-required trial for a legacy client, or an old no-card Pro trial for the updated app. Invalid or unacknowledged offers receive a safe eligibility/refresh error before changing the old session. A valid, newly selected different offer uses the durable replacement flow below; original frozen parameters and keys are never rewritten. Recovery of an already-saved operation never substitutes another request's session or overwrites a newer active reservation; that conflict requires review. Existing no-card trial subscriptions are not updated or charged by this change.

Public pricing, authenticated pricing/onboarding, provider offers, the pricing FAQ and Help explain the payment requirement. Price/currency and billing interval remain derived from the selected catalog price. Stripe Checkout confirms the final total (including tax/discounts) and first payment date before confirmation. The offer states automatic renewal and cancellation before trial end to avoid the first subscription payment. Starter remains available without a payment method.

### Verification and rollout

Before release, verify in an isolated Stripe sandbox/test mode: monthly and yearly Pro trial Checkout cannot complete without an eligible payment method; completion retains a reusable method and creates a settled zero-value trial invoice; first renewal succeeds using a test clock; cancellation before trial end prevents renewal; declines/authentication failures retain the existing recovery behavior; promotions (including 100% discounts), tax, returning members, gifts and existing no-card trials retain the intended terms. Run `seed`, `checkout trial subscription --trial` and `verify trial` with the local test driver for a synthetic Pro card-required trial. Add `--yearly` and use a different label to test the annual offer. New trial fixtures have test-clock customers so their first renewal and cancellation can be exercised without waiting a week. The driver identifies a retried trial from the immutable original request, checks required collection and a saved payment method, and requires the invoice to be paid with both amount due and amount paid equal to zero. A zero paid amount alone can indicate an unpaid invoice. Offline verifier tests reject those false positives; mocked tests do not substitute for actual Stripe test-mode evidence.

Separately inspect [Stripe's trial messaging settings](https://dashboard.stripe.com/settings/billing/automatic) and cancellation links before release. Stripe's [trial compliance guidance](https://docs.stripe.com/billing/subscriptions/trials/manage-trial-compliance) requires trial-end notification; hosted reminders must be enabled and verified by an authorized operator, or an existing compliant notification path verified. When enabled, Stripe sends reminders seven days before trial end (immediately for shorter trials); sandbox mode does not send these emails. This code does not enable email settings, add a mail sender, or establish that live reminders are configured. No new messaging permission is inferred.

Release is separate from this PR. Deploy the accepting Rules and native worker before the updated frontend; verify the new native version is serving before exposing the new offer. Old clients must receive the refresh message, not a different checkout promise. To roll back, pause requests first, reconcile outstanding frozen operations, and restore a mutually compatible frontend/Rules/worker set; never rewrite active trial terms or operation parameters. Keep the PR draft until actual test-mode evidence and the reminder/cancellation configuration review are recorded.

Monitoring coverage is **unchanged**: this uses the same admission trigger, private billing worker, outbox, leases, retries, generation checks and deletion fences. The existing source bundle covers checkout/processing/terminal/dispatch failures, actionable backlog and missing/unknown telemetry with fixed labels. Terms-version rejections are terminal safe business errors through that same path; investigate a release-related increase rather than retrying them or adding customer labels. Source definitions/tests are verified locally; production activation/readback remains tracked by #921. No MCP or Training contract, entitlement or provider action changes.

## Durable work

Private `stripeBillingAccounts/{uid}/operations/*` records freeze customer/checkout parameters and idempotency keys before POSTs. A customer-wide lease serializes checkout, portal, webhook projection and deletion. A single catalog lease serializes related product/price updates. Lease duration exceeds worker timeout; transactions verify the token. Every independent normal Stripe call rechecks deletion/ownership, and persistence rechecks inside its transaction.

Every new checkout reservation commits its operation and `activeCheckout` pointer together, including the first
checkout and a later selection after rejection, expiry or cancellation. The transaction verifies the expected previous
pointer, trusted customer binding, source request, lease, processor ownership and deletion guard. A lost commit reply
therefore resumes the same frozen parameters/key; it cannot leave the new operation pointing at its retired predecessor.
The same transaction marks a resolved predecessor `replacedBy`, retaining its frozen parameters and result. Delayed
retries of that rejected, expired or completed operation finish as superseded skips without creating failure records or
touching the successor. An unexplained pointer conflict without that marker still fails closed and requires review.

Lost customer replies are reconciled using operation metadata search, then the original key within 23 hours. Lost checkout replies retry identical parameters/key; after 23 hours they require a uniquely matching session in a bounded customer query. Incomplete/ambiguous reconciliation stops with `operation_uncertain`. Never delete a journal or mint a replacement operation to bypass this state. A definitive Stripe HTTP 400 content rejection is reconciled against the bounded customer session list. Only after confirming no matching session, the original journal is marked rejected. Its `activeCheckout` pointer remains an ordering fence: a later browser request may create a separate operation, but an older queued selection cannot revive. Network errors, 409 conflicts, idempotency errors and 5xx responses never authorize another operation. An open session is reused only for a fresh request with a matching current offer after catalog/history validation, as described above; a checkout with an unknown remote identity blocks replacement. A known open session can be replaced only through the journaled flow below. Recovery of a saved operation cannot substitute a newer operation or overwrite its active reservation. Every retrieved session must still belong to the current trusted customer binding, including a retained session from another request. A mismatch fails with `customer_conflict` before returning a URL or creating a replacement checkout.

`stripeBillingWebhook` verifies `rawBody` and `Stripe-Signature`, rejects Connect/mode mismatches, and writes a minimal event reference plus pending outbox state atomically before HTTP 200. Unsupported/unowned events are deliberately skipped. No raw payload is retained. A storage/admission failure returns 503. Each `stripeBillingJobs/{sha256}` receipt deduplicates the Stripe event ID. The private `processStripeBillingTask` retrieves current Stripe objects, validates customer identity, skips unchanged projections, and commits projections plus completion in one transaction. Reordered events therefore converge on current state.

The creation/generation trigger dispatches immediately. Recovery uses the established half-hour schedule and a bounded 50-row query on state/recoverAt. Cloud Tasks uses the existing provider policy: 20 attempts, 15-minute minimum / four-hour maximum backoff, four doublings. Missing task reservations are verified with `getTask` before a new generation. Enqueue failures, task-lookup failures and reservation rotations share a bounded recovery budget; failed dispatches persist `dispatchRetryAt` with provider-policy backoff before acknowledgement. Duplicate trigger deliveries respect that backoff, and recovery excludes it from actionable backlog age. Application attempts count durable worker claims, survive transport replacement, and do not inherit transport retries caused by contention. Terminal failures retain the job and a safe `failed_jobs/stripe_billing_{id}` record; terminal checkout dispatch also writes a safe request error in that transaction. No raw provider error enters logs or client documents. Completed/skipped receipts for active accounts expire after 30 days through the declared TTL. Failed jobs require operator review; their operational failure records have a 30-day fallback expiry.

Expected worker contention (`billing_busy`) commits a successor generation in the same outbox before acknowledging the task. Its scheduled time is 5–10 seconds later, with stable jitter to spread simultaneous customer/catalog events; existing later provider or dispatch backoff is preserved. The generation trigger enqueues that successor, and bounded recovery covers an interrupted dispatch. Deferral preserves operation journals, idempotency keys and attempt/recovery counts, and clears only the deferring worker's claim. A duplicate of another active claim leaves its generation and recovery deadline intact. A failed deferral write still rejects the task so Cloud Tasks can retry; an ambiguous commit is safe because the old generation becomes a no-op. Account-deletion guards apply inside the deferral transaction, while deletion jobs remain eligible to finish cleanup. Normal contention resolves successfully without warning/error logs or failure counters; actual provider, persistence and dispatch failures retain their existing handling.

Auth cleanup and customer-document deletion call the same idempotent staging helper. It captures remote IDs before customer-root cleanup, sets a deletion fence, and queues deletion under the same customer lease. The outbox also retains those IDs: a late deletion event cannot lose its customer identity when the worker removes the private account journal. Completion checks every admitted identity atomically. Duplicate lifecycle events preserve pending/terminal retry budgets; exhausted deletion requires explicit replay, while a completed deletion can reopen for a newly discovered identity or later Auth cleanup. The existing Auth cleanup retains the customer root and retries if billing admission fails, while allowing unrelated cleanup stages to continue. Both event orderings work. A customer accepted during deletion is retained only in the private operation journal long enough to delete that exact remote customer. Recovery checks processor ownership and the lease before each Stripe call. Normal workers cannot recreate public data. Cleanup removes associated jobs, dead letters and operations recursively, including the deletion receipt after Auth deletion. It does not wait for TTL. Already-enqueued Cloud Tasks become harmless no-ops when their job disappears; Cloud Tasks drains them. Removing only a customer document retains a private deletion fence until reviewed, preventing automatic recreation while the Auth account still exists.

After confirmed remote customer deletion, cleanup cancels any surviving active/trialing subscription documents for an existing app account. This covers customer-root deletion that leaves descendants behind. The transaction checks the user-deletion guard, lease, processor ownership and replacement customer bindings; it updates existing subscription documents without recreating the customer root. Pages are bounded at 100 subscriptions and continue through the retained deletion job. The existing subscription trigger remains responsible for claims, grace periods and emails. Auth cleanup skips these public writes and removes the account tree through its existing cleanup path.

## Closing Basic to new sales

Starter signup stays free. New recurring checkout requires a trusted Stripe Pro product. Firestore Rules validate the
server-written product and price documents, and the worker independently checks the Stripe price and product before it
can create or return any subscription Checkout Session, including a retry or reused session. Product metadata determines
the entitlement. Each role field present on a price must agree with Pro. The request contract and one-time payment path
are unchanged. Until the migration, Basic subscriptions kept their existing terms and the portal supported paid Pro upgrades. A later Pro checkout can reconcile a retired reservation
when Stripe returns exactly one session with the original operation key and trusted customer. The worker keeps the old
session ID in the journal and follows the existing expiry or completed-subscription checks. Missing, ambiguous or
foreign results keep the reservation in place for review.

The Hosting release can hide Basic from the app before the live Stripe cutoff. Stripe portal destinations, payment
links, and already-issued sessions need to be handled during that cutoff. Track the work in
[#1099](https://github.com/jimmykane/quantified-self/issues/1099) as part of
[#1093](https://github.com/jimmykane/quantified-self/issues/1093).

After specific production approval, use the following order.

1. Confirm native ownership, the Basic/Pro price IDs, portal configurations used by both callable names and the
   hosted Help link, active payment links, in-flight jobs, and scheduled changes. Record the initial state. Review
   any previously accepted move into Basic without changing customer-selected terms during the inventory.
2. Pause new app billing requests through `configuration/stripeBilling.requestsEnabled`. Leave webhook processing
   enabled. Remove Basic portal switch destinations and deactivate Basic payment links. Retain the Pro destinations
   and existing cancellation, payment method and invoice controls. Verify the Basic-to-Pro option in the sandbox
   before applying the live configuration.
3. Drain already-admitted work. Match ambiguous responses to the original customer and operation key using the
   existing reconciliation procedure. Never clear a reservation or create a replacement solely because a provider
   reply was lost. Reconcile completed checkouts into the Basic inventory. Expire each open Checkout Session
   containing a retired Basic price, then archive only the Basic prices. Verify that outstanding URLs and previously
   opened portal sessions cannot complete a move into Basic. Preserve the products and billing history.
4. Confirm the approved checkout worker and Rules are live, or deploy them if pending. If the Hosting release is
   pending, deploy it after the worker and Rules. Read back the catalog projections and verify legacy Basic renewal
   and management, both Pro intervals, and the stale Basic denial. Restore approved admission, record the UTC cutoff
   and aggregate evidence on the issue, then hand off to stage 2. If the readback or reconciliation fails, keep the
   cutoff open and resolve the discrepancy before reopening the affected path.

For each approved production deployment still pending in step 4, use the corresponding command from the verified
release checkout.

```sh
npm run firebase -- deploy --only functions:processStripeBillingTask --project quantified-self-io
npm run firebase -- deploy --only firestore:rules --project quantified-self-io
npm run build-production
npm run firebase -- deploy --only hosting:production --project quantified-self-io
```

Monitoring coverage is **unchanged**. The cutover uses the existing billing job, lease, retry and dead-letter paths.
A worker rejection of a retired offer uses the existing safe invalid-request result and checkout/terminal counters.
Review actionable backlog and unexpected churn in these counters around cutoff. Source monitoring and production
activation evidence are tracked separately in [#921](https://github.com/jimmykane/quantified-self/issues/921).

## Complimentary Pro migration

[#1095](https://github.com/jimmykane/quantified-self/issues/1095) moved verified active and trialing Basic members
to complimentary Pro after the Stripe sales cutoff. The following procedure records how the migration was performed. Include supported gifts and scheduled cancellations.
Review past-due accounts after their existing payment retries. Exclude canceled or expired Basic history.
Existing paid Pro subscriptions keep their terms.

The owner-readable expiry is stored in `users/{uid}/system/status` as `complimentaryProUntil` (UTC milliseconds).
The private operation journal under `users/{uid}/billingMigrations/basicToPro` records the original subscription,
grant deadline and cancellation progress. It contains no card or invoice payloads. Normal access checks evaluate
the expiry at read time. The old Basic cancellation skips ordinary cancellation mail and grace. A later paid Pro
subscription uses normal billing and renewal behavior. While complimentary Pro is active, Assistant provides the
normal Pro allowance in a UTC calendar-month window ending no later than the grant. After the
[monthly Pro allowance activation](assistant.md#monthly-pro-allowance-activation), the 200-request monthly balance is
shared with paid Pro if the member changes entitlement during the month. Stripe renewal dates do not renew Assistant usage.

Before the pilot, verify the deployed Functions and Hosting support the grant, including claims reconciliation,
Assistant allowances, connected services and expiry. Build Functions from the reviewed checkout. Use a private
JSON array of reviewed Firebase UIDs outside the repository. Each output row corresponds to its position in that
array. Dry-run is the default.

```sh
node tools/stripe-billing/retire-basic.mjs --project=quantified-self-io --stripe-account=acct_APPROVED --accounts=/absolute/private/accounts.json
```

Set `STRIPE_BILLING_KEY` explicitly using the operator credential for the intended Stripe account. It needs the
read permissions for the migration preflight and Subscription write permission only for execution. For the
isolated sandbox use `--local --project=demo-stripe-billing` with the documented external test profile. The
repeatable synthetic rehearsal runs with the existing billing emulator launcher from the migration release that still supports active Basic fixtures.

```sh
npm run billing:local -- exec 'node tools/stripe-billing/test-basic-retirement.mjs'
```

After separate production pilot approval, add `--execute --confirm-project=quantified-self-io` to the reviewed
command and scope it to the approved account list. The operation reads back the committed grant before ending
Basic with proration and final invoicing disabled. It stops on the first unexpected account or ambiguous
billing outcome. Review Stripe and the private journal before rerunning the same list. A retry uses the original
expiry and subscription, and an already verified cancellation is a no-op. Confirm the final cohort, grant
expiries, Stripe cancellations, zero new invoices or charges, and projected roles before expanding the pilot.

### Migration email draft

**Subject** · Your complimentary Pro access

Your Basic membership has moved to Pro. You have full Pro access until **[date and time UTC]**, including your
remaining Basic time plus three complimentary calendar months. We ended Basic billing. There is no charge for the
move, and complimentary Pro does not renew automatically. When it ends, your account returns to free Starter.
You can choose to buy Pro in Membership.

Review the notice and member-specific dates before approving delivery.

## Retired Basic records

Starter and Pro are the live tiers. Existing complimentary Pro grants and grace periods retain their recorded end dates. During an existing Basic grace period, Assistant uses the last paid period and its remaining allowance. Once grace ends, Starter limits apply unless another entitlement is active.

For a past Basic membership, use the Stripe customer linked under `customers/{uid}` to find the original subscription and invoices. Members can use the hosted Stripe billing portal with their billing email. For a migrated account, compare `users/{uid}/billingMigrations/basicToPro` with `users/{uid}/system/status` to confirm the migration outcome and grant expiry. Retain the original subscription, gift audit, and historical dashboard records. Late Basic events can update billing history. Effective access comes from current Pro billing, an active grant, or an existing grace period.

## Existing subscription policy

Only active or trialing Pro subscriptions provide a paid claim. `past_due` enters the existing 30-day grace path, so payment recovery does not masquerade as an active subscription. A recovered active subscription clears grace; terminal cancellation retains the existing cleanup/notification behavior. Stripe's live retry schedule remains an independently verified account setting.

Admin gifts retain the existing 1–12 UTC calendar month validation, month-end clamping and Stripe trial limit. They preserve prices, tax and scheduled cancellation; ordinary period-end cancellation also accepts Stripe’s derived `cancel_at` when it equals the item period end. Unsupported schedules, custom fixed cancellation timestamps, pending updates and flexible billing fail closed. Their own persisted operation and idempotency key remain unchanged. Renewal calculation continues using `discounts[]` and item period ends under the pinned API.

## Credentials

Production has independent Secret Manager bindings:

| Credential | Consumers | Required access |
| --- | --- | --- |
| `STRIPE_BILLING_KEY` | native portal, compatibility portal, private worker, `processInactiveAccounts` and `continueInactiveAccounts` | Customers and Checkout Sessions write; Billing Portal sessions write; Products, Prices, Subscriptions, Subscription Schedules, Invoices, PaymentIntents, Charges and Tax Rates read. Validate restricted-key resource grouping in Stripe test mode. Retention adds Subscription Schedules read; verify permission before activation. |
| `STRIPE_BILLING_WEBHOOK_SECRET` | ingress only | Endpoint signing secret; not an API credential |
| `STRIPE_SECRET_KEY` | existing claims/linking/renewal paths | Existing policy unchanged |
| `STRIPE_ADMIN_BILLING_KEY` | gift preview/grant only | Existing Subscription read/write restriction unchanged |

Use a dedicated operator credential for Events read when running event-window reconciliation; runtime processing does not need Events access. No extension credential is reused as a production native key. See [secret management](function-secret-management.md). Never print values, put them in commands/PRs or export Secret Manager versions for a cutover inventory.

## Changing an unfinished checkout

Selecting the same current price, mode, trial length and payment-method policy reuses its open Stripe session and
records that request's Firestore creation time in the existing operation's `selection` field. Retrying that request
retains the selection; older queued requests cannot undo it, even after the session expires.
Selecting a different valid offer reserves a new operation under the customer lease before external work. In one
transaction it records the prior operation/session, marks the old operation `replacedBy`, moves `activeCheckout`, and
sets the new request's server-owned `status: updating`. Request creation times prevent older queued selections from
undoing newer ones. Account ownership, deletion fences and the active reservation are checked inside that transaction.
Existing journal parameters, result identities and idempotency keys are retained.

The worker retrieves the exact prior session, verifies its customer, and expires it using a key derived from the saved
replacement operation. It reads Stripe again after either success or error. Only confirmed `expired` permits a new
Checkout POST with the replacement's frozen parameters/key; an ambiguous result remains retryable with the same
journal. Lost creation responses retain normal same-key reconciliation. An already completed checkout stops the
switch and durably closes the unused replacement reservation, restoring the known predecessor without changing
its frozen terms or losing the latest selection time. For an earlier completed subscription, current Stripe subscription
state permits another subscription checkout only after that subscription has ended; a one-time purchase remains allowed.
An old replaced operation cannot expire or overwrite its successor. If reuse was recorded but its public result was
not committed, retry stays bound to that session. Completion or expiry returns `checkout_completed` or
`checkout_expired`; it never creates another session for the same selection. The member must explicitly choose again
after expiry.

The frontend shows **Updating your checkout…** while the server transitions the session. A completed subscription
checkout triggers the existing subscription recovery path; a superseded selection asks the member to use their latest
choice. Expiry asks the member to choose again. These expected outcomes finish as `skipped`, without terminal-failure
records or failure counters. Actual
expiry/retrieval/create failures retain bounded provider retries, failure counters and operator replay. Never erase an
operation to unblock switching. Replay must retain all predecessor references and keys.

Monitoring coverage is **unchanged**: this uses the existing billing worker, outbox, customer lease, dispatch/recovery
budgets and admission/processing/terminal/backlog/missing-telemetry policies. Successful switching counts only after
committed processing; expected completed/expired/superseded requests count as skips. No queue, index, secret binding, Function
entrypoint, MCP or Training surface is added. Release requires the existing worker `processStripeBillingTask` and the
frontend; the current Rules already reject client-supplied status/result fields. Local implementation authorizes no deploy.

Emulator regressions cover switching Pro billing intervals, retired Basic checkout, one-time payments, same-offer reuse, concurrent tabs,
late retries, lost reservation/expiry/create replies, completed-session races, invalid offers, returning canceled subscriptions,
retry exhaustion and account deletion. To verify the real Stripe expiry contract without charging anything, run
`node tools/stripe-billing/test-mode.mjs switch-checkout FRESH_LABEL` after `seed` in the existing local sandbox. The
command creates synthetic test-mode sessions, confirms that each replaced link is expired and exactly one remains
open, and verifies that no subscription or PaymentIntent was created. It does not replace hosted payment/lifecycle tests.

## Local test environment

This existing payment sandbox was exercised with real Stripe test-mode Checkout and lifecycle flows in
[PR #922](https://github.com/jimmykane/quantified-self/pull/922). Reuse this setup for billing changes. The Firebase
emulators and Stripe test account are separate parts of it: a connector showing only live mode does not mean the
local test account is unavailable. Before creating another sandbox, check the private per-user credential file
`~/.config/quantified-self/stripe-billing-test.env`, then the previous billing worktree's ignored credential file,
fixture journal and preserved generated runtime. Select that existing external file with `QS_BILLING_TEST_SECRETS_FILE` if needed;
never print or commit its contents. Worktree cleanup can remove ignored files; preserve
needed test credentials and synthetic evidence privately before archiving. Revalidate credentials, account and test
configuration for each run; the historical results do not verify a new change.

Billing ports are Auth 9191, Firestore 8181, Functions 5101 and Storage 9291, all loopback. This avoids sharing the normal development emulators.

Normal `npm start` is a hybrid development environment and is **not** a billing sandbox. Use Node 22 and the dedicated configuration below. The launcher rejects live keys, uses only `demo-stripe-billing`, scrubs inherited cloud credentials and overrides well-known ADC with an inert local-only credential, and directs Auth, Firestore, Functions, Storage and task dispatch to loopback. The frontend disables hosted App Check, Analytics, Performance and Remote Config for this project and connects both full and Lite Firestore SDKs locally.

Store these two entries in permission-600 `~/.config/quantified-self/billing-test.env` outside the worktree:

```dotenv
STRIPE_BILLING_KEY=sk_test_REPLACE_LOCALLY
STRIPE_BILLING_WEBHOOK_SECRET=whsec_REPLACE_LOCALLY
```

The webhook secret comes from the local Stripe CLI listener using the same test account/key, not a production endpoint. The launcher maps that single test API key to the three backend API binding names **only inside this local runtime**. It writes a permission-600 `.secret.local` in a dedicated temporary runtime outside repository test discovery, never writes credentials into the checkout, and exports only billing-related Functions. Its local-only Auth cleanup exercises billing deletion and recursive user/customer erasure; the broader native account cleanup has its own unit and emulator suites. Mail is written to the emulator but never sent: the email extension is not started. No real users, cards or production exports belong in fixtures.

```sh
npm --prefix functions run build
npm run billing:local -- start
# Separate terminals, with the Stripe CLI installed:
npm run billing:local -- listen
npm run billing:app -- --host 127.0.0.1
```

The demo browser uses Firestore long polling so WebKit receives emulator snapshots promptly.

The long-running local stack exports/imports only its synthetic demo data under ignored `.local/stripe-billing/emulator-state` across restarts, retaining operation journals. Temporary runtime files and local test credentials are never deployed.

`STRIPE_CLI=/absolute/path/to/stripe` may select a locally installed CLI. Listener output is filtered so signing secrets are not echoed. Use Stripe test products/prices and synthetic emulator users. Seed server-owned catalog with the operator tool below. Set the emulator control to native, requests/webhooks enabled and a nativeSince Timestamp before the test requests. Local Cloud Tasks dispatch is HTTP-only to the Functions emulator; delayed retries are driven by the explicit local recovery command. Future local work remains undispatched in the outbox, with recovery eligible at its scheduled time (or a later retained dispatch backoff). Deferring delivery does not create a task reservation, add a lease-length delay, or consume the missing-task recovery budget. Once due, local recovery delivers the same generation. It never calls a cloud queue.

```sh
node tools/stripe-billing/operate.mjs --local --project=demo-stripe-billing --catalog
node tools/stripe-billing/operate.mjs --local --project=demo-stripe-billing --catalog --execute --confirm-project=demo-stripe-billing
node tools/stripe-billing/operate.mjs --local --project=demo-stripe-billing --recover --execute --confirm-project=demo-stripe-billing
```

The optional `test-mode.mjs` driver creates only synthetic test products/users, writes authenticated checkout requests through Rules, and records local evidence in ignored `.local/stripe-billing/fixtures.json`. Its hosted Checkout return URLs use port 4210. Complete payment with Stripe's documented test card, then verify provider state, projections, claims and emulator mail. Enable test Tax first; any real head-office details stay in Stripe. Test clocks exercise renewal, plan changes, payment failure/recovery, gifts, cancellation and deletion:

```sh
node tools/stripe-billing/test-mode.mjs seed
node tools/stripe-billing/test-mode.mjs checkout first
# Complete the URL in the ignored fixture file, using test card 4242 4242 4242 4242.
node tools/stripe-billing/test-mode.mjs verify first
node tools/stripe-billing/test-mode.mjs policy first
node tools/stripe-billing/test-mode.mjs checkout trial subscription --trial
node tools/stripe-billing/test-mode.mjs checkout trial-yearly subscription --trial --yearly
node tools/stripe-billing/test-mode.mjs checkout once payment
node tools/stripe-billing/test-mode.mjs lifecycle
node tools/stripe-billing/test-mode.mjs sales-cutoff FRESH_LABEL
```

Catalog seeding is bounded to 100 prices and refuses a partial seed. The launcher also supports `exec '<local test command>'` for a bounded emulator run. Unit/emulator tests use injected Stripe mocks and no credentials; actual fake-payment validation separately uses Stripe test mode. Neither local task HTTP success nor offline tests establish production IAM/Cloud Tasks readiness.

## Replay and reconciliation

All operator commands default to dry run; writes require `--execute --confirm-project=<exact-project>`. Live commands require an explicit live project, no emulator variables and an appropriate live credential supplied securely through the environment. Running them in production requires separate authorization even when flags are present.

```sh
# Preview one failed native job; executing retains its operation keys/parameters.
node tools/stripe-billing/operate.mjs --project=PROJECT --job=JOB_SHA256
# Preview a Stripe event or bounded cutover window (within Stripe's 30-day retention).
node tools/stripe-billing/operate.mjs --project=PROJECT --event=evt_EVENT
node tools/stripe-billing/operate.mjs --project=PROJECT --since=ISO_START --until=ISO_END
```

A window exceeding 100 events fails before writes; narrow the window. Event replay reuses receipt deduplication and fetches current state. For an already failed receipt, explicitly replay its job after diagnosis; re-admitting the event does not silently reset failure budgets. Job replay advances task generation and resets retry/recovery budgets while preserving customer/checkout journals. Deleted-account jobs are ineligible. Replaying `operation_uncertain` does not authorize another Stripe POST beyond the original idempotency window: reconcile the provider identity first, with a reviewed recovery action.

## Monitoring

Definition/test coverage is implemented here; production activation and live readback are tracked in [#921](https://github.com/jimmykane/quantified-self/issues/921) in the Quantified Self IO project.

`tools/stripe-billing-monitoring` uses the shared owned-resource provisioning policy. It provides a dashboard and alerts for admission, processing, dispatch, terminal and checkout failures, actionable backlog age, unknown observations and missing recovery heartbeat, plus native HTTP failures. Webhook acceptance and committed processing have separate counters. Labels are fixed; no UID, email, event/job/customer ID, payload or raw error is extracted. The bounded recovery sample excludes future work, active leases and deleted accounts; a capped/unavailable sample cannot establish healthy zero. Expected contention and stale tasks do not increment application failure counters.

Monitoring coverage for the short contention retry is **unchanged**: it reuses the same outbox, dispatcher, bounded recovery and committed-processing counters. Pending successors remain covered by actionable backlog and missing/unknown recovery telemetry; a failed enqueue retains dispatch-failure and terminal-failure coverage. No new metric or alert is needed for normal lock contention or local transport deferral. Emulator regression coverage checks concurrent delivery, active claims, deferral-write failures, preserved provider backoff/idempotency, deletion guards, future local delivery/recovery and absence of contention error logs. Local verification does not deploy this behavior or establish production readiness.

```sh
node tools/stripe-billing-monitoring/cli.mjs --project=PROJECT
# Only after separate approval, using an existing verified direct email channel:
node tools/stripe-billing-monitoring/cli.mjs --project=PROJECT --notification-channel=projects/PROJECT/notificationChannels/CHANNEL --apply --confirm-project=PROJECT
```

Provisioning preserves unrelated resources and refuses unowned name collisions. Activate heartbeat alerts only at native ownership, then verify an initial heartbeat and exact service/queue filters. Alert delivery must not depend on the monitored email extension. Defaults are three failures per hour (one terminal failure), one-hour actionable backlog and two-hour missing heartbeat; tune with observed traffic. Keep local definition coverage separate from live activation/readback evidence.

## Production cutover and recovery

This is a manual release procedure; opening/merging the PR does not authorize it. Keep the PR draft until the required real Stripe test-mode matrix passes. The legacy instance targeted by this procedure is `firestore-stripe-payments` (`invertase/firestore-stripe-payments@0.3.12`), with six old Node 20 Gen 1 functions. Leave the email extension and native account-cleanup ownership unchanged. Existing subscriptions continue billing at Stripe during the agreed brief checkout/portal pause.

1. **Prepare.** Capture a value-free inventory of the actual live Stripe webhook endpoint/events/version, installed extension instance, function regions/runtime, service accounts, exact deploy targets, existing customer bindings and outstanding checkout outcomes. Verify independent native secrets and restricted-key permissions, Firestore composite index and receipt TTL, named task queue permissions (enqueue and task get), private task invoker/OIDC identity, service account token creation and Eventarc delivery. Preview monitoring and select a verified independent channel. Freeze catalog changes, preview/execute catalog Rules-index seeding under separate approval, and verify all active prices/trials. Save prior control/routing/IAM settings without credentials. Required webhook families are subscription, checkout completion/async payment, invoice, PaymentIntent, charge refund, product, price, tax rate and customer deletion. Native ingress accepts snapshot events on the account; do not configure Connect or thin events.
2. **Deploy dormant replacements.** Initialize control with owner extension, requestsEnabled true, webhooksEnabled false and no nativeSince. Deploy the new ordinary endpoints, changed Auth cleanup, and existing claims/gift callers listed below. The claims callers must receive the customer-deletion fence; both gift callables must receive the period-end cancellation compatibility change. Deploy the frontend and Rules only after catalog-index preparation. Keep the legacy portal compatibility target out of this deployment. The native portal deliberately reports maintenance while extension owns billing; schedule the frontend switch for the agreed pause. Deploy indexes/TTL and inspect readiness, not merely the deploy exit code.
3. **Pause requests.** Set requestsEnabled false and confirm Rules reject an old cached client's checkout create. Pause the old portal through separately approved endpoint IAM/routing, because the installed extension cannot read the native admission flag. Capture prior invocation permissions for rollback. Drain old checkout triggers and all outstanding request documents; resolve every ambiguous Stripe outcome. Do not transfer ownership with an unresolved checkout operation. Existing open Checkout Sessions need explicit reconciliation/expiry policy before resuming another request.
4. **Transfer processing.** Enable durable native webhook admission and route the intended Stripe event families to the new signed ingress. Stop old webhook routing and drain its in-flight executions before setting owner native plus nativeSince to the handover timestamp. No new checkout is admitted. Dispatch/recover the retained native backlog and verify fresh subscription/invoice/payment projection, claims and mail outbox synchronization. Processing convergence and deduplication must pass before retirement.
5. **Retire only Stripe.** With separate explicit approval naming this instance, uninstall only `firestore-stripe-payments`; preserve all billing documents. Remove that instance's declaration/configuration from the deployment configuration as a reviewed cutover change so a later deploy cannot recreate it. Do not remove any other extension or alter native account-cleanup ownership. Then deploy the old-name portal compatibility endpoint and verify the cached callable contract. Verify the old customer/checkout/webhook/deletion functions are gone before reopening requests.
6. **Reconcile/reopen.** Dry-run the exact cutover event window, execute deduplicated replay, inspect mappings and latest subscription periods/status/roles, exercise portal and a controlled separately authorized live smoke if required, and read back queue/IAM/monitoring health. Confirm welcome/cancel/gift paths still use the existing deterministic email logic. Only then set requestsEnabled true. Record SHA, deployment targets, timestamps, operator and evidence without private data.
7. **Recover.** Before extension retirement, pause requests, stop native processing, restore prior webhook routing and old portal permissions, and reconcile outstanding native operations before extension admission resumes. Afterwards keep requests paused and queued work retained; restore the tested native build or roll forward. Never erase an uncertain operation to force a retry and never depend on reinstalling Node 20. Do not purge event receipts, customers or subscription documents as a rollback.

Initial dormant deployment targets (review against the actual manifest; never use a broad Functions deploy during the overlap):

```sh
firebase deploy --project=PROJECT --only functions:createStripeCheckoutSession,functions:createStripePortalLink,functions:stripeBillingWebhook,functions:dispatchStripeBillingJob,functions:recoverStripeBillingJobs,functions:processStripeBillingTask,functions:deleteStripeCustomerOnDocumentDeleted,functions:cleanupUserAccounts,functions:restoreUserClaims,functions:linkExistingStripeCustomer,functions:onSubscriptionUpdated,functions:enforceSubscriptionLimits,functions:previewAdminSubscriptionGift,functions:grantAdminSubscriptionGift
# AFTER the exact Stripe extension instance is uninstalled:
firebase deploy --project=PROJECT --only functions:ext-firestore-stripe-payments-createPortalLink
```

Before retirement, inspect the extension's two Secret Manager entries, `firestore-stripe-payments-STRIPE_API_KEY` and `firestore-stripe-payments-STRIPE_WEBHOOK_SECRET`, without accessing their values. The `firebase-extensions-managed` label makes uninstall permanently delete those secrets. Preserve them by removing only that label before uninstall, retaining other labels and enabled versions. Native endpoints must already bind the independent `STRIPE_BILLING_KEY` and `STRIPE_BILLING_WEBHOOK_SECRET`; the admin gift key stays isolated. Retaining legacy credentials does not reactivate the disabled legacy webhook. Any later credential deletion or revocation requires its own explicit approval.

An authorized immediate uninstall uses `firebase ext:uninstall firestore-stripe-payments --project=PROJECT --immediate`; without `--immediate`, the CLI only changes local configuration until an extension deployment. Verify the exact instance and all six old Functions are absent before deploying the compatibility endpoint. Compare billing document identities and customer bindings, other extension configuration, unrelated Function revisions, Rules, Hosting, monitoring and secret versions before/after. Preserve private inventories outside the repository; record only aggregate verification results here.

## Verification and release evidence

Required coverage: first/returning checkout; recurring/one-time payments; trials/promotions/tax; portal and legacy alias; renewals/failures/cancellations/upgrades/downgrades; grace periods/emails/gifts; duplicates/reordering; concurrent creation; ambiguous replies; dispatch failure/exhaustion/replay; deletion during creation/checkout/projection/retry; forged Rules writes; maintenance. Keep the actual test-mode evidence and any remaining cases in the PR, not inferred from mocked tests.

Run affected frontend, Functions, Rules and registered emulator tests, billing tools/monitoring, suite/CI registration checks, frontend/backend builds, secret bindings, isolated entrypoints and the cold-import benchmark. Distinguish local and Stripe test-mode verification from separately authorized production actions and their live readback evidence.

### Production retirement checkpoint — 2026-10-24

The repository owner explicitly authorized retiring only the Stripe extension and deploying its portal compatibility endpoint while keeping requests paused. The Functions source deployed for this checkpoint was commit `8decc29edf7511404df670986748b42dce234d38`; this retirement changes deployment configuration and this runbook, not the handler implementation.

- `firestore-stripe-payments` and all six of its Node 20 Gen 1 Functions were removed. The email extension and the other 188 Functions retained their prior configuration/revisions.
- Only `ext-firestore-stripe-payments-createPortalLink` was then deployed, as a Node 22 Gen 2 callable in `europe-west3`. Its dotted runtime target resolved correctly and its sole secret binding is `STRIPE_BILLING_KEY`. Live preflight returned HTTP 204 for the production origin, and an unauthenticated callable request returned HTTP 401 with `UNAUTHENTICATED` and no portal URL. No production portal session was created.
- Before/after inventories matched for all 1,655 billing documents, including all 394 customer bindings. Legacy and native secret versions were preserved; only the legacy secrets' extension auto-deletion labels were removed. Rules, Hosting, monitoring policies and the billing control document were unchanged. The native task queue remained running, empty and without public worker invocation access.
- `owner=native`, `requestsEnabled=false`, and `webhooksEnabled=true` remained in force. The native Stripe destination is enabled; the old Stripe destination remains disabled. Prior to retirement, genuine Stripe `product.updated` deliveries returned HTTP 200, completed on their first processing attempts, and synchronized both addition and removal of temporary product metadata.
- Verification passed: 27 focused unit checks; one focused Auth/Firestore emulator portal-contract/maintenance test using synthetic Stripe responses; the Functions build and deployment-source safety check; secret bindings for 74 endpoints; entrypoint checks for 188 exports and 107 isolated targets; and the cold-import benchmark across 108 scenarios with five samples each. The compatibility target's median import was approximately 129 ms. Monitoring coverage is unchanged because the native worker, queue and telemetry paths are unchanged.

This checkpoint does not reopen checkout or portal. Complete the reconciliation/reopening step under separate explicit authorization. Private inventories and operational logs are retained outside source control; this document contains only the scope and aggregate verification results.
