# Functions Agent Instructions

Read the [root instructions](../AGENTS.md) first.

Functions-only rules:
- For access control or sensitive data changes, follow the [Firebase access review skill](../.agent/skills/security-review/SKILL.md).
- For account cleanup or deletion-safe writers, follow the [Firestore cleanup rules](../.agent/rules/firestore-recursive-delete-cleanups.md).

Use the [local build and emulator workflow](../README.md#4-build-functions-and-start-the-emulators).

- Local operational scripts use `src/scripts/register-local-env.ts` as their explicit preload. Importing the loader
  alone must not read a personal profile. Keep hosted-Auth signing on the external key path without replacing the
  default Admin app's ADC; test local signing, CLI user ADC, missing overrides and deployed/Auth-emulator exclusions.

- In concurrent fan-out specs, bind recipient-specific mock outcomes to the recipient/job ID. Async work such as
  queue-ID hashing can reorder calls; assert exact recipients and canonical IDs without depending on call position.
  Cover partial success for either recipient and both binding orders.
- In MCP contract specs, split growing multi-tool transport/authorization matrices into named per-tool cases.
  Preserve every transport, scope-denial, identity-injection and private-field assertion, with cleanup per case.
  Keep transport request loops bounded per case; do not raise global timeouts to accommodate registry growth.
- For activity import/upload parser failures, check `quantified-self-io-debug-files` before asking for originals.
  Follow `../docs/provider-integration-guide.md#failed-file-debug-captures` for prefixes and log correlation; capture
  is best effort, not guaranteed. Inspect metadata first and keep any authorized private-file downloads in temporary
  storage, never in the repository, fixtures, logs, commits, or PR attachments. The bucket's intended 14-day lifecycle
  expiry is defined in `../storage.debug-lifecycle.json`; verify live configuration instead of assuming it is applied.
- Always persist the real Firebase UID on account mail when it is created, and preserve it through retries and
  updates. Prefer an inert top-level `uid`; existing `toUids` and `marketing.uid` ownership are supported too.
  This includes registration, subscription, confirmation, marketing, CSV and manual/test senders. An email address
  or UID embedded only in the document ID is not a substitute for an ownership field. Never add `toUids` just as
  metadata if it changes delivery recipients; use `uid` instead.
- Account mail must also include `expireAt` using `TTL_CONFIG.MAIL_IN_DAYS`. Apply the shared deletion guard inside
  account-mail write transactions; deletion confirmations deliberately follow Auth deletion. Tests for changed
  mail writers must assert UID ownership and expiry. Auth lookup failures must not silently produce unattributed mail.
- Mail account cleanup is UID-only: do not reintroduce email-address matching. Historical email-only records are
  outside its completion scope, even when they lack TTL. An explicitly selected external test inbox with no app
  account may omit UID, but must retain expiry; never invent a UID for a non-account recipient.
- Mail-related tracking/deduplication records that retain recipient data must also carry UID ownership and expiry,
  and participate in explicit UID-based account cleanup. A mail document's TTL does not remove a separate tracking
  record; never assume an `expireAt` field activates TTL for another collection.
- When adding or renaming a Function credential, register it with `defineSecret()` in `src/secrets.ts`, bind it only to
  the endpoints that require it, keep `.secret.local.example` and `docs/function-secret-management.md` current, and run
  `npm --prefix functions run secrets:check`. Never generate `functions/.env` in CI or permit local environment, secret, service-account,
  debug, or emulator-export files into the Function upload archive.
- Every new deployed Function must use Frankfurt (`europe-west3`). Use `FUNCTIONS_REGION` from
  [shared/functions-manifest.ts](../shared/functions-manifest.ts) for Gen 1 and Gen 2 declarations. Keep callable routing,
  Cloud Tasks destinations, Hosting rewrites and region-filtered monitoring aligned with that region where applicable.
  The complete entrypoint check enforces the Frankfurt region for every exported Function.
- For every new deployed Function, add its export to `src/full-entrypoint.ts` and a direct owner-module loader to
  `src/function-target-loader.ts` before deployment. Extend the loader spec and `src/scripts/check-entrypoint-loading.ts`
  to prove single-target loading and preserve its trigger, region, memory, retry, timeout, concurrency, and secret options
  where applicable; run the entrypoint check and cold-import benchmark. If isolation is unsafe, document the specific
  exception and memory plan in the same change instead of silently leaving the new target on the full entrypoint.
