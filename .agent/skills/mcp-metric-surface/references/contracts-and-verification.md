# Shared MCP contract and verification

## Implementation Contract

1. Keep root and Functions on the same Sports Lib version. Confirm a new numeric class is public, enumerable from
   `DataStore`, has a stable canonical `type`, and round-trips through persisted event JSON.
2. Determine whether historical event reparsing or a derived schema bump is required. Document and test that transition.
3. Preserve the explicit IANA timezone contract for date bucketing and the legacy local-time behavior for existing
   aggregation callers that omit a timezone.
4. Treat `functions/src/mcp/metric-catalog.ts`, `functions/src/mcp/measurement-catalog.ts`, and
   `functions/src/mcp/data.service.ts` as the MCP projection boundary. Expand allowlists deliberately; do not return
   whole Firestore documents.
5. Keep OAuth scopes least-privilege: `metrics:read`, `measurements:read`, `sleep:read`, `activity-details:read`, and
   `routes:read` remain data grants. `activity-location:read` and `events:write` depend on activity details,
   `timeline-notes:write` depends on Timeline-note reads, and `route-location:read` depends on routes; the domains remain
   independent. Enforce those dependencies in consent, approval,
   refresh, bearer validation, HTTP prechecks, tool registration, and data reads. First-class measurement types must also be excluded from generic and
   per-activity metric paths so those tools cannot bypass `measurements:read`. Keep queries bounded, references/cursors
   UID-and-connection-bound, and ordinary data tools read-only. The only focused non-Training mutations are explicitly
   consented parent-event tag, title, and description replacement, Timeline-note create/edit/delete, and manual Health
   measurement create/edit/delete under independent `measurements:write`, which must
   preserve the boundaries above. The event grant does not automatically expose additional event fields: each field
   requires a dedicated tool, approval contract, projection review, tests, and documentation. Description edits also
   require the independent `activity-descriptions:read` grant.
   Training mutations must preserve the strict preview/native-approval/idempotent-apply boundary. Update OAuth metadata, consent, Settings, Help, policies, and
   `docs/mcp-server.md` when the user-visible contract moves.
6. For every new Sports Lib detail or route field, update the named MCP allowlist, add a negative leakage test for nearby
   sensitive fields, confirm historical persistence/reparse expectations, review the Firestore query/index shape, and
   document units and operational limits. A Sports Lib export alone never authorizes MCP exposure.
7. For every new or changed MCP tool or output field, update the matching entry in
   `functions/src/mcp/tool-output-schemas.ts`. Use recursively strict objects. Model optional fields only when the key can
   be absent; use nullable fields when the key is present with no value. Keep canonical units, opaque references,
   timestamps/date ranges, pagination cursors, counts, and result arrays explicit. Parent-only activity and route schemas
   must omit their location fields entirely. Do not widen a public schema from an internal object, and do not use
   `any`, `unknown`, a catch-all object, or an unconstrained dynamic map as a shortcut.
8. Keep one schema in charge of advertisement and enforcement: the registration wrapper must advertise it, validate the
   projected value before serialization, return the validated value as `structuredContent`, and emit equivalent JSON
   text for compatibility. Expected errors remain text-only `isError` results. Update the in-memory contract fixture for
   every affected tool, every derived kind, optional/nullable and pagination states, and add a negative leakage canary
   for each sensitive neighboring field.
9. Preserve the registered MCP contract in `functions/src/mcp/contracts/registered-contract.json`. Existing tool names,
   authorization-profile availability, behavioral annotations, security schemes, and input/output schemas are frozen after
   registration; use an additive tool for a new shape. Run `npm --prefix functions run mcp:contract:check` for every
   public MCP change. An annotation title matching the tool title is presentation metadata. Compatible new tools or
   metadata require the digest-bound pending change record and the documented developer refresh or published-version
   lifecycle; a pending record never overrides a breaking finding. Never edit
   the registered baseline or append-only transition history directly; use the verified promotion command.
10. Classify local-plugin follow-up explicitly. Tool names, descriptions, schemas, scopes, or server instructions require
   a deployed-server update and a rescan of the registered ChatGPT app. Plugin manifest, starter-prompt, icon, or bundled
   skill changes require `npm run plugin:sync` after validation. Server implementation changes that preserve the public
   contract do not require a plugin rebuild.
11. Treat the exported bundled-skill registry in `tools/quantified-self-plugin/plugin-tool.mjs` as exhaustive. Add a new
    skill with the official skill scaffolder, then update that registry, source and installed-tree fixtures, per-skill
    starter prompt, MCP dependency, README, and `docs/mcp-server.md` together. The source directory must contain exactly
    the registered skills, and installed validation must compare every regular file recursively and reject symlinks.

## Verify

Add or update focused tests for:

- automatic Sports Lib discovery and alias canonicalization;
- first-class measurement catalog resolution, measurement-specific value validation, timezone/DST bucketing, aggregation,
  range/work/response limits, missing history, and explicit identity/provenance exclusion;
- persistence availability and any reparse expectation;
- Training ready-state handling and identity redaction;
- planned-workout scope isolation, complete recipe/Unicode validation, field-mask leakage rejection, reference replay,
  revision/deletion/consent fences, calendar scopes, bounded pagination and complete/incomplete delivery aggregates;
- Training proposal scope dependencies, safe-operation union, opaque proposal replay, stale revision/grant/conversation
  rejection, native approval annotations on every transport, idempotent apply, standalone-create-plus-send,
  provider-failure isolation, and the absence of provider transport from preview;
- Assistant optional Training consent reset/retry generation, planned-versus-completed routing and compact untrusted-text
  evidence. Review three cases: a new workout target needs explicit MCP schema/format tests; presentation-only spacing
  needs a documented no-wire-impact rationale; provider-internal artifact metadata must stay excluded;
- exhaustive tool/output-schema registration, Ajv validation of every successful `structuredContent` result, JSON-text
  equivalence, exact Training payload-kind pairing, and generic text-only contract-mismatch errors;
- sleep safe projection and explicit raw/provider-field exclusion;
- activity-detail and route allowlists, parent/location authorization matrices, exact-coordinate redaction,
  opaque-reference binding, selective on-demand parsing, identity ambiguity, complete-domain downsampling, and every
  source/sample/runtime/point/response/rate limit;
- IANA timezone/DST bucketing;
- scope denial and query limits;
- content-write parent/scope isolation, stored-grant and deletion fencing, owner/connection reference replay denial,
  event-tag sibling semantics, stale-tag conflicts, note create/update/delete idempotency and revision conflicts,
  permanent-delete receipts, strict text/timezone validation, response bounds, and prepare-only Assistant review;
- all UI-supported manual measurement types and explicit units, canonical conversion, exact-time/offset preservation,
  pairing/context integrity, bounded pagination, imported-record denial, stale revisions and uncertain retries,
  transaction-scoped revocation/deletion, and fresh-on/legacy-off Assistant generation fences;
- consent initialization with every requested scope checked, independent-scope unchecking, parent/child removal, and
  approval as the only grant boundary.

Then run `npm --prefix functions test -- src/mcp/tool-output-schemas.spec.ts` plus the focused Functions tests,
`npm --prefix functions run mcp:contract:check`, the affected frontend tests, the Firestore rules suite when access changes,
`npm run plugin:tools`, the official skill validator for every bundled skill,
`npm --prefix tools/quantified-self-plugin test`, a fixture-ID `npm run plugin:validate` when the local package or public
tool contract is affected, and `git diff --check`. Forward-test representative prompts for every affected workflow,
missing-permission handling, and ambiguous single-domain/cross-domain routing. Do not deploy, publish Sports Lib, start
a production reparse, install the plugin into a real profile, or mutate cloud configuration as part of this workflow.
