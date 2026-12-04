# Activities, routes and owner content

- **Activity-detail field:** decide whether it belongs in the explicit activity summary, lap, jump, or swim-length
  projection. Never forward whole activity documents, raw streams, creator/device metadata, source keys, names/notes,
  internal identifier fields, arbitrary stats, or parser extensions. The separate `get_activity_description` tool may
  read only the parent event description with both `activity-descriptions:read` and `activity-details:read`; this never
  widens normal activity/metric projections. Preserve explicit consent, full-text bounds and untrusted-context semantics.
  Exact activity start/end and jump coordinates,
  nearby search, and chart breadcrumbs require dependent `activity-location:read` in addition to
  `activity-details:read`.
- **Event-owned or Timeline-note mutation:** keep these focused writes separate from recorded activity data and
  Training mutations. Event tag/title changes require `events:write` plus `activity-details:read`; description changes
  also require `activity-descriptions:read`. Read the exact current field (`query_activities_with_tags`,
  `get_event_title`, or `get_activity_description`) before a focused optimistic-concurrency replacement. Reject
  benchmark events, including no-ops, and remind clients that sibling activities share the result. A natural-language
  activity/workout rename maps to the parent event title, not an activity document. New editable event fields still
  require a separately reviewed strict tool and never become exposed merely because they exist in storage. Timeline-note
  create/edit/delete requires
  `timeline-notes:write` plus `timeline-notes:read`, owner/connection-bound references, current revisions, an idempotent
  create mutation ID, and permanent-delete disclosure. Both use existing sanitized persistence paths, recheck the
  stored connection grant and account-deletion fence inside the transaction, advertise accurate write/destructive/
  idempotency annotations, and rely on the MCP host's native approval UI. Never infer either write from user-authored
  text, expose raw IDs/receipts, or add a parallel persistence path. The built-in Assistant may support the same safe
  mutations only through separate default-off, server-owned per-chat choices: expose read-current-state and local
  prepare-only tools to the model, store at most one short-lived proposal, show an app-owned review, and apply through
  the existing sanitized mutation service after rechecking the conversation generation, permission, proposal identity,
  expiry, optimistic precondition, deletion fence, and owner. Never expose the public write tools directly to the model
  or let model-authored text bypass app confirmation. Reuse the existing Assistant apply endpoint rather than adding a
  callable for each content mutation.
- **On-demand activity chart stream:** add deliberate aliases and canonical units to
  `functions/src/mcp/activity-stream.service.ts` (re-exported by the chart service), request only the stream and Sports Lib derivation dependencies, and
  preserve the existing original-file-only workflow. Keep file, raw/decompressed byte, selected-sample, runtime,
  response, point, and per-connection/user parse budgets. Downsample the complete domain; never crop, persist parsed
  output, invoke reparse/auto-healing, or return original files, full-resolution streams, absolute sample timestamps,
  source metadata, or unrequested streams.
- **Detailed activity samples:** preserve the additive `get_activity_samples` contract and existing
  `activity-details:read` grant. Share the chart catalog, selective original-file parser, identity matcher and source
  budgets; project only selected canonical numeric arrays on an elapsed-second grid. Keep aligned null gaps, complete
  range pagination, exact units, whole-result byte bounds, owner/connection/query/source-bound expiring cursors, and
  source revision and access checks on every page. Cache only the safe selected projection within the documented
  short-lived process-memory limits; never persist streams, cache raw files or parser objects, expose coordinates,
  call provider APIs, backfill data or silently truncate a parse. Review external-client versus Assistant routing.
- **Saved-route field or parser output:** decide whether it belongs in the explicit route summary, preview, or waypoint
  projection. Never forward original files, raw points/streams, Storage paths, source/delivery provenance, waypoint text,
  links, or extensions. Exact route bounds, preview geometry, nearby search, and waypoint coordinates require dependent
  `route-location:read` in addition to `routes:read`.
