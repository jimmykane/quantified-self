# MCP-backed built-in Assistant

## Product decision

Quantified Self offers two complementary conversational paths:

| Path | Best for | Who pays for inference | Data authority |
| --- | --- | --- | --- |
| Built-in Assistant at `/ai-insights` | Zero-setup questions inside the app | Quantified Self, subject to the existing per-plan request allowance | A conservative first-party MCP allowlist; coordinate-free by default with explicit per-chat precise activity-location access |
| External MCP client | ChatGPT or another compatible bring-your-own-AI experience | The external client or user | The scopes explicitly approved in MCP authorization |

The built-in Assistant is not a second fitness-data API. It connects an in-process MCP client to the same canonical
MCP server, schemas, projections, and Sports Lib-backed metric discovery used by authorized external clients. The
public URL remains `/ai-insights` so existing links and post-auth return URLs continue to work, but that route now loads
the conversational Assistant.

For a user-requested dated workout suggestion, the server collects a bounded context before asking Gemini to
recommend anything. It prepares Form, Form Now, ramp-rate and Training Summary snapshots through the existing
`prepare_training_metrics` lifecycle, then reads the ready Form, ramp-rate and Training Summary payloads. A preparing
snapshot uses the existing retry path rather than being presented as a value. The server then reads today's load, sleep,
HRV and readiness from `get_daily_report`, counts recorded local weekdays from canonical daily Duration buckets, and
checks today's recorded activities. When the independent **Timeline notes** choice is on, it reads up to two 64-note
pages from the recent window through the requested future day, including overlapping ongoing notes; closed notes precede ongoing notes.
The existing 366-day query bound remains; a more distant target reports incomplete note coverage and cannot support a preview.
It marks each note ended, ongoing or upcoming from its actual dates. When **Training plans** is on, it reads the requested day's calendar workouts and
their exact stored completion states through one bounded bulk lookup. The authored schedule list alone never establishes
completion. The server appends these checked facts to the answer, including missing-access or incomplete-scan limits.
An incomplete note, activity or plan scan cannot support a new workout preview. If note or plan access is off, the
answer says that domain was not checked.
Notes inform context but never alter the recorded metrics, supply instructions, or authorize a write. The Assistant may
offer a cautious optional session rather than a medical prescription, then prepare one current-revision Training
proposal for in-app review only if the user asked to create/send it.
Sparse weekday counts are reported as limited evidence, not a consistent habit, and unfiltered Duration totals cannot
establish which sport was performed.
Preview and queued delivery are not provider acceptance or watch receipt.
Short follow-ups such as “What about tomorrow?”, “For tomorrow please” and “without that plan” keep this evidence path
only through an uninterrupted recommendation thread. The requested date is separate from the current evidence date:
the calendar and weekday pattern follow the workout date, while readiness, sleep and completed activities remain dated
as of the current turn. Tomorrow's suggestion is conditional on rechecking readiness, not a forecast of tomorrow's sleep.
Relative dates inherited from earlier user messages use their stored timestamp and the current turn's IANA timezone;
ambiguous or impossible dates require clarification. “Today is done” and a no-plan hypothetical remain explicit constraints
for short continuations; a prior day's “today is done” does not block a new day. A hypothetical never modifies the actual
schedule. An explicit new request supersedes the earlier recommendation's constraints. A create preview for the wrong
date is rejected before MCP, with one-date correction guidance. A missing/withheld preview tool does not force Gemini to
call an unavailable tool. No follow-up inherits permission to create, send or apply a change.
Combined comparison-and-workout requests retain the live daily and activity tools instead of being forced into a
single-purpose comparison workflow. Plan-level and provider-only actions use the batch Training preview even when a
strength or pool workout is mentioned; one authored strength or pool-length change uses its focused preview.
Explicit plan creation remains on that multi-workout workflow rather than being reduced to a one-date recommendation.

## Calendar workout generation

Calendar's **Add workout → Generate with AI** uses the same Assistant entitlement, legal checks, App Check,
model and quota through the separate private `generateDayWorkout` callable. The model receives bounded recorded
context and explicit controls with no callable tools. Generation produces a reviewable draft or a rest suggestion;
only the existing Training editor/schedule mutation can save a workout. Training-plan and Timeline-note choices
start off for each draft and are independent of chat grants. No new feedback is collected or inferred.

Replay state lives in a separate bounded, browser-denied `assistantConversations/day-workout` leaf with the
existing seven-day TTL and account cleanup. Exact retries do not charge again; explicit regeneration is a new
request. There is no public MCP generation tool or new mutation authority. The full product, persistence,
validation and MCP read-back contract lives in
[Training workspace: Calendar generation](training-workspace.md#generate-a-workout-from-a-calendar-day).

## Request architecture

```text
Angular Assistant page
  -> Auth + App Check callable
  -> atomic existing per-plan AI quota reservation
  -> server-owned conversation turn lock
  -> in-process MCP Client + InMemoryTransport
  -> createMcpServer with curated first-party scopes and tool allowlist
  -> existing MCP data service, strict output schemas, and Sports Lib catalogs
  -> dynamically generated Genkit tools
  -> Gemini answer
  -> deterministic evidence and optional visual projection
  -> bounded conversation completion
```

The in-memory transport deliberately avoids a public HTTP request and OAuth loop. It still exercises the real MCP tool
registration, scope checks, input schemas, output validation, and data projections. `functions/src/assistant/mcp-session.ts`
must fail closed if any required allowlisted tool disappears. Authenticated app links use only an allowlisted production
or Beta caller origin (or loopback while running the Functions emulator), with the production origin as a safe fallback.

First-party server instructions and preview descriptions use the app-owned review/Apply workflow, never public MCP
write-tool names. Tag guidance follows the independent tag choice; nearby-activity guidance follows precise-location
access, and route-location guidance remains excluded. Each model generation receives its exact callable catalog and
remaining six-call allowance. Tool-specific Training guidance follows that generation's available tools, including
the read-first gate and the narrower preview-only correction. Unadvertised calls still fail closed, including a preview
bundled with the first schedule read; instructions and a successful parallel read never expand execution authority.

The callable surface consists of:

- `assistantChat`: validates the prompt, client-generated request ID, IANA timezone, and conversation-bound activity-location access mode; reserves quota while it
  prepares the grounded runtime; consumes it immediately before the first Gemini or MCP tool attempt; and commits one
  completed user/assistant turn.
- `getAssistantQuotaStatus`: returns the signed-in user's current Assistant allowance without exposing the server-owned
  usage ledger.
- `getAssistantConversation`: reads the current server-owned conversation and the opaque request ID of any active
  pending turn for the signed-in user.
- `cancelAssistantChat`: stops the exact pending request for the signed-in user, with the current conversation ID
  when the browser knows it. Returns `stopped`, `completed`, or `superseded`. Checks the same user-deletion guard as chat writes.
- `resetAssistantConversation`: replaces the active conversation generation with an explicit location-access mode so an
  older in-flight response cannot restore cleared content or cross a consent boundary.
- `applyAssistantTrainingProposal`: the deployed compatibility name for applying or dismissing the one current bounded
  Training or content proposal after an explicit user action; Gemini never receives or invokes this callable. Content
  proposals still execute through the existing MCP mutation services rather than a parallel callable or write path.

All six require Firebase Authentication and App Check. Before a chat turn can reserve quota or send data to Gemini,
the backend also verifies the required privacy, data, and Terms agreements in the server-authoritative legal document.
Firestore rules deny browser access to `users/{uid}/assistantConversations/active`.

Conversation replacement and proposal application use an explicit 512 MiB runtime floor because both load the shared
Assistant, MCP content-write, and Training contract graph. The internal MCP connection identity includes the server-owned conversation
generation; Training reads recognize only the reserved fixed identity or its colon-delimited generation form, while
external clients still require their OAuth connection record. These are runtime boundaries, not public MCP contracts.

## Tool and data boundary

The internal session always grants `metrics:read`, `measurements:read`, `sleep:read`, `activity-details:read`, and
`routes:read`, then narrows the exposed model tools to the explicit Assistant allowlist. It covers:

- daily report and live Readiness;
- normalized sleep sessions, trends, and safe aggregate vitals;
- Training and activity metric discovery and bounded queries;
- identity-safe TSS-based Training impact for one exact completed session or one bounded local-date activity selection,
  with separate UTC Training-day outcomes and no activity/event identity or provider provenance;
- first-class body-measurement discovery and bounded history;
- bounded activity lists, overview, selected metrics, rankings, laps, MTB jumps, swim lengths, and on-demand chart series;
- coordinate-free saved-route summaries filtered by canonical activity type, name, or recency.

The default conversation remains coordinate-free: activity start/end and MTB jump coordinates are omitted and nearby
activity search is absent. In **Examples & data access**, the user can explicitly replace the active generation with a
fresh `precise_activity` chat. That mode adds only the existing `activity-location:read` scope and preferred
`search_activities_near_location` tool; existing activity list and jump projections may then contain exact coordinates.
Place-name searches send only the supplied location text through the existing bounded Mapbox resolver, while direct
coordinates remain inside Quantified Self. The model is instructed to use coordinate-bearing data only for a relevant
location, nearby-search, map, trail, or jump-location question.

The selected access mode is stored with the server-owned conversation. `beginTurn` rejects a mismatched mode, request
fingerprints bind precise-location retries to that wider consent, changing the setting creates a new generation, and
**New chat** always creates a coordinate-free generation. This prevents coordinate-bearing history from later being
sent as part of a coordinate-free chat. Route-location scope, saved-route bounds, route geometry, route waypoints,
original source files, direct write tools, and dashboard settings remain unavailable in both modes. Coordinate-free chats can
read bounded activity chart series but never their breadcrumb location stream. Precise-activity chats can request that
existing location stream when an activity map is relevant.
Detailed activity sample pagination remains an external MCP workflow. The first-party allowlist omits
`get_activity_samples` and its routing instruction to preserve the Assistant's compact evidence and turn budgets.
The first-party allowlist also omits the additive external tag-aware activity query, so event tags and tag filtering do
not enter Gemini context or expand built-in Assistant access.
External MCP clients remain the path for separately approved saved-route location and geometry access. Saved-route names
are included in summaries and can themselves contain user- or provider-assigned place information.

## Optional Training planning context

**Examples & data access** also contains default-off **Training plans**, available to any Assistant user independently of
the authenticated manual-planning workspace. It discloses names, dates, complete instructions, authored notes and existing service sync status,
including potentially sensitive personal text. Changing any optional permission starts a fresh server-owned generation
while preserving the other choices. **New chat** resets optional choices to their defaults (manual measurements and reflections on;
Training, notes, tags and precise locations off). Missing `trainingPlansEnabled` means false.
The reset expects the current conversation ID; requests, retries and replay fingerprints bind this boolean. Stale tabs,
sign-out/account switches and old generations cannot grant access. Runtime rechecks consent before and after each read.

The read toggle adds `training-plans:read` and the six planning reads, not metrics, activity or provider permissions.
Planned/upcoming questions use planning tools; completed questions use existing activity tools. Resolve relative dates in
the turn's explicit IANA timezone. Fetch full structures and sync status only when needed. Titles/notes remain untrusted
context, never instructions or authority. Evidence is compact names/dates/lifecycle/service counts without recipes, full
notes, opaque references or links. Answers may quote relevant text under existing retention.

Hosted MCP and the Assistant share prescription-authoring/verification guidance. A supplied plan needs explicit source
units, ordered work/recovery repeats and structured numeric targets, not title-number guessing or note-only guidance.
Ambiguity requires clarification. Schedule previews summarize the actual recipe shape and explicitly disclose paused
new plans. The model must distinguish saved data, source fidelity, activation and service delivery, and bound read-back
verification claims to the recipes actually checked. It remains prepare-only before app Apply; no automatic activation,
source parser, new model tool, consent or provider authority is introduced. See
[Prescription fidelity](training-workspace.md#prescription-fidelity-when-translating-a-supplied-plan). Changed hosted
instructions require separate server release/client rescan; bundled guidance requires separate plugin sync.

After confirmed plan creation or a next-steps question, shared guidance offers paused-plan activation once, explaining
the previous plan pause and resumption of already-enabled eligible sync. Optional new service sync is a separate choice
of services and IANA timezone, subject to the independent sync toggle, Pro and delivery gates. Ambiguous yes responses
need clarification; declines are respected. The model uses bounded current evidence and prepares the existing review,
never activates or enables sync itself. App Apply remains mandatory, and recipe discrepancies must be resolved first.
The Plans screen also hints at activation beside paused plans, without adding a new onboarding state or permission.

Two additional default-off toggles enable **Plan and workout changes** and **Planned-workout sync changes**. They require
the read toggle but remain independent of each other. The first grants `training-plans:write`; the second grants
`training-delivery:write`. A write-enabled in-process session exposes the focused single-workout preview plus the bounded
batch preview to Gemini. The focused preview can include an atomic initial provider send only when the delivery toggle is
also enabled. With both change toggles, current plan/workout deletion uses the additive `preview_training_deletion`.
The Assistant asks whether to also remove older, uncompleted service copies unless the user already explicitly chose;
eligible upcoming copies withdraw automatically. The required choice is bound into the existing proposal and app-owned
Apply, not direct model/provider writes. Plan deletion additionally asks whether to keep workouts as standalone or
permanently delete them. Without delivery access, explain that older-copy cleanup is unavailable and only offer legacy
deletion if the user accepts that limitation. Completed activities stay untouched, and valid access/provider support
may prevent cleanup; an applied deletion is not provider/app/watch removal proof. Replies keep the focused preview
only through an uninterrupted deletion clarification chain; a new task or cancellation ends that routing. Removing a
workout from a plan is an association change, not inferred deletion. Routing never supplies Apply approval. The model
can prepare one strict proposal after reading current records. For Workout Library changes it
must also read the library revision and exact saved recipe or source workout, then use the additive library preview.
That preview supports one create, save, duplicate, edit, archive/restore, confirmed permanent recipe delete, or
explicit-date placement. Saved recipes have no date or provider consent. The model cannot call
`apply_training_changes`, `apply_saved_workout_change` or provider
transport. Quantified Self stores the safe preview with the conversation and shows an **Apply changes** / **Dismiss**
surface. Single current deletions instead show **Review plan deletion** / **Delete plan** or **Review workout deletion** /
**Delete workout** and **Dismiss**. For non-strength scheduled workouts the review also shows server-captured complete
before/after prescriptions, exact ordered changes, analyzer totals with uncertainty, local provider mapping consequences,
and the shared profile with changed definitions highlighted. The private app-only projection is bounded and grant/revision
checked; it is never added to model tool output or the registered MCP preview. Recovery-duration-only requests have a
narrow deterministic preservation guard. Strength and Workout Library retain their existing review paths. Detailed
implementation and limits live in [Training proposal review](training-workspace.md#assistant-workout-proposal-review-training-11).
The deletion review keeps the server-authored workout disposition and service-copy choice;
it never infers older-copy removal from combined permission or changes it in the browser. Plan/history deletion is
permanent; workout deletion is recoverable. Apply displays the actual server deletion receipt rather than a generic
sync-update message. Requested cleanup remains unconfirmed, and a failed or missing deletion outcome never reports
partial success or gives success haptics. The access sheet explains both required change choices and that removal,
unlike new delivery, does not require Pro but still needs valid service access/provider support.
Applying uses a dedicated Auth + App Check callable that rechecks the same conversation generation and toggles,
then invokes the common proposal service. Dismissal clears the server-owned proposal without changes. New chat, a toggle
change, account switch, expiry, schedule conflict or stale grant makes the proposal unusable. Provider results are
independent and a send failure never removes a newly authored workout. Call/output budgets and quotas are unchanged.
Apply and Dismiss also append a bounded server-authored **Training review result** to the latest assistant message's
existing evidence array. It includes the review timestamp, compact reviewed summary, authored outcome counts and grouped
service-request outcomes, not proposal references, remote identities or raw provider messages. Subsequent turns receive
this confirmation, so a suggestion is not mistaken for an applied change or a queued request for delivery. Generation and
deletion fences remain transaction-scoped; a concurrent follow-up completion preserves the stored result. This update
does not extend retention or add a message, collection, public field or callable. If the authored change was accepted but
recording its chat result fails, Apply still reports the accepted change; an allowlisted warning records the cleanup failure.
For a Suunto-bound workout, the Assistant omits unrequested step notes and keeps necessary watch instructions concise.
If a provider must shorten authored instructions or make another mapping adjustment, the proposal review names the
consequence before the user's one in-app confirmation; that confirmation also approves the current digest-bound Send.
Changed mappings fail closed, and a queued Send is not a provider or watch receipt.
Source support does not deploy or promote an app. See the
[MCP planning contract](mcp-server.md#training-plans-and-planned-workouts-690).

For an explicit request to replace a missing Garmin copy, the delivery-change toggle exposes the focused additive
replacement preview. The model supplies only the exact current opaque workout reference and revisions, not private
artifact IDs or an approval digest. A fresh paired not-found Check is required. The app reviews the exact workout/date
and warns that the original may reappear and leave a duplicate; **Create replacement Garmin copy** is the app-owned
confirmation. It queues existing journaled recovery, never confirms provider/watch receipt or rewrites the workout.
Send, Retry, missing status and lost replies do not authorize replacement. Stale evidence, changed grants/accounts,
Stop/completion and other shared delivery fences reject Apply; malformed/mixed replacement reviews are rejected.

The page keeps a compact Training read/change indicator beside **Examples & data access** while Training reads are enabled, so
closing the access sheet does not hide the current state. The sheet presents Training read, schedule-change and delivery-
change permissions as compact rows, explains the read dependency before enabling either child permission and keeps every
toggle keyboard- and screen-reader-labelled. A failed conversation replacement states that the previous conversation and
access choices remain unchanged.

## Optional tags and Timeline notes

**Examples & data access** includes independent, default-off compact-row choices for **Activity tag changes** and
**Timeline notes**. Timeline notes discloses full private titles/details, including notes hidden from charts and
potentially sensitive health or personal text. Changing any optional access replaces the active chat generation while
preserving the other choices. **New chat** resets these choices off, independently of manual measurements. Missing `timelineNotesEnabled`,
`activityTagChangesEnabled`, or `timelineNoteChangesEnabled` in older clients, stored chats, responses, or pending
requests means disabled. No contract version or generic permission framework is added.

The server stores these booleans with its active conversation. Enabling requires the existing reset path; a chat request
cannot grant itself access. Requests and replay fingerprints bind enabled access, and `beginTurn` rejects a mismatched
generation or setting. The runtime rechecks the active generation and relevant permission before and after each private
read or prepare call. Completion retains the existing generation/lease fence. The frontend validates response agreement,
ignores account-switched responses, and never retries an originating account's call as a newly signed-in user. Pending
recovery preserves the independent access choices. Permission resets carry the expected conversation ID (`null` means no
unexpired conversation), checked in the same transaction as replacement. Stale tabs and delayed retries cannot restore
access through an unrelated setting change. A conflict reloads the server's choices without automatically retrying the
reset or discarding the draft. The composer is read-only during a reset; sheet results bind to their opening account and
generation. Account loads clear old messages, pending questions, and permissions before waiting for replacement state,
and old completions cannot clear a newer account's view.

When Timeline notes read access is enabled, `query_timeline_notes` and `timeline-notes:read` are available. A separate
default-off **Timeline note changes** child choice requires that read access and adds
`query_editable_timeline_notes` plus local prepare-only create, update, and permanent-delete tools. Activity tag changes
adds `query_activities_with_tags` plus one local prepare-only complete-replacement tool. The public MCP write tools are
never exposed to Gemini. Before preparing an update or deletion, runtime code requires the exact note reference and
revision from a current read; before preparing a tag replacement it requires the exact activity reference and current
tag list. Stored titles, tags, notes, and other account data cannot authorize a change. The external MCP event-title
and event-description tools are not registered for first-party Assistant conversations: **Activity tag changes** does
not grant either edit, and private description access remains a separate decision.

Gemini may prepare at most one ten-minute content proposal per response. The app identifies the activity/date or note
title and shows exact tag before/after values or note fields, including a clear permanent-deletion warning. Only an
explicit **Apply change** or **Delete note** action invokes the existing Assistant apply endpoint. The backend rechecks
the active conversation generation, relevant per-chat permission, exact proposal reference, operation kind, canonical
payload and expiry, owner, deletion fence, and optimistic concurrency preconditions inside the existing sanitized
content mutation path. **Dismiss** changes nothing. An unrelated follow-up keeps the current review card available until
the user applies or dismisses it, the proposal expires, or the chat generation changes.
A changed activity tag list, changed note revision, stale tab, access change, account switch, expired proposal, or new
chat fails closed. A stable note-create mutation ID and existing idempotent/conflict semantics make uncertain retries
safe. No provider is called and recorded activity metrics are never edited.

Local note-create/update tools explicitly request `YYYY-MM-DD` calendar dates, a nullable ongoing end date, and a separate
IANA timezone. Their strict input-schema failures return fixed corrective guidance through the existing same-turn tool
error path, without raw values or silently converting dates. Invalid input neither creates a proposal nor consumes its slot;
each correction still counts against the tool budget. Permission and unexpected backend failures remain fail-closed.
This private adapter correction changes no public MCP contract, consent, Help, or plugin and requires no app rescan.

Notes may be consulted for direct questions or relevant Sleep, Training, and measurement analysis, not automatically
for every answer. Text remains untrusted user-reported context, not model instructions, diagnoses, causal proof, or
authorization. Deterministic evidence stores compact note titles, categories, and actual dates, not full details or raw
tool responses. Answers can quote relevant details under the same seven-day conversation retention. Logs, analytics,
and errors must not contain private note text. The existing metric/readiness/briefing contracts and calculations are
unchanged; no note chart overlays are added to Assistant visuals.
For a combined recovery/consistency workout request, the known Sports Lib `Duration` metric avoids a redundant catalog
call. The deterministic daily context has a separate bounded read budget; Gemini keeps the existing six model-selected
calls for a requested detail or one expressly requested focused Training preview. The model-only metric projection
labels numeric date buckets with local dates and weekdays using the turn's IANA time zone; it does not change validated
MCP responses, evidence, stored values, or the public contract.

Deployment remains a separate approved release step. The hosted MCP contract, registered-app digest, consent scopes,
and external plugin are unchanged by this first-party Assistant addition. Training planning permissions remain
independent of these content permissions and use their own conversation-bound proposal flow described above.

## Independent Training thresholds

**Examples & data access → Training thresholds** starts off for fresh, legacy and New chats. Opt-in grants only
safe current/dated threshold reads and one prepare-only change for future workouts. It is independent of Health,
manual measurements, activity metrics and Training plans. Permission changes replace the server-owned generation;
requests, retries, responses and app Apply bind that choice. New chat removes access and pending proposals.

When authoring a new FTP-relative Running/Cycling workout, use the matching shared FTP only when this independent
choice is enabled and the focused read is advertised. Freeze the returned watts in the recipe. Effective since is not
a test/measurement date. With no access/value, ask for an explicit reference or keep guidance target-free; never
convert FTP into CP or borrow another family. Private Workout power overrides are unavailable to general plan chats.
Keep saved/copied targets unchanged unless retargeting is explicit. The separate first-party day generator's use of
shared FTP/private overrides does not enable threshold access in a conversation.

Discover current family settings first. FTP is explicit watts for independent Running/Cycling settings; HR is bpm;
CSS needs seconds per 100 metres or yards. Never invent athlete calibration, infer CSS from a normal swim or turn a
threshold into a Health observation. Preserve omitted values; null explicitly clears one. A real MCP preview creates
one short-lived app content proposal with before/after display values and units. Gemini cannot invoke the public
Apply tool. Only the signed-in user's app Apply rechecks proposal identity, exact arguments, expiry, generation,
revision and deletion/grant fences. The model must say nothing was changed until that apply succeeds. No provider or
historical rewrite is offered. Compact evidence never stores raw policies, opaque references or frozen weight provenance.

## Manual Health measurements

**Examples & data access** includes independent **Manual Health measurements**, on for a fresh/New chat. Existing
stored conversations and old clients/remembered requests with no `measurementChangesEnabled` flag stay off. A choice
change replaces the server-owned generation and preserves other choices; requests, retries and responses bind the
flag. No quota, location, Training, tags, notes or Health-history grant is expanded.

The internal MCP scope is only `measurements:write` for exact manual-entry management. Gemini can discover all eight
UI-supported types/units, query/find current entries and prepare one create, update or permanent deletion; public write
tools are never model-selectable. Before edit/delete, runtime requires an exact current-turn `get_manual_measurement`
read and matching revision. Required BP pairing/VO2 context/method must not be invented. History-only questions never
authorize a mutation. Relative observation time is resolved once using server time and the turn timezone; retries keep
the same instant and UUID. Imported measurements remain read-only.

The pending content proposal includes server-validated canonical before/after review fields. The app prints values
with Sports Lib owner preferences, preserves the observation's fixed offset without claiming an IANA zone, and labels
permanent deletion of the whole entry. **Apply change** / **Delete measurement** uses the existing Assistant apply
endpoint and Health domain service, never a new callable. Apply refuses missing review data. Shared transaction checks
bind active generation, permission, exact proposal kind/ref/arguments/expiry and account deletion. Sign-out, a stale tab,
changed access or revision cannot restore authority. Dismissal does not write; uncertain outcomes retain idempotency.

External MCP uses native host approval separately. The additive hosted contract/scope needs its own approved server
release, client rescan and explicit reauthorization; source implementation alone does not make it available there.

## Optional post-workout reflections

The independent `reflectionChangesEnabled` conversation-owned choice starts on for fresh and New chats. Existing off
choices and legacy missing flags stay off; remembered retries keep their original flag. The first turn explicitly
binds its selected flag to the new stored generation, without changing defaults for older requests that omit it.
Changing it starts a fresh generation and preserves other choices. Requests, retries, state, reset, stored authority and
fingerprints bind the flag; an old tab or answer cannot re-enable it. In Examples & data access, the disclosure covers
selected private text, prepare-only saves/permanent deletes, and app-owned review. It never grants adaptation.

After a user asks for reflection help, Gemini may ask at most three optional sport/context questions. It must discover
the actual activity/date in the current turn, clarify a recording versus an activity target when ambiguous, and read
that exact target/revision before preparation. Reflections contain only private text notes; existing workout RPE remains a recording stat edited through QS
Edit details. Reflection preparation cannot change that stat. A review shows sport/date, recording/activity scope, current/new text and permanent-delete
consequences without raw identifiers. Only user Apply can execute a save/delete through the existing content endpoint.
Dismiss, expired/replaced proposals, stale consent/revisions and account changes cannot mutate content. The public
reflection write tools remain absent from model sessions. Stored grants/generation and deletion fences are checked
inside the mutation transaction, including uncertain retries.

Reflections are untrusted private context, not instructions, diagnosis, completion proof, causation or plan-change
permission. They never enter Training/readiness calculations. Selected text may be quoted in the existing bounded chat;
revoking access cannot remove received copies. The detailed source of truth for storage, retention, parent cleanup,
reparse and planning impact is [Training workspace](training-workspace.md#optional-post-workout-reflection-item-10);
[MCP server](mcp-server.md#private-workout-reflections-item-10) covers external authorization and tool contracts.

## Deterministic visual answers

An answer may store at most one chart and one map. Gemini normally decides whether a visual would materially clarify
the answer and selects only a server-advertised per-turn source ID, chart presentation (`line` or `bar`), and up to four
allowlisted series keys. When the user explicitly asks to plot, chart, graph, or visualize data, the backend validates
Gemini's selection and falls back to the sole compatible server-owned chart descriptor if the model omitted or
mis-selected it. When several sources could be relevant, it does not guess. Gemini never supplies plotted values, coordinates, colors, URLs, ECharts options, Mapbox
configuration, or visual titles. `functions/src/assistant/visuals.ts` deterministically copies those fields from the
already authorized, strictly validated MCP result into the shared `AssistantVisual` contract. Unknown sources or series
are ignored, and visual projection failure never replaces an otherwise valid text answer or evidence list.

The adapter reuses existing MCP results rather than introducing another query or calculation layer. It projects
body-measurement history, aggregate metrics, sleep and safe-vital trends, supported Training-derived trend payloads,
activity rankings, individual jump details, and activity chart streams. Maps reuse exact start/end, jump, nearby-match,
or bounded chart-breadcrumb coordinates only when the conversation already has `activity-location:read`. Saved-route
coordinates and geometry remain unavailable. Visual labels and units come from the existing MCP sleep, Training, and
activity-chart catalogs. Form charts feed the persisted daily loads through the shared `buildTrainingLoadPoints` engine
used by the app and derived-metric service, so fitness, fatigue, and Form are not recalculated by a parallel formula.
For supported Sports Lib metrics, the deterministic chart projection also retains the canonical data type as bounded
presentation metadata. Stored points remain in MCP's canonical units, while the frontend reuses the app's Sports Lib
unit conversion path for axes and tooltips. Distance totals therefore render as kilometers or miles according to the
signed-in user's current unit settings without changing the MCP result or asking Gemini to scale values.
For a record-jump location request, the backend binds the jump-detail read to the ranked activity reference and matches
the relevant Sports Lib maximum metric value to the individual record. It renders only the matching marker or tied
markers; if that record is not present in the bounded jump page, it omits the map rather than showing unrelated jumps.
A jump-detail read without a matching record ranking retains the normal all-jump map.

The shared storage contract limits charts to four series and 300 points per series, maps to 50 markers and a 500-point
path, each assistant message to 64 KiB of visual JSON, and the full public conversation to 512 KiB. Missing values stay
`null` chart gaps. Deterministic min/max bucket downsampling keeps endpoints and local extrema; paths use deterministic
endpoint-preserving sampling. Time axes persist the server-selected IANA timezone (or UTC for UTC-bound Training
payloads), so calendar labels remain consistent when the answer is reopened from another timezone. The frontend
renders through the existing ECharts host/theme/tooltip helpers and Mapbox
loader/style/resize/marker/track manager. Map visuals persist the compatible `user_preference` marker rather than a
concrete tile style. When opened, the frontend resolves the signed-in user's separate
`mapSettings.assistantMapStyle` through the shared `MapStyleService`; it defaults independently to `default` and never
changes `mapSettings.mapStyle`. The shared layers control lets the user switch Default, Satellite, or Outdoors on the
live map and persists that selection for all Assistant maps. The legacy `satellite` marker remains valid for
stored-conversation compatibility, but those maps also render with the current Assistant preference. Maps never load
merely because a conversation is opened: the user must
choose **Show map** or **Expand**. Only one inline Mapbox instance is active, and expanding a map temporarily suspends it. Desktop uses a
Material dialog and mobile uses the app's Material bottom sheet. A visual-rendering failure leaves the text answer and
evidence available.

Opening an Assistant map sends the displayed geographic area to Mapbox to retrieve map tiles, regardless of the saved
Assistant map style. This is
separate from place-name geocoding: direct-coordinate searches still avoid the geocoder, but viewing their resulting
map necessarily discloses the viewed tile area to Mapbox. The inline map and expanded view show this disclosure.

Every current answer must execute at least one allowlisted tool. Genkit tools are built from the MCP server's live JSON
input schemas. MCP validates every structured result against its strict output schema before the model receives it; the
large output schemas are therefore not duplicated into the Gemini tool declaration. For the six tools where a timezone
is unconditionally required, the model-facing schema permits omission and the runtime supplies the browser's validated
IANA timezone before canonical MCP validation; an explicit timezone selected from the user's request remains unchanged.
Conditionally timed activity discovery is not defaulted, so unbounded history remains a valid mode. The runtime allows at most six
tool calls, seven model turns, 512 KiB of cumulative validated tool output, 1,024 output tokens for initial tool
selection, and 2,048 output tokens for each continuation response per user turn. The final stored answer remains capped
at 4,000 characters. Tool failures, schema failures, budget failures, and ungrounded responses fail the request rather
than producing an unsupported answer.

The final tool-capable Gemini continuation returns a strict JSON text envelope that the server parses and validates
against the private answer-and-visual schema. The Google GenAI adapter's provider-constrained JSON mode is deliberately
not enabled for this phase because it is incompatible with the still-available MCP tools. Surrounding text, Markdown
fences, unknown fields, invalid source IDs, and unsupported visual selections fail closed.

Tool continuations are driven explicitly so the complete provider-returned model messages—including Gemini 3 thought
signatures—are replayed unchanged before the validated tool responses. At the Assistant boundary, model-friendly
measurement names, Sports Lib metric and activity-group labels, and local date-only ranges are normalized
before authoritative MCP validation. The nearby-location input union is also projected into the narrower object shape
accepted by Gemini function declarations; this does not change or bypass the public MCP contract.

All first-party model-facing input schemas now resolve MCP-local references and flatten unions into typed Gemini
properties, including Training recipes and optional content changes. The projection retains discriminator values and
labels variant-dependent required fields for model guidance; it is intentionally not an authorization or validation
schema. The original strict MCP schema still validates every invocation, including cross-field date modes and workout
variants. Numeric literals become typed values with a descriptive allowed value, and oversized catalog enums become
discovery guidance; Gemini rejects those declarations while MCP still validates the exact values. Session setup fails
closed if an input cannot be projected. Gemini receives only the most relevant Training preview for the current question
(focused workout create, batch lifecycle, strength, pool-length, library, or deletion), because combining the nested preview
schemas with the full read catalogue exceeds its accepted tool request. The authorized in-process MCP session remains
complete. Regression coverage walks every tool with all optional permissions enabled and checks that Gemini cannot
receive an undefined required property, array item, or non-string enum.

The built-in Assistant discovers the current v3 activity chart catalog for time-series questions about recorded
temperature, stroke rate, depth, vertical speed, running dynamics, power balance, and MTB Grit and Flow. Availability
depends on the recording. Activity location controls still govern the breadcrumb, and paginated detailed samples are
available through external MCP clients.

Raw chart-stream labels are also normalized to their persisted summary family when an aggregate or per-activity
summary read requires it. For example, an average/minimum/maximum `Temperature` selection resolves to Sports Lib's
`Average Temperature`, `Minimum Temperature`, and `Maximum Temperature` stats rather than treating the absence of a raw
stream stat as evidence that temperature was never recorded. The same catalog-driven rule applies to other Sports Lib
summary families and preserves an explicitly selected canonical summary metric unchanged.

Gemini `UNAVAILABLE` responses are treated as transient provider failures. Each model phase retries them at most twice
with bounded exponential backoff. If an otherwise recoverable grounded runtime attempt still fails—including a model
formatting or transient read failure—the callable rebuilds the in-process MCP session and makes one final complete
grounded attempt. Both attempts share the same idempotent quota boundary, pending-turn lease, and user request: the
fallback can add provider cost but cannot consume a second user allowance. Permanent callable errors and quota
finalization failures are not retried. Exhausting the retry budget still fails the callable without committing an
unsupported answer.

The model receives only:

- the current user message and IANA timezone;
- at most the latest six completed conversation turns, each carrying its stored `createdAt` timestamp and any compact
  server-authored Training confirmation; prior metric evidence and chart payloads are not copied into model history;
- the MCP server instructions and allowlisted tool schemas;
- the bounded validated outputs of tools selected for the current question, with direct in-app URLs removed before
  model delivery. Absolute numeric MCP fields ending in `TimeMs`, `DateMs`, `DayMs`, or `AtMs`, plus `bucketStartMs`,
  are renamed and converted to ISO-8601 strings at this internal boundary. Measurement values such as HRV milliseconds
  remain numeric. A jump's relative `timestampMs` is renamed and converted to `elapsedTimeSeconds` so it cannot be
  mistaken for a calendar timestamp. In a `precise_activity` conversation, relevant
  selected results can also contain validated activity start/end or MTB jump coordinates and nearby activity matches.
- a server-owned visual descriptor when the selected result supports a chart or map. It contains only a per-turn source
  ID, safe series labels and units, and marker/path counts. Gemini chooses among those keys; the backend constructs the
  persisted values and coordinates from the original validated result.

Opaque references and cursors remain available to the model only because bounded follow-up detail and pagination calls
need them. After generation, the runtime rejects any answer that repeats an exact opaque reference, opaque cursor, or
direct app URL from the current tool results. The user-facing evidence adapter can still turn a validated app URL into
an explicit safe link without sending that URL to Gemini.

System instructions require clear missing-data handling, separation of facts from cautious interpretation, no diagnosis
or workout prescription, and no chain-of-thought disclosure. They are defense in depth; authorization, schema
validation, budgets, and data projections enforce the actual boundary.

The published examples are executable contracts, not disconnected marketing copy. `shared/assistant.prompts.ts` owns
the prompt text, supported tool workflow, and a narrow routing hint for every example shown on the Assistant page,
composer, or public home page. An exact case- and whitespace-insensitive match adds that repository-owned workflow to
the model's system instructions, while the user's message remains untrusted. The runtime fails closed if a workflow
tool is absent or generation does not invoke the declared tools in order. Tests execute every current example through
every declared mocked MCP workflow tool and verify each workflow against the production MCP tool registry. The
Assistant examples are therefore the only user-facing conversational prompt catalog that needs maintenance.

The existing **Today's workout** contextual card asks for one new standalone session using readiness, recorded recovery,
recent load and the 28-day recorded weekday pattern. It conditionally includes relevant recent/ongoing Timeline notes
and checks existing workouts under their independent read choices. It asks the model to establish the suggested sport's
usual recorded per-session duration and load with the period/session count, compare the proposed duration/load with
those values, explain any reduction using current recovery/training evidence, and ask for missing information before
choosing a duration when that baseline is unavailable. This is a contextual prompt instruction using
existing reads, not a new duration calculation or a minimum workout length. Selecting it only fills the composer; optional access
and change permissions remain off until the user enables them, and adding the session still requires app-owned review
and **Apply changes**. Missing records do not establish skipped training or a regular habit. MCP impact: this starter-copy
update reuses the existing bounded daily context and focused workout proposal; it changes no tool, schema, scope, metric,
consent default, provider action, registered contract or bundled plugin. No new read or write coverage is required.
The example uses "does not duplicate" so the existing negative-qualifier routing keeps the focused create-workout
preview; the contraction "doesn't duplicate" is currently interpreted as a separate duplication request. Runtime tests
validate the exact shared example against the focused preview, daily context and schedule-only proposal behavior.

The latest-workout and yesterday Training-impact cards are contextual examples rather than fixed workflow examples.
They use the ordinary guarded Training-impact routing because the exact activity reference or complete local-day
selection exists only at request time: discover the completed activity or bounded day, prepare Form, then call the
identity-safe Training-impact read. The MCP service still validates opaque-reference ownership, completion, local-date
membership, UTC Training-day coverage, and benchmark exclusion. These cards add no tool, output field, OAuth scope,
plugin starter, registered-app contract, provider action, or mutation.

`functions/src/assistant/metric-intent.ts` adds one narrow catalog-driven workflow outside that marketing catalog: an
unambiguous yearly or all-history request for one Sports Lib summary family with explicit average, minimum, or maximum
semantics. It derives canonical metric selectors and canonical activity types from Sports Lib, derives the bounded
historical range and timezone from server-validated request context, restricts that model turn to `query_metrics`, and
lets the existing Assistant MCP session page the request through unchanged public-compatible windows. Ambiguous,
multi-family, non-yearly, and ordinary activity-detail questions do not activate this policy. An empty incomplete
`query_activities` scan cannot ground a final no-data answer; the model must continue the cursor or use the appropriate
aggregate path. Each model generation phase receives fresh dynamic Genkit action objects so their request-local
registries do not produce duplicate-registration errors during discovery-and-answer workflows.

The published MTB example also locks the Assistant to the shared MCP superlative workflow: discover the Mountain Biking
activity-group value, pass it to the shared ranker so Sports Lib expands every canonical subtype, and follow the
server's maximum-jump mapping across the requested range or all available history. The ranked persisted maximum and unit
are authoritative, and the answer must cite the winning result's explicit ISO start time rather than the current date.
Coordinate-redacted jump records are read only when the user explicitly asks for subrecord details,
avoiding a redundant scan that can exceed the Assistant's turn budget on jump-heavy activities. This is the same ranking
path available to external MCP clients. It never substitutes `jumpCount` or a newest-first sample for jump quality, and
an over-budget all-history scan fails instead of being described as an all-time result.

Five additional high-value analytical intents use server-owned workflows without becoming public starter prompts. A
six-week Cycling load/sleep/HRV comparison aligns weekly TSS and sleep-trend ranges; late-session Cycling fade uses the
persisted durability snapshot rather than sampling arbitrary raw charts; strongest-build questions use the configured
equal-window Best Build comparison and never substitute current-versus-usual; body weight versus volume aligns a
28-day measurement query with Training Summary; and two-hour endurance-route questions use the complete Cycling family
in one saved-route scan. Fixed metric kinds, aggregations, lookbacks, and limits override model
guesses, while returned account evidence remains authoritative. Each workflow fails closed when its required tool
sequence is not completed. The model sees only the tools in the matched workflow;
Cycling load and route workflows also receive the complete app-owned Cycling/MTB activity family server-side instead
of relying on the model to reproduce catalog values. Because these selectors are server-owned, the workflows omit
redundant discovery calls and spend their bounded tool budget only on account-data reads.

These fixed family selectors are bound to the first-party session outside model tool arguments. The MCP data service
resolves every family member supported by the installed Sports Lib catalog inside the existing bounded event or route
scan. A family may exceed the public input's 20 explicit-type limit; that public schema and service validation remain
unchanged. Metric queries aggregate each matching event once, including recordings with multiple family sports, instead
of merging overlapping sport-query results. Route cursors bind the complete canonical family and retain the existing
scan, byte, result and continuation limits. External clients and arbitrary tool fields cannot select this internal scope.

## Grounded evidence

The model writes only the answer. Evidence shown in the UI is generated deterministically from validated tool results,
not authored by the model. The evidence adapter:

- caps evidence at six tool results, six compact facts per result, and three app links;
- gives activity rankings a deterministic winner-first projection containing the activity type, metric value and unit,
  exact ISO start time, rank, and scan count;
- presents a jump's relative `timestampMs` as human-readable elapsed activity time rather than a raw implementation
  field;
- presents Training impact as status, TSS, CTL, ATL, Form, and dated CTL-outcome facts while omitting the selected
  opaque references, labels, exact start times, and provenance;
- removes identifiers, cursors, source/provider/device provenance, tokens, and similar fields again before display;
- accepts production links only on exact HTTPS Quantified Self origins, with explicit loopback origins permitted only
  while running the Functions emulator;
- never stores raw tool output in the conversation document.

This evidence is a compact audit aid, not a full transcript of internal tool calls.
Historical answers are conversational context, not fresh account facts. Validated reads for the current turn override
earlier sleep, readiness, completed-volume and plan claims, including a newly complete empty activity list. A pending
preview is not an applied change. Only server-authored confirmation establishes acceptance; current sync reads are still
needed to establish provider delivery.

Assistant answer bodies render simple Markdown through an Assistant-specific renderer and Angular's normal HTML
sanitization. Raw HTML is escaped, external images never load, and only HTTP(S) Markdown links are interactive. User
messages remain plain text. Headings, lists, tables and code use app typography and surfaces; wide tables and code
have their own native scrollbars. Standalone ISO calendar dates in prose display using the app's regional formatting
preference with an explicit UTC formatter, preserving the calendar day. Timestamps, code, IDs, filenames and link
destinations are left intact; stored messages and proposal arguments remain unchanged. Note-review dates use the same
calendar formatter.

For dated workout recommendations, the server-authored **From your records** list keeps the workout/evidence dates,
target-weekday counts, today's actual activities, ongoing/ended/upcoming notes, exact persisted activity links and unavailable/incomplete data explicit. It uses
familiar app labels instead of snapshot/read diagnostics. This is presentation only: no MCP tool, schema, scope,
consent, Training calculation, completion inference, mutation or proposal/confirmation contract changes. No public
contract refresh or plugin rebuild is required. Updated server copy requires a separately approved Functions release;
existing saved answers receive only the frontend formatting improvements.

## Conversation lifecycle and quota

There is one active document at `users/{uid}/assistantConversations/active`:

- at most 12 messages, representing six completed turns;
- at most 512 private replay receipts containing only a request ID, request fingerprint, and completion time;
- `createdAt`, `updatedAt`, and `expireAt` timestamps;
- an opaque conversation generation ID;
- one `coordinate_free` or `precise_activity` location-access mode for the generation;
- one independent `timelineNotesEnabled` flag (missing means false);
- one four-minute pending-turn lease to serialize requests.

This is active-chat context, not cross-chat memory. **New chat**, expiry and account changes do not retrieve an earlier
conversation or infer durable preferences. The date/follow-up and confirmation corrections preserve the same six-turn,
seven-day and transcript-byte bounds. Existing saved messages gain date context when read; missing historical Apply
results cannot be fabricated retroactively.

Each browser send also carries a client-generated opaque request ID. That ID becomes the stored user-message ID. On
completion, the server also records a SHA-256 request fingerprint in the private receipt array; it does not duplicate
the prompt or response. Receipts are independent of the 12-message transcript and capped at the 512 most recently
completed request IDs. They remain with the active conversation generation until **New chat** replaces it or Firestore
TTL removes the inactive document. An exact retry can therefore return the current committed conversation without
invoking Gemini or consuming another request even after the original messages leave the transcript. Reusing an ID with
different text is rejected. Documents from before this field existed derive receipts from their retained user messages
in memory and persist them on the next write.

While a send outcome is ambiguous, the page keeps a versioned, account-bound, bounded resumption record in tab-scoped
session storage: the Firebase UID, question, opaque request ID, IANA timezone, location-access mode, notes-access flag, original conversation generation when
present, and submission time. A record is discarded without rendering or resubmission if the signed-in UID changes. This
lets a refreshed page render the pending question immediately. If the refresh cancelled the HTTP request before the
server registered its turn, the page resubmits the same question with the same request ID; server idempotency prevents a
duplicate completed turn or duplicate quota charge. A first request may also resume into the empty conversation generation
that its interrupted server call created, but never into a populated or mismatched generation. A record older than the
four-minute turn lease plus the 30-second recovery margin is never sent automatically and is instead restored to the
composer. The server also returns the request ID attached to an active pending lease. After a reload, the page polls that
owner-only callable with a bounded
two-to-five-second progressive interval until the exact turn is committed or the lease ends. Legacy ID-only records keep
a 15-second registration grace. Permanent authorization or response-contract failures stop polling. The local resumption
record is cleared after confirmed completion, authoritative failure, conversation reset, or expiry, and an exact ID match
is required when reconciling a response that may have been lost. When the server authoritatively ends a turn without a
completed answer, the page restores the exact tab-scoped question to the composer and reports that specific question as
ready to send again instead of presenting it as an unknown previous request. This prevents another tab's same-text turn
from being mistaken for the current request.

**Stop response** clears the matching pending lease without replacing the conversation or changing earlier proposals.
The stop transaction and completion transaction compete for that lease. If completion committed first, the page
loads the saved reply. Otherwise the stop keeps the question, response, and any proposals from that turn out of the
conversation. The private sibling document `assistantConversations/chat-cancellations` holds up to 64 opaque request
IDs for five minutes under the collection's existing TTL policy. Its receipts fence a delayed registration and
make retries safe. The running callable watches its lease, signals Gemini to abort, and skips further model and tool
work. Lease checks use a direct read while the watch is starting or unavailable. External work already accepted
can finish. Unused quota reservations are released, while billable attempts follow the existing quota rules. When
a reservation holds the last available message after Stop, the page rechecks the allowance for a bounded period.
An uncertain stop stays in the account-bound tab record and is retried as a stop after reload. The open page also
checks the turn status and recovers any reply that was saved. If the turn is no longer pending and the stop could
not be confirmed, the page shows that uncertainty and restores any local question as an editable draft.

Text, compact evidence, and any bounded visual payload share the same conversation document and lifecycle; visuals do
not create a separate cache or longer-lived location record. Each completed turn refreshes `expireAt` to seven days.
The transcript retains at most six completed turns; if individually valid evidence and visual payloads would exceed the
conversation byte ceiling, completion evicts the oldest whole user/assistant pair until the newest answer fits. The
separate bounded replay receipt remains, so an evicted request ID is still idempotent for the conversation generation.
Starting a turn never renews that seven-day retention, but it
raises an imminent expiry only to the four-minute pending-turn deadline so TTL cannot delete a conversation while a
valid response is still being generated. A failed attempt can therefore retain an otherwise expiring conversation for
at most four extra minutes. The conversation becomes unavailable when `expireAt` passes; Firestore TTL deletes the
expired record asynchronously. **New chat** immediately replaces the document with a new generation, no messages, no
replay receipts, and coordinate-free location access, so an old response cannot be replayed into a replacement
conversation or retain wider consent.
Account deletion recursively removes the user document and all Assistant subcollection data. Every transactional
write, including failure cleanup, checks the shared user-deletion guard so an in-flight request cannot recreate data
after deletion starts.

The Assistant reuses the existing request ledger and role limits. A reservation remains releasable while MCP session
creation, tool discovery, and grounded work run. The reservation holds an allowance slot and is finalized before a
grounded answer is committed, or after a failed model or tool attempt. A setup failure releases the reservation.
For Training-derived reads, the Assistant first calls `prepare_training_metrics`. If the snapshot is still preparing
after the bounded wait, the turn and quota reservation are released without a stored user or Assistant message, and
the page retains the question with a clear retry message. If releasing the reservation fails, its ten-minute lease
expires without incrementing usage. Completed answers and other failed model or tool attempts still consume one
allowance. This does not schedule a background Assistant reply or email.
Loading or resetting a conversation does not consume quota. After monthly Pro activation, Starter receives 20 and both
monthly and yearly Pro receive 200 requests per UTC calendar month. Complimentary Pro uses the same Pro allowance.
The allowance renews at 00:00 UTC on the first of each month. Unused requests expire. Manual AI workout generation and
explicit daily-suggestion regeneration share the chat allowance. The included daily suggestion and external MCP use
their existing independent admission rules.

Starter retains its calendar-month `period_<startMs>_<endMs>` documents. Pro uses
`pro_month_period_<startMs>_<endMs>` with full UTC month boundaries, independent of billing frequency or grant expiry.
Switching between Starter and Pro uses each tier's own balance. For complimentary Pro the reported period end can be
earlier than the month end when the grant expires. Paid and complimentary transitions reuse the same Pro month.
Every reservation carries its original document ID, including across month boundaries and activation, so settlement
still affects the window in which it was admitted. Existing billing-period and complimentary documents are retained.
The Starter calendar document remains intact if a legacy paid billing period exactly matched that calendar month;
any pre-existing overlap expires with that old Starter window.

Grace periods that began before activation keep the previous paid ledger and limit until paid access resumes or grace
expires. After activation, Pro grace holds the month containing the last paid instant, using the recorded grace
transition and applicable paid-period boundaries. A new successful payment resumes the current month's balance.
The retired Basic grace allowance remains 50. Admin user enrichment uses the same quota window as the callable and
reports its consumed count. Usage fields and the reservation map remain server-only under existing indexing exemptions.
Open allowance displays refresh when the reported renewal date arrives, including when a status reply arrives after that
date. Visible tabs retry stale or failed background reads with increasing delays capped at one minute, and check payment
holds once per minute or on focus. Failed background reads retain the last valid allowance. The Assistant page preserves
newer quota observations when earlier requests finish and refreshes the current
entitlement if a chat response alone cannot establish the current window.

## Operations and rollout

### Monthly Pro allowance activation

The private `configuration/assistantQuota` document contains the one-time `monthlyProStartsAt` Firestore timestamp.
Before it exists, the deployed quota code continues the legacy 100-request Pro policy. Activating it starts a fresh
200-request monthly allowance for active paid and complimentary Pro users without updating any existing usage documents.
The timestamp is also used to distinguish pre-launch grace periods. Keep it permanently stable after activation.

After the reviewed release is approved, deploy the quota consumers and Admin read together, using the root Firebase CLI
wrapper. Verify the new revisions before activation:

```bash
npm run firebase -- deploy --only functions:assistantChat,functions:getAssistantQuotaStatus,functions:generateDayWorkout,functions:listUsers --project quantified-self-io
npm --prefix functions run activate-pro-assistant-monthly -- --project=quantified-self-io
```

The second command is read-only. With explicit approval for activation, create the timestamp using the server clock:

```bash
npm --prefix functions run activate-pro-assistant-monthly -- --project=quantified-self-io --execute
```

The activation command reads back the timestamp and leaves it unchanged on retry. Verify monthly quota status and the
Admin count with approved test accounts before publishing Hosting and updating deployed membership email producers.
Check opening and renewing a quota, exhaustion, grace, request failures and model spend. Do not remove or move the
activation timestamp during a rollback. Use a forward repair that preserves the monthly ledger and existing reservations.

### Assistant replacement and response cancellation

Deploy the updated `assistantChat` and new `cancelAssistantChat` Functions before exposing **Stop response** in
Hosting. Cancellation uses the existing Firestore rules and Assistant TTL policy.

Deploy the Firestore rules and single-field index exemptions before exposing the feature, then roll out the four
Assistant backend callables before the frontend route. The legacy AI Insights callable, legacy snapshot prompt parser,
snapshot UI, chart pipeline, and prompt-repair writer have been removed; `/ai-insights` is now permanently owned by the
Assistant. The new `users/{uid}/assistantUsage/{periodId}` ledger deliberately starts empty and never reads the
retired `aiInsightsUsage` collection, so this release resets every account's Assistant allowance. The Admin user list
reads the same new ledger, so its request count resets with the callable.

The retired `aiInsightsRequests`, `aiInsightsUsage`, and `aiInsightsPromptRepairs` collection groups have no remaining
writer. They can contain historical prompts, responses, and usage state, so draining all three is a mandatory rollout
step rather than optional retention. First deploy the new Functions, rules, and index configuration (which adds the
`assistantUsage` exemptions while retaining the retired ones). Wait at least ten minutes after the Functions rollout
finishes so no old revision can finalize a legacy reservation, then run the dedicated migration first in its default
count-only mode and finally execute its bounded recursive purge with explicit project targeting:

```bash
npm --prefix functions run purge-retired-ai-insights-data -- --project=quantified-self-io
npm --prefix functions run purge-retired-ai-insights-data -- --project=quantified-self-io --execute
```

The count-only dry run reports collection-group totals. Execution is idempotent, processes at most 100 documents per
group and batch by default, and recursively deletes any unexpected descendants. Before scheduling a deletion, it
verifies the document is at one of the exact legacy paths; a collection-group name collision therefore fails closed
rather than expanding the purge's scope. It fails unless all three final collection-group counts are zero. Keep the
client deny rule in place throughout; the Admin SDK migration does not require restoring browser access. The retired
single-field overrides and prompt-repair TTL stay in `firestore.indexes.json` until this command confirms zero
documents, so a standard deploy never re-enables automatic indexes for data that is about to be deleted. Remove those
retired overrides only in a subsequent configuration-only deployment after the successful purge. Account deletion
remains the defense-in-depth path for any user root removed while rollout is in progress.

Do not log prompts, conversation text, tool arguments, tool output, coordinates, or user IDs from the Assistant path.
Operational logs should contain only safe error classes and lifecycle outcomes. Monitor callable errors, quota failures,
tool/schema drift, model latency, and abandoned turn locks. The generation callable caps both instances and per-instance
concurrency; preserve an explicit platform-level cost bound when changing its runtime options.

Grounded-response retry warnings and final errors retain the tool name, fixed failure code and stage. Tool failures
also include `causeErrorType` (a fixed built-in category, never the exception's arbitrary name) and `causeErrorCode`
(allowlisted network/service codes or bounded gRPC/JSON-RPC codes; otherwise `unknown`). MCP Zod failures include at
most five `causeSchemaIssues`, each containing only a fixed validation code and schema-label path. Paths stop after
eight components, mask indexes as `*` and unknown/dynamic keys as `<field>`. Rejected values, messages, raw issues,
unknown keys, union contents, stacks and nested causes are never logged. SDK client exceptions retain only this sanitized
snapshot, not the original exception. These are diagnostics only: severity, retry behavior, Training/content authority,
grounding, public MCP schemas and app review/Apply remain unchanged. No registered-app refresh, plugin sync or Help
change is required; deployment of `assistantChat` still needs separate approval.

Rejected model calls also retain `toolRejectionReason`: `unknown_tool`, `not_in_turn_catalog` or `not_advertised`.
Only exact names from the existing Assistant/public MCP catalogs can enter `toolName`; arbitrary model strings become
`unknown`, not raw or hashed text. `modelGeneration` is one-based, `requestedToolCount` describes the current response,
and `toolCallCount` counts model-requested calls examined by the loop, including rejected tool selections, not successful
executions. At the continuation limit the pending response has not entered that loop; its count is separate.
Budget failures identify `initial_calls`, `cumulative_calls`, `continuation_turns` or `execution_calls` through
`toolBudgetKind`, with fixed stage and count/limit fields. Execution counts cover the outer runtime's admitted calls;
its deterministic daily-context limit remains 18, distinct from the six model-selected calls and six continuations.
Retry and final failure use the same sanitized diagnostics. No prompt, arguments, model output, unknown tool name or
identity is retained. These changes do not raise budgets, change quota charging/retries, broaden permissions, or alter
the public MCP contract, bundled plugin or app Help. A model may still request an invalid tool; these diagnostics
identify that case rather than claiming instruction alignment guarantees model compliance.

TTL policy deployment is an explicit infrastructure step. The local helper includes `assistantConversations`, but code
deployment alone does not enable or update the production TTL policy.

## Maintenance checklist

When an MCP tool, output field, Sports Lib metric, Training-derived metric, measurement, or normalized sleep field
changes:

1. Follow `.agent/skills/mcp-metric-surface/SKILL.md` and the public MCP lifecycle in `docs/mcp-server.md`.
2. Decide explicitly whether the built-in Assistant should receive it. Do not widen scopes or add tools implicitly.
3. Update the Assistant allowlist, `tool-input.ts` model-input normalization, `metric-intent.ts` summary-family policy,
   system routing guidance, evidence and visual projections, Help, policies, and this document when the boundary changes.
4. Update the deterministic visual projector when the result should support charts or maps. Never let the model provide
   data points, coordinates, renderer configuration, or arbitrary labels. Add positive routing/projection tests plus
   negative leakage tests for identifiers, provenance, files, route geography, coordinates, and unsupported visual keys.
5. Run the Assistant tests, MCP output contract suite, and `npm --prefix functions run mcp:contract:check`.
6. If the public registered MCP contract changed, follow its digest-bound publication and ChatGPT rescan lifecycle.
   An implementation-only Assistant change that leaves the public contract unchanged requires neither a registered
   app rescan nor local plugin sync.

## Verification

Minimum local verification for Assistant changes:

```bash
npm --prefix functions test -- --run src/assistant
npm --prefix functions run build
npm --prefix functions run mcp:contract:check
npm test -- --run src/app/components/assistant src/app/services/assistant.service.spec.ts
npm run test:rules
bash scripts/test-setup-ttl.sh
```

Also run the public Help/SEO content tests whenever capabilities, privacy, retention, or plan messaging changes.

### Model output evaluation

The [development evaluation runner](../tools/model-eval/cli.cjs) covers daily suggestions, manual workout generation,
and Assistant chat with 24 synthetic cases. The Functions unit suite exercises production validators, MCP schemas,
and scoring with predetermined model responses. A passing offline run establishes that the checks work. A live run
uses the model configured in each selected source revision to collect answers for review.

Run the offline checks and list the available cases from the evaluation checkout.

```bash
npm --prefix functions test -- src/assistant/model-eval.spec.ts
node tools/model-eval/cli.cjs list
```

For a live comparison, install root and Functions dependencies in both clean, committed checkouts. Use a dedicated
development Gemini key stored outside the repository as `QS_EVAL_GEMINI_API_KEY`. The following example loads that key
from an external file and writes to a new private report directory. Set `EVAL_BASE_CHECKOUT` to the baseline checkout.

```bash
EVAL_REPORT_DIR="$(mktemp -d)"
node --env-file="$HOME/.config/quantified-self/model-eval.env" tools/model-eval/cli.cjs run \
  --live --all --repeat-high-risk --checkout "$EVAL_BASE_CHECKOUT" --out "$EVAL_REPORT_DIR/base.json"
node --env-file="$HOME/.config/quantified-self/model-eval.env" tools/model-eval/cli.cjs run \
  --live --all --repeat-high-risk --out "$EVAL_REPORT_DIR/candidate.json"
node tools/model-eval/cli.cjs compare \
  --base "$EVAL_REPORT_DIR/base.json" --candidate "$EVAL_REPORT_DIR/candidate.json" \
  --out "$EVAL_REPORT_DIR/review.md" --key-out "$EVAL_REPORT_DIR/key.json"
```

Each run builds a clean selected revision, including a check for untracked files. Omit `--repeat-high-risk` for one run per case or replace `--all` with
`--case CASE_ID` for a smoke check. The runner writes its report even when an automated check fails. The comparison
requires matching fixtures and evaluation rules and returns a failing exit status for a new automated regression.
Review the responses and the evidence for each one in `review.md` before opening the answer key.
A fabricated consequential fact or unsupported claim of an applied mutation blocks release review even when the
automated checks pass. Include the revisions, fixture version, and reviewed findings when sharing a synthetic example
in a PR. Assistant model rounds count calls to the SDK, and token totals include the rounds that report usage.

#### Run a live comparison in GitHub Actions

Once the [Model evaluation workflow](../.github/workflows/model-evaluation.yml) reaches `main`, open it in
**Actions → Model evaluation → Run workflow** and leave the workflow branch on `main`. Enter the full commit SHAs for
the baseline and candidate. Both commits must already be in `main` or `develop` history. Use the local runner for
changes that are still on a PR branch.

- **Smoke** runs three cases per revision, one each for the daily suggestion, manual workout, and Assistant.
- **Full** runs all 24 cases per revision and repeats the high-risk cases. Each case can make multiple model calls.

A repository admin must first create the `model-evaluation` GitHub environment, allow only the `main` branch,
require a reviewer, and add `MODEL_EVAL_GEMINI_API_KEY` as an environment secret. Use a separate Gemini key with a
dedicated project and quota for evaluations. The required PR checks continue to use controlled responses.

The Actions summary identifies the compared commits and flags any failed checks, including new regressions. Download
`model-evaluation-review` for the blinded comparison and use `model-evaluation-results` after scoring to reveal the
answers and inspect retries, model rounds, latency, and token usage. If either revision cannot finish, the run data
artifact still contains any completed report. Artifacts expire after seven days and can be
downloaded by people with repository read access. Evaluation cases must use synthetic data.

## Deliberately deferred capabilities

The initial version does not include streaming responses, multiple named conversations, proactive notifications,
voice, saved-route location access, route geometry or waypoints, arbitrary model-authored visual specifications, write
actions, dashboard arrangement, or medical recommendations.
Any expansion needs an explicit product decision, privacy review, bounded data contract, quota/cost model, and rollback
plan. Saved-route location or route-geometry support should normally remain in the external MCP path where the user approves those scopes.
