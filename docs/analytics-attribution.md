# Analytics collection and attribution

## Collection boundary

The Analytics provider in `src/app/app.module.ts` initializes the Firebase Analytics SDK through
`initializeProductionAnalytics` in `src/app/helpers/analytics-runtime.helper.ts`.
Initialization requires all of the following:

- a browser runtime;
- a production build with both `beta` and `localhost` false;
- the exact HTTPS origin `https://quantified-self.io`, including the default port.

Local, LAN, beta, preview, Firebase hosting aliases, and prerender runtimes receive a null Analytics provider.
This blocks automatic first page views as well as custom events and screen/user tracking. A production bundle
served on localhost is also excluded. `forceAnalyticsCollection` cannot override this initialization boundary.
This does not change Authentication, Firestore, Performance, provider connections, or production consent behavior.

Keep the production hostname and stream filters in analytical reports even after deployment: older mixed-property
data remains, and client-side code cannot prevent another integration from sending to the same property.

## Guest comparison and search follow-up

On `/tools/compare`, `tool_compare_sample` records `stage=open` when a guest expands the sample and
`stage=rendered` when the deferred example mounts. A failed component import cannot emit the second stage.
This tracks the example appearing, without checking every chart or how long the visitor reads it.
The direct homepage link emits `tool_compare_entry` with `interaction_source=home_comparison`.
These events use the existing collection boundary. They add no file names, workout content or identity fields.

Run the [GA4 session query](../tools/compare-sample.sql) against finalized daily exports for the production
stream. It counts each browser session once per ordered stage. The third stage measures a click to sign in
for Compare. The last requires a successful new comparison. Reopening an existing result does not qualify.
Use new comparison sessions divided by rendered sessions when that denominator is positive.
Blocked analytics, missing session IDs, tied timestamps, changes of browser or session and events outside
the date range can hide conversions. The sequence alone cannot establish that the sample caused a signup.

Record the first successful production Hosting release for each change and check the live HTML.
At 14 and 28 complete Search Console days after release, exclude release day and compare with the same
number of complete days immediately before release. Filter Web results by exact canonical homepage or
guide URL and by desktop and mobile separately. Record clicks, impressions, CTR and average position.
Split visible homepage queries with the case-insensitive brand pattern `quantified[ ._-]*self` and its
inverse. Inspect the ambiguous generic phrase “quantified self” separately from navigational variants.
Report page totals independently because anonymized queries are missing from both filters.
Check Google’s selected canonical, last crawl and displayed title before interpreting a change in CTR.
Compare desktop and mobile Core Web Vitals groups once the full rolling window has elapsed.

## Garmin and ChatGPT guide

Search Console can report search clicks to `/guides/garmin-data-chatgpt`. The consented frontend event
`mcp_guide_setup_clicked` records use of the guide’s setup link. A successful clipboard action records
`mcp_question_copied` with a fixed `question_id` from the shared starter-question catalog on the guide and in Connections.
Topics cover rides, races, laps, training blocks, sleep, charts, activity history, tags, notes, measurements and workouts. These events require a signed-in user with saved tracking consent. They measure clicks and copies.
Neither verifies authorization or execution in the external chat. Prompt text and workout values are excluded.

## Internal context and marketing campaigns

`AppAnalyticsService.logEvent` maps the legacy application-event parameter `source` to `interaction_source`
without mutating the caller's object. An explicitly supplied `interaction_source` takes precedence. Existing
callers can continue to use their typed `source` argument; the Firebase payload contains only the renamed field.
This covers comparison navigation, history imports, connection entry points, and saved-route actions at one boundary.
It leaves event names, source-provider fields such as `source_service`, and legitimate campaign URLs unchanged.

Never use `source`, `medium`, `campaign`, or `campaign_*` to describe an internal button or workflow. Use
`interaction_source` for the entry point and reserve UTM parameters for external campaign links.

For session acquisition reports, use **Session source / medium** (`session_source_medium` in Windsor) with
session metrics. For first acquisition, use **First user source / medium** with new-user metrics. Google's
unprefixed `source` and `sourceMedium` dimensions describe key-event attribution; do not substitute them for
session dimensions. Windsor's generic `source` description currently calls it session-attributed, so use the
explicit session field instead of relying on that description. Do not join incompatible attribution dimensions
and event metrics or sum distinct-user counts across rows or days.

## Authentication, payment, and provider returns

The initial Analytics config includes `ignore_referrer: true` only for these known return contexts:

| Return page | Referring HTTPS hostname | Additional condition |
| --- | --- | --- |
| `/payment/success` or `/payment/cancel` | `checkout.stripe.com` or `billing.stripe.com` | None |
| `/subscriptions` | `billing.stripe.com` | Matches `AppPaymentService.manageSubscriptions` portal return URL |
| `/login` | `<firebase-project-id>.firebaseapp.com` | Must match the configured Firebase project |
| `/services` | `connect.garmin.com` | `connect=1` and `serviceName=Garmin API` |
| `/services` | `cloudapi-oauth.suunto.com` | `connect=1` and `serviceName=Suunto app` |
| `/services` | `open.coros.com` | `connect=1` and `serviceName=COROS API` |
| `/services` | `api.wahooligan.com` | `connect=1` and `serviceName=Wahoo API` |

On every other entry, the parameter is omitted. Do **not** set `ignore_referrer: false`: Google documents that
any supplied value suppresses the referrer. Do not blank `page_referrer`, overwrite campaign values, strip
incoming UTMs, globally ignore provider domains, or add third-party payment/authentication domains to cross-domain
measurement. A Garmin activity link to a public guide remains a normal referral.

The policy recognizes return context for measurement only. It does not validate OAuth, authorize a connection,
create a checkout, change a provider callback, or send an activity. Missing/invalid referrers retain normal
Analytics behavior; browsers may omit the referrer entirely.

### Native Stripe billing compatibility

Replacing the Stripe extension changes the server processor and callable ownership. The browser still
writes Checkout requests with `/payment/success` and `/payment/cancel`, and portal requests with
`/subscriptions`. `FUNCTIONS_MANIFEST.createPortalLink` routes the frontend's logical key to the native
`createStripePortalLink` callable in `europe-west3`. The legacy callable alias uses the same server portal
handler for cached clients. Neither callable name is a browser referrer or a return page.

The payment-service spec passes its actual generated Checkout and portal return URLs through the
Analytics initializer. It also verifies that local/beta Checkout returns cannot initialize Analytics even
when the runtime is given production build flags. Billing admission/maintenance controls, webhook
processing, and invoice/subscription projections are independent of referral filtering. Do not add
Functions or Cloud Run domains to the referral policy as part of an extension retirement.

## Onboarding flow measurement

Onboarding telemetry is frontend-only. It uses `AppAnalyticsService` and the existing production-origin and
saved analytics-consent gates. No analytics requests, collection endpoints or event writes are added to Functions.

Each primary goal has its own event-name prefix, so Windsor can distinguish flows using `event_name` without
registering GA4 custom dimensions:

| Goal | Prefix | Expected destination |
| --- | --- | --- |
| Analyze my training | `onboarding_analyze_` | `membership` for new and Starter accounts, `dashboard` for existing paid access |
| Sync between services | `onboarding_sync_` | `pro_plans` for Starter plan selection or existing Basic membership management, `connections` for existing Pro access |
| Compare device recordings | `onboarding_compare_` | `compare` or `saved_comparisons` for an explicit saved-list entry |

The suffixes are `selected`, `consent_saved`, `destination_reached` and `failed`. Each event also includes the
bounded `onboarding_goal` parameter; saved/destination events include a destination label, and failures include
`failure_stage` (`save`, `profile` or `navigation`). Exploration and other explicit return flows use separate
`explore`/`other` prefixes. Legacy connect/upload choices are grouped with the visible Analyze option. No account
IDs, file data, return URLs, request IDs or selected Stripe price IDs are included in these events.

Selection is recorded once per goal per mounted setup view, only when analytics consent already exists. For
first-time opt-in, the selected goal is recorded after the authoritative profile confirms saved preferences.
The acknowledgement must match the submitted optional preferences as well as required policies and completion.
An opt-out awaiting acknowledgement, or a failed opt-out save, cannot emit a failure event using older consent.
No pre-consent history is transmitted or persisted as a queue. People who decline analytics are not measured;
the resulting funnel must not be described as conversion for all signups or abandonment before consent.

`destination_reached` and the legacy `tutorial_complete` are emitted only after navigation completes and the final
route and intended setup parameters match. A cancelled navigation, guard redirect back to setup/login or lost
Sync hint records failure, never completion. A different signed-in account cannot inherit the completion event.
An already-complete account automatically leaving onboarding emits no flow events, including when its redirect
fails. Account checks use both the component profile and the current Auth account before resuming a saved setup.
Completion means the destination route activated, not that checkout, provider connection or a comparison succeeded.

For Windsor, use the production hostname and stream, `event_name`, `event_count` and `totalusers`; compare the
three prefixes and their destination suffixes. Event counts include retry attempts; distinct users across events
are not an ordered same-session conversion cohort. The `onboarding_goal`, `destination` and `failure_stage`
parameters can additionally be registered as event-scoped dimensions after reviewing existing GA4 definitions,
but no administrative setting is changed by this code. Normal GA4 processing delays still apply.

### Analyze onboarding experiment

`ANALYZE_SETUP_ENABLED` in `src/app/services/analyze-setup.service.ts` gates guided Analyze setup. Its default is enabled. Set the factory to false and rebuild to restore the previous membership and payment return flow. Existing accounts with paid access, explicit destinations, Compare, Explore and Sync keep their routes. Each new or Starter account completing Analyze receives a stable 50/50 assignment from its account ID and versioned salt. Keep the salt fixed during the test. Changing it requires a new measurement window.

- **Provider first** asks for a fitness service before presenting Pro and names the choice in the offer. **Plan first** presents the same catalog first, then asks in Connections. Both allow free upload or leaving for Dashboard.
- The owner-only Firestore document `users/{uid}/config/analyzeSetup` records the setup step, expiry, provider, price and history choices for recovery. The seven-day window starts with setup and does not slide. Sign-out and account changes clear the tab copy. Dismissal removes the account record. Expiry stops recovery and does not schedule physical deletion. Deploy the matching Firestore rules before relying on recovery. A failed read or write leaves the tab fallback available.
- On a guided return, recover the choices before processing the route. An OAuth callback still requires a matching owner, provider and authorization step. The server validates the original one-hour OAuth attempt. Ordinary destinations retain their navigation. A bare Stripe return still requires a pending checkout in that tab. Only a verified Pro claim triggers the guided payment return. Validate the selected price against the active catalog.
- On an empty owner Dashboard, the reminder opens the offer, Connections or first-workout progress using live access and connection state. It never starts checkout, OAuth or an import. A successful reminder navigation emits `onboarding_analyze_resumed` with analytics consent. Existing first-workout availability and recorded-workout opens measure the outcome. Recovery does not repeat experiment assignment.
- The owner-scoped summary listener checks the latest ten events by workout start and shows up to three distinct original recordings. A sample uses the existing public chart preview. Neither the sample nor import job completion counts as a workout open.

Use the same production GA4 export and reporting command below. No new custom dimensions are needed. The experiment emits fixed event names through the consented owner gate. No new event parameters, workout data or account IDs are sent. The report retains the original goal totals. Under `flows.analyze.experiment`, join the first consented Analyze selection to `onboarding_analyze_provider_first` or `onboarding_analyze_plan_first`. Check the split, unassigned accounts, and conflicting assignments before interpreting results. Conflicts and unassigned accounts stay out of both arms.

Compare the proportion of mature assigned accounts opening a real workout within 24 hours of selection, including Starter uploads. Each step counts distinct accounts after assignment, regardless of earlier steps. Compare `onboarding_offer_viewed`, `begin_checkout`, `subscription_started`, `service_connect_start`, `connected_to_service`, `first_workout_available` and `recorded_workout_opened`. Review checkout returns, pending access, failed connections and skips separately. A checkout return to the offer is not proof of a declined payment. Subscription starts require existing active or trialing subscription evidence. First availability measures the browser seeing a qualifying summary. It cannot measure delivery while the user is away.

Review 28 days of selections after another 24 hours of follow-up with finalized exports. The report gives provider-first minus plan-first proportions with 95% Newcombe intervals for opens and subscription starts. Review subscription impact alongside opens. If the differences remain uncertain, report that uncertainty. The connection-to-display median only covers accounts with both observations in order within the window. A previously recorded workout can already be available.

### First result within 24 hours

The sync goal includes a compatibility preview before account setup. After eligible access and both connections are
available, the first-transfer links select a supported recorded-activity destination and prefill the source in the
existing saved-activity workspace. The member still selects dates, reviews the eligible original files and confirms
the send. Visiting the workspace, preparing a draft and reaching a destination route are not first-transfer success.
During guided Analyze, the Dashboard Today link appears only after a real recording is available and does not
count as a recorded-workout open.

Measure from the account's first observed, consented selection of each goal since the production release. Someone who tries two goals can appear once in each cohort. The denominator for each rate contains only accounts with a full 24 hours of follow-up. The report lists more recent selections separately as `pending24h`.

| Goal | First qualifying result after selection |
| --- | --- |
| Analyze | The owner opens an activity with at least one loaded recording and an original imported or uploaded file (`recorded_workout_opened`). |
| Compare | The owner opens comparison details with a current saved result, or opens a completed report. Drafts, failed generation and reports marked for regeneration are excluded (`comparison_result_opened`). |
| Sync | An activity transfer receives a successful confirmation from the destination. Provider duplicates, connection, queue creation, file selection and retries do not qualify. |

The two result events use saved analytics consent, the signed-in owner and the existing GA4 user identifier. Public views are excluded. Neither event sends workout identifiers or provider responses. Routine background sync can succeed while the browser is closed. The local report therefore joins existing delivery receipts to consented selections by account. A subsequent successful delivery qualifies even if the connection existed before onboarding.

#### Run the report

1. Record the UTC production deployment time as `cutover`. Choose `from` (inclusive), `until` (exclusive), and `asOf` (inclusive). For a fully mature cohort, allow 24 hours between `until` and `asOf`. Use an observation cutoff covered by finalized data for all input sources.
2. Obtain production account-level GA4 events from **cutover through asOf**, including days before the reporting window. Use [the parameterized query](../tools/onboarding-results/ga4.sql) against the authorized GA4 daily export. Set `cutover` and `as_of` as TIMESTAMP parameters and `stream` to the numeric production stream ID as a STRING. Adjust the dataset reference if necessary. Save the full result as a JSON array of `{uid, name, at}` objects, verifying the exported row count. An equivalent consented event-level export also works. Windsor totals alone cannot reconstruct these account timelines.
3. For a recent Sync cohort the runner can read retained queue receipts using read-only production Firestore credentials specified via `GOOGLE_APPLICATION_CREDENTIALS`. Queue documents expire (ordinary queue TTL is seven days). The runner uses the successful queue finalization time for both the lookup window and the observed delivery. The reported Sync share is a lower bound when using these records. For a longer window supply an authorized archive containing only fresh confirmed deliveries as `[{"uid":"…","at":"…"}]`. Set `completeReceipts` to true only if that archive covers the entire observation window, including transfers from file uploads.
4. To compare first results with switching off renewal, optionally supply Stripe cancellation-request history as `[{"customer":"cus_…","reason":"cancellation_requested","at":"…"}]`. Use the timestamp of the user's voluntary cancellation request, including a request to end at period end. The scheduled end, failed payments and a current subscription snapshot cannot establish that timestamp. Supply a complete history through `asOf` and allow read-only access to the existing customer bindings. Omitting the file leaves the cancellation comparison unavailable.
5. Store the inputs and manifest outside the checkout. The manifest accepts UTC ISO timestamps (or Unix milliseconds) and resolves input paths relative to itself. Run from the repository root:

```json
{
  "cutover": "2027-01-01T00:00:00Z",
  "from": "2027-01-01T00:00:00Z",
  "until": "2027-01-04T00:00:00Z",
  "asOf": "2027-01-06T00:00:00Z",
  "events": "events.json",
  "deliveries": "confirmed-deliveries.json",
  "cancellations": "voluntary-cancellations.json"
}
```

```sh
node tools/onboarding-results/run.mjs /path/outside/checkout/manifest.json
```

The dates above are examples. Omit `deliveries` to use retained receipts. With no billing input and a supplied deliveries archive, the runner works entirely offline. It prints aggregate counts and shares. The latency median includes mature starters who actually reached a first result through `asOf`, including results after 24 hours. Cancellation ordering uses the first matched voluntary request after selection, distinguishes same-second result ties, and separates accounts with no observed result. A Stripe timestamp rounded down into the second of selection goes into `selectionOrderUnknown` when its order against selection cannot be established. Unmatched Stripe bindings and incomplete receipt or GA4 coverage limit what can be inferred. An observed sequence alone does not establish why someone cancelled.

## GA4 administration and rollout

No GA4 administrative settings are changed by this code. Windsor currently exposes reporting reads and no GA4
write actions. Inspect current stream settings in the authenticated GA4 admin UI before proposing a settings edit;
preserve existing values and obtain specific approval before saving production changes.

After the code is deployed, an optional event-scoped custom dimension makes `interaction_source` available in
native reports: **Admin → Custom definitions → Create custom dimension**, name **Interaction source**, scope
**Event**, event parameter **interaction_source**. Review existing definitions first to avoid duplicates. Updating
dependent dashboards/custom-dimension mappings is separate from emitting the parameter.

Use **Admin → Data streams → Production → Configure tag settings → List unwanted referrals** to inspect any
existing payment/auth return exclusions. The code deliberately uses path-scoped handling, so do not add blanket
provider exclusions without checking whether those hosts also produce legitimate acquisition traffic. Do not
activate destructive data filters or remove historical events as an attribution repair.

Merge and deployment remain separate approval-gated actions. From a verified checkout, the manual hosting-only
deployment sequence is `npm ci`, `npm run build-production`, then `npx firebase deploy --only hosting:production`.
Record the actual deployment time as the attribution cutover. A prepared PR or successful build is not a deployed fix.

Post-deployment verification:

1. On local/beta/preview, verify there is no Analytics SDK initialization or `g/collect` traffic. Keep automated
   regression tests independent of live Analytics; use mocked initialization and synthetic URLs.
2. On production, confirm an ordinary external referral/UTM landing keeps its campaign information.
3. Trigger an internal navigation and verify the outgoing event contains `interaction_source`, never `source`.
4. Confirm the known auth/payment/provider return config sets `ignore_referrer` only in the table's contexts.
   Use an approved test account for any real checkout or provider action; do not perform a live charge to test telemetry.
5. Re-query processed GA4 data after the normal processing delay, using production hostname **and** stream filters,
   explicit session dimensions, and a post-cutover window. Check non-production host leakage, new internal-label
   source assignments, and return-host source assignments separately. Recheck genuine external referrals as a guardrail.

Historical sessions and first-user acquisition cannot be reassigned reliably from these aggregate reports. Existing
attribution/lookback state can also keep earlier unwanted referrals visible after a prospective fix. Keep the old
baseline marked contaminated; do not relabel suspect sessions as direct or claim channel ROI/paid conversion lift
from this change. Reconcile invoice-paid outcomes separately from subscription/trial events.

## Verification and references

The pure runtime/payload spec runs in `helpers-node`; service specs retain Angular dependency-injection coverage.
Run the affected specs, frontend configuration/workflow/policy guards, and `npm run build-production` before release.
Review of the Help page found no new user control or workflow to explain; operational attribution guidance belongs here.

- [Google Analytics dimensions and metrics](https://developers.google.com/analytics/devguides/reporting/data/v1/api-schema)
- [Google Analytics configuration fields](https://developers.google.com/analytics/devguides/collection/ga4/reference/config)
- [Google's unwanted-referral guidance](https://support.google.com/analytics/answer/10327750)

Keep production data exports and source-query receipts outside this repository.
