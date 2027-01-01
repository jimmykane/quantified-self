# Firebase Function Secret Management

For the Frankfurt cutover, use the [backend region migration runbook](backend-region-migration.md). Audit both regions until London retirement is verified.

Quantified Self deploys backend credentials through Google Cloud Secret Manager and Firebase `defineSecret()` bindings. A Function receives only the secrets declared for that endpoint in `functions/src/secrets.ts`; an endpoint absent from the policy must receive none.

The live Garmin and Suunto Training adapters reuse their existing OAuth client pairs through shared token refresh.
Only `processTrainingDeliveryTask` binds those credentials; preview/mutation callables and dispatchers do not.
Credentials never grant user consent or public provider readiness. The approved public Training rollout enables
Garmin, Wahoo and Suunto; COROS remains disabled in the shared capability registry, with no provider UID allowlist.
Pro, explicit plan/workout consent and per-request authority remain required. Future deployments or enablement changes
still require separate approval; this documentation update changes no secret binding or runtime switch.

`processConnectionHistoryTask` binds the existing Garmin, Suunto API, COROS and Wahoo client credentials because it coordinates their shared history operations. `onConnectionHistoryImportWritten`, `recoverConnectionHistoryImports`, and `retryConnectionHistoryImport` have no provider-secret bindings. Downstream workers retain their existing least-privilege bindings. Deploy this compatible backend before the connection-history checkbox frontend; see [the release checklist](connection-history-import.md#release-and-operations).

The Calendar `generateDayWorkout` callable binds only the existing `GEMINI_API_KEY`, using the same Assistant
model. It receives no fitness-provider, delivery, OAuth, signing or billing credentials. Its direct target loader
and resource/secret metadata are checked with the existing entrypoint and secret checks. No new secret value is
required; deploying this additional binding/endpoint still requires separate deployment approval.

## Managed inventory

| Area | Secret Manager names |
| --- | --- |
| COROS | `COROSAPI_CLIENT_ID`, `COROSAPI_CLIENT_SECRET` |
| Garmin | `GARMINAPI_CLIENT_ID`, `GARMINAPI_CLIENT_SECRET`, `GARMINAPI_WEBHOOK_SECRET` |
| Suunto | `SUUNTOAPP_CLIENT_ID`, `SUUNTOAPP_CLIENT_SECRET`, `SUUNTOAPP_SUBSCRIPTION_KEY`, `SUUNTOAPP_NOTIFICATION_SECRET` |
| Suunto Training Guide application name | `SUUNTOAPP_GUIDE_OWNER` |
| Google Health OAuth | `GOOGLE_HEALTH_CLIENT_ID`, `GOOGLE_HEALTH_CLIENT_SECRET` (web OAuth, `processConnectionHistoryTask`, `processWorkoutTask` and `fanOutGoogleHealthWebhookIngress`, separate from the local validator) |
| Google Health webhook | `GOOGLE_HEALTH_WEBHOOK_AUTHORIZATION` binds only to `googleHealthAPIWebhook`. Use the complete Authorization header value. Configure the exact automatic exercise subscription name separately as `GOOGLE_HEALTH_WEBHOOK_SUBSCRIPTION`. Verify the subscriber configuration before activation. |
| Wahoo | `WAHOOAPI_CLIENT_ID`, `WAHOOAPI_CLIENT_SECRET`, `WAHOOAPI_WEBHOOK_TOKEN`, `WAHOOAPI_ALLOWED_FILE_HOSTS` |
| Stripe | `STRIPE_SECRET_KEY`, `STRIPE_ADMIN_BILLING_KEY`, `STRIPE_BILLING_KEY`, `STRIPE_BILLING_WEBHOOK_SECRET` |
| Built-in Assistant and explicitly approved MCP native benchmark analysis (`mcpApi`) | `GEMINI_API_KEY` |
| Browser Web Push | `WEB_PUSH_VAPID_KEYPAIR` |
| Backend geocoding | `MAPBOX_ACCESS_TOKEN` |
| Marketing unsubscribe | `MARKETING_UNSUBSCRIBE_SIGNING_KEY` |
| Repository-owned mail delivery | `MAIL_OUTBOX_SMTP` |

Training Guide delivery reuses `SUUNTOAPP_CLIENT_ID`, `SUUNTOAPP_CLIENT_SECRET`, the connected user's OAuth token,
and `SUUNTOAPP_SUBSCRIPTION_KEY`. The [official Guides authentication instructions](https://apizone.suunto.com/how-to-use-suuntoplus-guides-api)
refer to the normal Cloud API setup; they do not require a separate OAuth application or Guides-only subscription key.
`processTrainingDeliveryTask` binds the existing Suunto API credential set. Reusing these credentials needs no new
OAuth or subscription-key provisioning or reconnect; the owner-name setting is configured separately below.
The existing subscription must grant Guides access; reuse does not establish that
entitlement or prove a live request. Activity, route, Sleep and Health credential bindings remain unchanged.
The earlier `SUUNTOAPP_GUIDES_SUBSCRIPTION_KEY` registration is removed and any leftover local value is ignored. If it
was provisioned in Secret Manager, this source change does not delete it or alter a deployed worker. Deploy the updated
worker only with separate approval; any cleanup of an unused cloud secret also needs separate explicit approval.
Suunto's API gateway can return HTTP 401 for an invalid subscription key independently of user OAuth.
The worker recognizes the [documented APIM key-error signature](https://learn.microsoft.com/en-us/troubleshoot/azure/api-mgmt/availability/unauthorized-errors-invoke-apis)
and fails the delivery without invalidating the user's connection. Correct the application key through the approved
secret workflow, then Retry; do not ask the user to reconnect to fix an application key. Error bodies are not logged.
`SUUNTOAPP_GUIDE_OWNER` holds the **exact existing OAuth application name** from Suunto API Zone's profile → OAuth
application settings → App name. It is public application metadata, but is managed through the same Secret Manager
workflow as the other Suunto settings, not hardcoded. `config.suuntoapp.application_name` reads it lazily. Only
`mutateTrainingSchedule`, `previewTrainingProviderDelivery`, `mutateTrainingProviderDelivery`, and `processTrainingDeliveryTask` bind this setting;
preview/mutation do not gain access to OAuth credentials or subscription keys. Dispatch and lifecycle triggers do not
read the owner. The schedule save uses it only for pure Add & send admission; it gains no provider HTTP authority. A missing or invalid value leaves Suunto unavailable without blocking Garmin.

For local Functions emulation, add `SUUNTOAPP_GUIDE_OWNER=<exact application name>` to the ignored
the external local profile and restart the Functions emulator. The value-free `.secret.local.example` lists the key.
For deployment, an authorized operator sets it interactively with
`npm run firebase -- functions:secrets:set SUUNTOAPP_GUIDE_OWNER --project <firebase-project-id>` and then redeploys those four
Training endpoints together under separate deployment approval. No frontend release, OAuth reconnect or source-code
change is needed to configure the name. This implementation does not set a local/cloud value, provision a secret,
deploy, or change existing rollout/consent gates.

Do not put these values in `functions/.env`, workflow YAML, repository documentation, or service-account files. Secret existence can be checked with `npm run firebase -- functions:secrets:get NAME`; do not print or retrieve values during routine validation.

`MAIL_OUTBOX_SMTP` is a JSON object with `url` and `password` string fields. Use the existing SMTP endpoint and
username in `url`, with the password supplied separately. The currently configured transport uses `smtps` on port
465. `smtp` requires STARTTLS and both modes validate the provider's certificate. `processMailOutbox` is the only
function bound to the secret. Use the approved Secret Manager workflow for the explicit project. The SMTP password
and any exported extension configuration belong outside all checkouts. Use local synthetic transport in tests.
See the [mail delivery cutover](email-lifecycle.md#managed-extension-cutover-and-rollback) for deployment gates.

For admin marketing campaigns, generate a random high-entropy signing key and set it through the approved Secret Manager workflow before deployment: `npm run firebase -- functions:secrets:set MARKETING_UNSUBSCRIBE_SIGNING_KEY --project <firebase-project-id>`. Bindings are limited to the test-send callable, campaign start/resume dispatcher, scheduled dispatcher, and public unsubscribe endpoint. The value-free local example includes the key; do not check in a real value. The signed endpoint handles no-login opt-outs, so losing the key invalidates unsubscribe links in previously sent emails. Rotate only with a migration plan. Provisioning and deployment need separate approval.

## Garmin callback credential and migration

`GARMINAPI_WEBHOOK_SECRET` is a dedicated callback credential, separate from Garmin OAuth. It is bound only to
`receiveGarminAPIHealthData`, `insertGarminAPIActivityFileToQueue`, `deauthorizeGarminAPIUsers`, and
`receiveGarminAPIUserPermissions`. Workers keep their existing OAuth bindings and do not receive this credential.
Store only the plain secret: 32 cryptographically random bytes encoded as exactly 64 lowercase hexadecimal
characters, without JSON, quotes or whitespace. Missing or invalid values, including the former JSON format, fail
closed with HTTP 503. If JSON was already provisioned, replace it through the approved secret-version workflow with
the same underlying secret as a plain value before deploying this revision; changing its format needs no rotation.

Deployment of [#800](https://github.com/jimmykane/quantified-self/pull/800) is the legacy URL cutover. Update and verify
every enabled Garmin portal URL before deploying the four receivers. The initial rollout revision accepts both
protected and exact bare URLs with this same plain secret so the portal can be changed after that initial deployment.
It has no timed cutoff; #800 removes its compatibility fallback. Each cleanup receiver requires the exact
`/<secret>/API` path and rejects bare URLs, unknown paths and incorrect secrets. There is no timestamp, cutoff parser
or compatibility switch. Preparing or merging the PR does not change the currently deployed receivers.

An authorized operator provisions the value interactively with
`npm run firebase -- functions:secrets:set GARMINAPI_WEBHOOK_SECRET --project <firebase-project-id>` and deploys the four
receivers together. Changing an injected secret version requires redeployment; editing Secret Manager alone does
not immediately change running functions. Follow the [Garmin deployment cutover](garmin-integration.md#production-configuration).
Do not put credential values or complete protected URLs in commits, tickets, commands, or application logs.
Platform request logs may retain paths, so restrict log access and treat those URLs as credentials. Secret
provisioning, deployment, provider URL changes and eventual resource deletion each require their applicable approval.

## Source-control guardrails

Install the repository hooks with `npm run hooks:install` and install [Gitleaks](https://github.com/gitleaks/gitleaks) locally. Every commit rejects credential-like file names (dotenv, local secret, Runtime Config, service-account, Firebase Admin SDK, and private-key files) and scans staged content for hard-coded credentials. The only allowed local-secret template is the value-free `functions/.secret.local.example`.

CI scans the commits introduced by each push or pull request with a pinned Gitleaks version. It does not re-scan the entire historical repository on every change. A detector finding must be treated as a possible credential exposure: rotate a real value first; add a reviewed fingerprint to `.gitleaksignore` only for a documented false positive.

## Local emulators and scripts

Keep local credentials outside every checkout and worktree. `shared/local-secret-paths.js` defines the common
per-user paths; no personal file is loaded merely by importing this module or the operational environment loader.
Production continues to use Secret Manager and its existing endpoint bindings.

| Material | Default external path | Explicit absolute-path override |
| --- | --- | --- |
| Local provider/script profile | `~/.config/quantified-self/functions.env` | `QS_LOCAL_SECRETS_FILE` |
| Stripe sandbox profile | `~/.config/quantified-self/billing-test.env` | `QS_BILLING_TEST_SECRETS_FILE` |
| Hosted-Auth signing key | `~/.config/quantified-self/firebase-adminsdk.json` | `QS_LOCAL_SIGNING_KEY_FILE` |
| Optional separate mail identity | `~/.config/quantified-self/mail-service-account.json` | `GOOGLE_APPLICATION_CREDENTIALS` |
| Local HTTPS key/certificate | `~/.config/quantified-self/tls/localhost.key` and `localhost.crt` | `QS_LOCAL_TLS_KEY_FILE`, `QS_LOCAL_TLS_CERT_FILE` |

`QS_LOCAL_CONFIG_DIR` selects a different absolute base directory. Keep directories permission 700 and credential
files permission 600. Do not put values in shell startup files or create credential symlinks inside a checkout.
The browser Mapbox token is public client configuration and still uses its existing ignored frontend file.

For a fresh development profile:

```bash
mkdir -p "$HOME/.config/quantified-self"
chmod 700 "$HOME/.config/quantified-self"
cp functions/.secret.local.example "$HOME/.config/quantified-self/functions.env"
chmod 600 "$HOME/.config/quantified-self/functions.env"
# Fill the external file privately with credentials for the intended development project.
npm --prefix functions run build
npm run emulators:local -- emulators:start --only auth,functions,firestore,storage
```

The wrapper creates a permission-700 per-session runtime under the external configuration directory, writes its
Firebase-required `.secret.local` with permission 600, and links compiled `lib` and dependencies so normal rebuilds
remain visible. It removes the session runtime when the child exits, including failures and handled interrupts.
An uncatchable process kill can leave a private session directory behind. The wrapper accepts emulator and shell
commands only; it cannot deploy. Its generated config also retains credential exclusions and a rejecting predeploy
hook, so selecting that config directly cannot upload a local runtime. Existing deployment preflight rejects credential files and symlinks in Functions
source, including local secret profiles; the value-free template is the sole exception.

A missing explicit profile fails rather than selecting another file. Firebase's own behavior for secrets absent
from an emulator override is unchanged: it can attempt Secret Manager access using its credentials. Use explicit
development projects and values; moving files does not isolate the existing hybrid browser configuration or provider APIs.
CI uses the dedicated scrubbed demo runners and never invokes a personal-profile launcher.

Emulator imports/exports use persistent external directories. An argument-free `--export-on-exit` selects
`~/.config/quantified-self/emulator-state/<checkout-id>`; explicit relative paths resolve against the checkout and
must point outside it. These exports are outside the disposable session runtime and survive cleanup. Existing
billing sandbox state retains its separate path and is not migrated or deleted by this change.

### Stripe key separation

Native billing uses `STRIPE_BILLING_KEY` on its portal/compatibility portal, private worker and the `processInactiveAccounts` and `continueInactiveAccounts` retention workers; ingress binds only `STRIPE_BILLING_WEBHOOK_SECRET`. Retention uses read-only Customer, Subscription, Subscription Schedule and Checkout Session checks; verify Subscription Schedules read access before activation. These are independent of the installed extension and gift credentials. See [Stripe billing](stripe-billing.md#credentials) for permissions, the two-value local test file, and cutover prerequisites.

`STRIPE_SECRET_KEY` remains the general server key used by the existing custom Stripe Functions. `STRIPE_ADMIN_BILLING_KEY` is a separate restricted key used only by `previewAdminSubscriptionGift` and `grantAdminSubscriptionGift`. In Stripe Dashboard, create one environment-specific restricted key with subscription read/write access (`Subscriptions: Write`, which permits the retrieve and update calls) and leave every unrelated resource permission disabled. Do not reuse the Invertase extension key or the general server key for this admin path.

Create distinct restricted keys for Stripe test and live mode, and put only the matching key in each Firebase project's `STRIPE_ADMIN_BILLING_KEY` secret. The preview and grant callables must be deployed together after the `subscription_time_gift` email template is available. No other Function may bind this secret; `functions/src/secrets.spec.ts` and `npm --prefix functions run secrets:check` enforce that isolation.

Deployed Functions use keyless Application Default Credentials. Auth, Firestore, and Storage emulator traffic does not require Google credentials, so fully local emulator startup does not depend on a `service-account.json` file. Scripts that intentionally access managed Google Cloud or Firebase resources use local user ADC (`gcloud auth application-default login`) or an approved least-privilege service-account impersonation flow. Such scripts must select their target project explicitly; `.secret.local` is only for application/provider secrets and is not an Admin SDK credential store.

### Functions-only emulation with hosted Auth

The default browser configuration keeps hosted Firebase Auth and sends callable requests to the Functions emulator. Admin impersonation and restoration therefore need signed custom tokens that hosted Auth accepts.

When `FUNCTIONS_EMULATOR=true` and `FIREBASE_AUTH_EMULATOR_HOST` is unset, custom-token creation can sign locally using a service-account JSON file. The default Admin app always retains ADC and explicitly selects the emulator's `GCLOUD_PROJECT`; loading a local signing key never changes the identity used for user lookups, Firestore, Storage, or other backend operations.

1. A service-account key at an explicit `GOOGLE_APPLICATION_CREDENTIALS` path takes precedence. An unavailable or malformed explicit file fails signing without silently switching keys. Impersonated and external-account ADC retain their normal SDK signer.
2. Without that variable, or when it contains user ADC (`authorized_user`, including credentials injected by Firebase CLI), the signer checks the optional `firebase-adminsdk.json` in the external local configuration directory. User ADC remains on the default app.
3. A local key's `project_id` must match the default Admin app's selected project. A mismatch fails token creation before activating the signing credential or changing the default app. The matching key initializes a separate, cached Admin app used only for token signing.
4. Without a local key, token creation uses the default Admin SDK signer. Hosted custom-token signing then requires a separately configured signing identity; a user ADC login alone does not provide a local signing key.

From the repository root, an existing external signing key needs only:

```bash
npm --prefix functions run build
npm run emulators:local -- emulators:start --only functions
```

For a key stored outside the checkout:

```bash
GOOGLE_APPLICATION_CREDENTIALS=/absolute/path/to/development-service-account.json \
  npm run emulators:local -- emulators:start --only functions
```

Keep keys outside `functions/`, outside source control, and out of `.secret.local`. This mode accesses the hosted project, so select the intended development project and credentials. The optional key lookup happens only during custom-token creation and is skipped in deployed runtimes and whenever the Auth emulator is configured. Entering impersonation, restoring the original admin, and the existing provider custom-token helper reuse this signer; admin authorization and impersonation claims are unchanged. A wrong or malformed signing key cannot prevent unrelated Functions from starting.

The signing app uses the modular `firebase-admin/app` initializer and `firebase-admin/auth` service accessor. Do not pass its credential to the namespaced `admin.initializeApp`: Firebase CLI's emulator wrapper serializes those options into debug logs, including private key material. The SDK regression tests reproduce that logging wrapper with synthetic credentials and assert that no private key reaches it.

### Explicit local script environment

Operational npm commands preload `src/scripts/register-local-env.ts`, which loads only the selected external
`functions.env` profile without overriding variables already supplied by the invoking shell. A direct script can
explicitly import that registration module. There is no repository `.secret.local`, `.env.local` or `.env` fallback.
Importing `load-local-env.ts` for tests has no side effect; an explicit missing file fails with a value-free error.
CI and deployed runtime indicators prevent personal profile loading even when an override is present.

The mail operator reads an explicitly configured external Google credential first, then the optional external mail
identity, then the external signing identity. It never searches the checkout. This changes credential location only;
it does not authorize running a mail, cleanup, migration, backfill or provider operation.

## Adding or changing a secret

1. Create the Secret Manager entry in the target project through the Cloud console or `npm run firebase -- functions:secrets:set NAME`.
2. Add its `defineSecret()` registration to `SECRET_PARAMS` in `functions/src/secrets.ts`.
3. Add it only to the endpoints that directly or transitively require it in `FUNCTION_SECRET_BINDINGS`.
4. Add an empty entry to `functions/.secret.local.example` and update this inventory.
5. Add positive and negative policy fixtures, then run:

```bash
npm --prefix functions test -- src/secrets.spec.ts src/deployment-secret-safety.spec.ts
npm --prefix functions run secrets:check
```

The compiled check loads every exported Firebase Function and compares its generated `secretEnvironmentVariables` metadata with the policy. It fails for missing bindings, extra bindings, duplicate bindings, policy entries without an exported endpoint, or a secret on an endpoint that defaults to no access. The Firebase codebase also sets `disallowLegacyRuntimeConfig: true`, preventing deprecated Cloud Runtime Config values from being generated into `.runtimeconfig.json` during v1 Function packaging.

## Deployed environment audit

An older Firebase deployment may have copied local dotenv or Runtime Config credentials into every deployed Function as ordinary environment variables. Adding a `defineSecret()` binding with the same name then fails with `Secret environment variable overlaps non secret environment variable`. Removing the local file does not remove those already-deployed bindings.

The one-time production migration is complete and its write-capable tooling has been removed. Use the permanent read-only audit after a deployment or whenever credential drift is suspected. It compares and prints only credential names, never values, and fails for an inactive or missing repository Function, a managed ordinary environment variable, or a missing, extra, or duplicate Secret Manager binding. Extension-managed Functions are reported separately and do not inherit this repository's policy.

```bash
npm --prefix functions run secrets:audit-deployed -- \
  --project=quantified-self-io \
  --region=europe-west3
```

The command accepts only project and region selectors. It has no apply mode, no deploy subprocess, no source-archive reuse, and no Secret Manager write path. If it reports drift, investigate the deployment source and prepare a separately reviewed remediation; do not restore dotenv or Runtime Config credentials.

## Complete production deployment

For a limited release, use the [selective deployment guide](firebase-tooling.md#selective-functions-deployments).
The dry run and live command below can [share entrypoint verification](firebase-tooling.md#local-entrypoint-verification)
when the build and scope match. Both still check deployment files and secret bindings.

Use the [pinned Firebase CLI](firebase-tooling.md) for local commands and CI. Run `npm run firebase:tools` after selecting the intended Node version.

Confirm all managed names have an enabled version, run the complete local verification suite, and deploy every repository-defined Function in one command:

```bash
npm --prefix functions test
npm --prefix functions run build
npm --prefix functions run secrets:check:compiled
npm --prefix functions run mcp:contract:check:compiled
npm run firebase -- deploy --only functions --dry-run --project quantified-self-io
npm run firebase -- deploy --only functions --project quantified-self-io
npm --prefix functions run secrets:audit-deployed -- \
  --project=quantified-self-io \
  --region=europe-west3
```

The non-dry-run Firebase command requires explicit production approval. Firebase submits all Functions from one command, but updates are not transactionally atomic. If an endpoint update fails, correct the binding or deployment error and rerun the complete Functions deployment; do not switch to an improvised mixture of secret and `.env` configuration. The final audit must report no repository endpoint with a managed credential in ordinary environment variables, no missing or extra Secret Manager binding, and no repository endpoint missing from the deployed region.

This project previously stored provider credentials in deprecated Firebase Runtime Config under `suuntoapp`, `corosapi`, and `garminhealthapi`; empty `garminconnect` and `suunto-app` aliases also existed. All five namespaces were removed after the Secret Manager cutover. `disallowLegacyRuntimeConfig` prevents Runtime Config from entering new Function packages. Do not recreate those namespaces or add new `functions.config()` consumers.

After deployment, verify representative OAuth, webhook, background-worker, Stripe, Assistant, MCP geocoding, sleep, cleanup, and subscription-enforcement paths. Also confirm the deployed source archive contains no `.env`, `.secret.local`, service-account JSON, debug log, or emulator export.

For the subscription-time gift path, use Stripe sandbox subscriptions and test clocks before any live use. Cover monthly Basic, annual Pro, an existing trial, and a subscription with `cancel_at_period_end`. Confirm the update sends only an absolute `trial_end`, `proration_behavior: none`, and gift metadata; it must not change price items, tax settings, or the cancellation flag. A live restricted key, template seed, Function deployment, or live gift remains a separately approved production action.

## Rollback and rotation

Do not redeploy a pre-migration revision unchanged: it does not declare Secret Manager bindings and would lose access to credentials once `.env` packaging is removed. Roll back application behavior while retaining `functions/src/secrets.ts`, the endpoint bindings, and the upload exclusions, then redeploy all Functions.

To rotate a credential, add a new enabled Secret Manager version, deploy every Function listed for that name in `FUNCTION_SECRET_BINDINGS`, verify the provider path, and only then disable the previous version. Never delete the currently deployed version before replacement Functions are healthy.

## Web Push senders

`WEB_PUSH_VAPID_KEYPAIR` is a JSON object containing matching `publicKey` and `privateKey` values, shared by production and beta. `sendTestPushNotification`, `sendHistoryImportNotification`, `sendActivitySyncNotifications`, `queueActivitySendNotification`, `queueTrainingSyncNotification` and `processSleepSyncTask` bind it. Keep the private key outside all checkouts; the value-free local template lists the name. The public key is distributed through the disabled-by-default `web_push_vapid_public_key` Remote Config parameter. Follow [Web Push activation and rotation](web-push-notifications.md#configuration-and-release). Secret provisioning, redeployment and Remote Config activation require separate authorization; tests use generated synthetic keys and do not provision a cloud secret.
