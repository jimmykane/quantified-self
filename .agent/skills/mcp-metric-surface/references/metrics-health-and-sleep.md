# Metrics, Health and Sleep

- **Sports Lib numeric event stat:** the MCP catalog must discover it from the public `DataStore`, canonicalize it through
  `DynamicDataLoader`, and expose it only when that canonical stat is actually persisted for the user. Do not add a second
  hand-maintained metric registry.
- **First-class body measurement:** keep the automatic numeric Sports Lib catalog authoritative for class existence,
  canonical type, unit, and numeric validation. Add a deliberately allowlisted semantic entry in
  `functions/src/mcp/measurement-catalog.ts` only when the value is meaningful and safe as a personal measurement.
  Preserve identity-free date buckets; never expose exact source timestamps, event/activity identity, names, labels,
  provider/device metadata, or source provenance. Update consent, Help, Policies, the public MCP page, and focused
  catalog/query tests in the same change.
- **Manual Health measurement management:** independent `measurements:write`, not historical `measurements:read` or
  `health:read`. Deliberately cover the UI's manual types with exhaustive type/unit maps, exact observation instants,
  owner/connection/grant-bound references, paired blood-pressure values and VO2 metadata. Reuse the existing Health
  mutation service with transaction-scoped connection/conversation and deletion fences; never edit imports or expose
  provenance, internal record IDs or deletion receipts. Preserve stable-create UUIDs, revision conflicts, permanent-delete
  disclosure and native external-host approval. The Assistant uses prepare-only tools and the existing app Apply path;
  its independent manual-measurement choice defaults on for fresh/New chat, while legacy missing flags stay false.
  Changes require coordinated schemas, projections, Assistant review/evidence, consent, bounds, bundled guidance,
  tests, documentation and digest review. New shared fields never become public automatically.
- **Recorded Health metric:** extend only the explicit public allowlist in `functions/src/mcp/health.service.ts`.
  Preserve `health:read`, the additional Body measurements grant and identity-free date buckets for body composition,
  and the separate Weight/Sleep contracts. Keep sample parent-revision checks, source-separated semantics, Sports Lib
  display/unit preferences, read/output bounds, and strict negative leakage fixtures. Never resolve Sleep references
  through Health permission or infer permission for new sensitive metric families from a shared catalog addition.
  Native exceptions require an exact provider/metric/unit/semantic allowlist and explicit native-labelled output;
  Garmin Body Battery points must never be relabelled as a canonical percentage.
- **Sleep field or provider:** update the normalized contract in `shared/sleep.ts`, then deliberately decide whether it
  belongs in the MCP safe projection. Never forward provider user/session identifiers, provider payloads, raw stage
  intervals, or raw HRV, SpO2, or respiration samples.
