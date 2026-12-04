# Training metrics, plans and workouts

- **Training-derived kind:** register it in `shared/derived-metrics.ts`, preserve the normal snapshot build lifecycle, and
  expose only a ready server-side snapshot. Add its exact identity-free payload schema to
  `functions/src/mcp/derived-output-schemas.ts`; the exhaustive map must fail compilation until the new kind is covered.
- **Training plans and planned workouts:** distinct from Training-derived metrics and completed activities. Review every
  planning change for MCP impact. Relevant plan/workout capabilities, lifecycle semantics, recipe fields and safe
  delivery-status changes must extend the plan-specific MCP surface in the same feature PR. Coordinate explicit
  Firestore projections, strict schemas, independent `training-plans:read` consent, owner/connection-bound references,
  revision-bound pagination and byte limits, Sports Lib unit formatting, Assistant routing/evidence, bundled Training,
  Activity and cross-domain guidance, tests and documentation. Keep detailed behavior in `docs/mcp-server.md` and
  `docs/training-workspace.md`; distinguish implementation from deployed/registered-client availability.
  Never forward whole records or automatically expose new stored fields. Preserve registered schemas using the
  compatible additive-tool lifecycle when a shape cannot safely change. Keep private delivery fields private.
  Keep upcoming-session reads chronologically ordered by calendar date with a stable opaque continuation. Use bounded
  bulk reads for exact completion reviews instead of forcing one tool call per workout. Provider-compatibility reads
  may expose only versioned local exact/degraded/unsupported mapping issues; they must not read connection authority,
  private mapping digests, ledgers or provider APIs, and must not imply approval, delivery or watch receipt.
  Keep every manually mirrored workout recipe discriminant behind an exhaustive compile-time coverage map and fixtures
  that JSON-round-trip each shared variant through public read and write validation. A shared-model addition must fail
  closed until its MCP schema, formatting, Assistant/plugin authoring guidance, contract digest and tests are reviewed;
  never make the coverage map an automatic field-exposure mechanism.
  Keep shared MCP/Assistant authoring guidance and bundled workflows explicit about source-unit legends, ordered
  work/recovery repeats and typed numeric targets: notes/titles and schema-valid writes do not prove prescription
  fidelity. Preview recipe shape from validated structure, never infer it by parsing authored text. Preserve bounded
  summaries and paused/activation disclosure; verify saved recipes against the source with bounded read-back coverage,
  distinguishing sampled checks from full verification. Ambiguity needs clarification, not invented prescriptions.
  Narrow literal title-conflict checks can reject contradictory proposals, never supply or rewrite a recipe. They
  are not source verification; do not parse notes into executable fields or block unchanged legacy recipes on a date/
  scope-only edit. Keep the representative first-batch and actual numeric-value review in both client workflows.
  Next-step offers must distinguish paused-plan activation (including previous-plan pause and existing opt-in resumption)
  from new service consent. Ask for explicit services/timezone; ambiguous assent never grants both actions. Reuse bounded
  current evidence, existing permission recovery and preview/approval paths; do not add onboarding writes or polling.
  Read extensions use `training-plans:read`. New mutation capability is never implied: it must fit the explicit safe
  Training lifecycle, use the independent `training-plans:write` or `training-delivery:write` child scope, enter one
  bounded preview, bind owner/connection/grant/revision/expiry, and expose an idempotent apply as a separately
  approval-gated write tool with accurate annotations. The external MCP host owns its native approval UI; do not use MCP
  elicitation solely to reconfirm a fully specified write call, and document that server code cannot detect a client's
  automatic-approval setting. User guidance must also call out unattended connector modes such as Claude Research and
  tell users to disable Training write tools there when per-call review is required. The built-in Assistant may expose
  preview to the model but never apply; app-owned confirmation must
  recheck its server-owned conversation generation. Provider actions reuse the server delivery command and Pro/readiness
  gates, never accept credentials or remote IDs, and return independent outcomes without rolling back authored data.
  Permanent workout deletion, plan deletion, history restore, inferred completion and new provider actions require a
  new explicit contract decision rather than silently widening the existing union.
  Record a genuine no-impact rationale in verification notes. If relevant coverage must be deferred, create or
  reuse a focused #583 subissue, add/verify it in Project 2, and reference it before declaring completion.
  Existing read/write coverage does not authorize wider consent, additional mutations, provider transport calls or deployment.
