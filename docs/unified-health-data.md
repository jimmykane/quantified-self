# Unified Health Data Foundation

This document is the source of truth for the cross-provider health foundation introduced by issue #610. It defines the shared model and storage/query boundary that Garmin, Suunto, COROS, and Wahoo adapters can target without pretending that every provider exposes the same measurements or semantics. The COROS daily adapter added by issue #611 is the first production ingestion path; issue #612 adds production Suunto 24/7 Activity, daily-statistics, and Recovery ingestion; issue #613 adds production Garmin Health API 1.2.4 ingestion.

Issue #614 adds the authenticated **Health** workspace on top of this foundation. Normalized Sleep remains separate and is resolved through typed references. Weight profile context and activity-level VO2 max already embedded in imported workouts can be read on demand for Health without copying them into Health storage or changing the activity contract. Canonical Health Weight can also supply source-separated Training context and the identity-free body-measurement MCP projection; qualifying manual VO2 max can provide a separately labelled Training reference without changing the public MCP wire schema.

Private [Timeline notes](timeline-notes.md) add calendar context to Health's Highlights, detailed metric and normalized Sleep charts.
The saved-note manager also opens a read-only [before/after comparison](timeline-notes.md#beforeafter-comparisons)
of main-night duration, nightly HRV and daily resting HR, reusing the same source-separated projection and Health chart.
It adds no stored metric, provider import or MCP/Assistant data contract. The Timeline notes guide owns its window,
coverage, date, bounded-read and lifecycle rules.
They use an independent user-owned collection and shared Material manager, not Health records or Sleep sessions.
Notes are not filtered by provider and never change measurements, aggregation, or source semantics. Highlights register
their own trend windows alongside the selected explorer range. The shared chart visibility preference lives in account
settings, not query parameters. The Sleep stage breakdown is not a calendar chart and remains unchanged.

## Training threshold settings in Fitness

Health → Fitness offers the shared Training threshold editor for independent Running/Cycling FTP, sport-family
threshold HR and Swimming CSS (per 100 metres or yards). It edits the same dated Training policies as Settings,
not a second Health measurement. Saving changes only future-workout fallbacks and preserves load method/inclusion;
imported TSS and valid file calibration retain priority. Existing workouts keep their saved policy and frozen inputs.
Actual prior manual/device Health Weight can supply missing mass for a new workout's MET estimate, with no age expiry;
conflicts remain unavailable and the chosen point is frozen privately. Threshold edits do not alter Health history.
See [Training thresholds](training-workspace.md#dated-training-thresholds-and-swimming-css) for full rules.

MCP threshold reads and reviewed writes have independent grants; Health and measurement permissions do not authorize
them. The Assistant requires its separate default-off Training thresholds choice and app-owned Apply. This is separate
from manual Health measurement entry and planned-workout relative target snapshots.

## Goals

- Give provider adapters one typed model for daily health summaries, interval summaries, point measurements, profile snapshots, and bounded high-resolution samples.
- Preserve provider attribution, native meaning, recording method, device attribution, quality, and coverage.
- Normalize only values with a defensible canonical meaning and unit.
- Keep missing data missing; never turn an absent day or unsupported metric into zero.
- Preserve conflicting source observations instead of silently selecting or averaging one.
- Give the Angular app and an authenticated callable the same query, projection, paging, and result contracts.
- Reuse the existing normalized `sleepSessions` model through typed references instead of copying sleep sessions or raw sleep samples.

## Non-goals

- No Wahoo health adapter is wired yet. COROS daily Health, Suunto 24/7 Health, and Garmin Health are production-wide; Garmin and Suunto retain independent operational rollback switches.
- No cross-provider deduplication, ranking, or source-preference policy is applied.
- No medical interpretation or diagnosis is produced.
- No provider payload, credential, raw provider account ID, or signed URL is stored in the health model.
- The foundation adds no new MCP tool, Training metric, normalized Sleep field, or dashboard tile. Public Health previews are described below.
- No time-based retention or Firestore TTL policy is enabled for health source records or sample chunks.

## Architecture

```text
provider adapter (#611–#613; COROS/Suunto/Garmin active)
        │
        ├─ exact provider/native semantics
        ├─ canonical conversion only when defensible
        └─ ordered provider revision
        │
        ▼
runtime validation
        │
        ▼
deletion-guarded atomic replacement
        ├─ users/{uid}/healthSourceRecords/{sourceRecordId}
        ├─ users/{uid}/healthSampleChunks/{chunkId}
        └─ users/{uid}/healthSyncState/{provider}
        │
        ├───────────────┬────────────────────┐
        ▼               ▼                    ▼
direct Firestore   queryHealthRange     account deletion
(default app path) (auth + App Check)   (recursive user root)
        └───────────────┬────────────────────┘
                        ▼
           shared query plan + projector
                        ▼
                 HealthRangeResult
                        │
                        ▼
          /health source-separated workspace

users/{uid}/events (Weight) ────────────────┐
users/{uid}/activities (activity VO2 max) ──┼─ queryActivityHealthRange
                                            └─ bounded identity-free observations
                                                        │
                                                        └─ /health and owner dashboard; no Health write

/health manual Weight, VO2 max, body composition, blood oxygen, or paired blood pressure
        │
        ├─ saveManualHealthMeasurement (auth + App Check)
        └─ deleteManualHealthMeasurement (auth + App Check)
                │
                └─ users/{uid}/healthSourceRecords (provider: QuantifiedSelf)
                        ├─ /health source-separated workspace
                        ├─ Training Weight / qualifying VO2 reference
                        └─ identity-free MCP body Weight projection
```

The shared implementation is split intentionally:

- `shared/health.ts` defines the schema, stable metric catalog, bounds, and public query/result types.
- `shared/health-query.ts` validates range requests and projects source records into observations, discovery, coverage, freshness, daily references, conflicts, and cursors.
- `shared/health-firestore-query.ts` creates the environment-neutral bounded Firestore plan.
- `functions/src/health/validation.ts` validates untrusted adapter input at runtime.
- `functions/src/health/writer.ts` owns opaque IDs, revisions, sample chunking, replacement, deletion guards, and sync state.
- `functions/src/health/query.ts` and `functions/src/health/callable.ts` provide the server adapter.
- `shared/manual-health.ts` and `functions/src/health/manual-measurements.ts` define owner-scoped manual measurement mutations, idempotency, revision fences, and deletion-safe writes; `manual-callable.ts` enforces Authentication and App Check.
- `shared/activity-health.ts` and `functions/src/health/activity-query.ts` define the separate bounded workout-evidence projection used by Health and owner dashboard tiles; `activity-callable.ts` enforces Authentication and App Check.
- `src/app/services/app.health.service.ts` provides the default direct listener, the bounded cross-page workspace loader, and the explicit callable alternative.
- `src/app/components/health/health-activity-query.service.ts` is the lazy workspace-only client for workout evidence, keeping the direct Health-record service and result contract unchanged.
- `src/app/components/health/` and `src/app/helpers/health-workspace.helper.ts` provide the authenticated source-separated Health workspace and its view projection.

## Current provider coverage

[Demo accounts](demo-accounts.md) use synthetic Garmin-format daily summaries, samples and sleep sessions with
fictional owner-specific source identities. They carry no provider authorization or sync state. The provisioning
worker uses normal revision, chunk and manual-measurement validation. Client writes stay locked while marked.
Both Health range callables check the owner and the demo deadline before reading through the Admin SDK, including
the interval between expiry and scheduled revocation.

COROS daily data uses the existing `coros_poll` Sleep queue, token resolution, rolling seven-day scheduler, and three-month history replay. There is no COROS daily webhook. A successful queue item writes its lifecycle-guarded normalized Sleep sessions first, then guarded Health replacements, then both sync-state documents; it is not acknowledged until every required write completes. Each Sleep/Health write and both final ready transitions require the same token document, token-root credential generation, and exact in-memory credential revision plus the poll's original provider account, connection state, and connection generation to remain current. A refresh within that credential generation is allowed, but an old task cannot adopt a later OAuth or connection generation. Credential values are compared only inside lifecycle checks and are never added to normalized records, state, or logs. Retries remain idempotent because the provider calendar date is the daily source identity and recognized content is hashed into the revision token.

| COROS field | Unified Health representation | Normalization decision |
| --- | --- | --- |
| `step` | `steps`, daily total | Canonical count |
| `calorie` | `total_energy`, daily total | Native-only `calorie`; no kcal conversion is asserted |
| `rhr` | `resting_heart_rate`, daily resting value | Canonical bpm; references the compatibility value on normalized Sleep when that session exists |
| `ppgHrv` | `heart_rate_variability`, overnight average | Canonical ms; references the normalized Sleep aggregate when that session exists |
| `sleepAvgHr` | `heart_rate`, sleep average | Canonical bpm; references the normalized Sleep aggregate when that session exists |
| valid sleep interval | `sleep_duration` | Typed reference to `sleepSessions.durationSeconds` |
| `hrvList[].hrv` | detailed `heart_rate_variability` sample series | Canonical ms, semantic variant `overnight_interval` |
| optional `hrvList[].hr` | detailed `heart_rate` sample series | Canonical bpm, semantic variant `hrv_interval_mean` |

New COROS responses do not duplicate detailed HRV in `sleepSessions.hrvSamples`; recoverable legacy copies remain until the guarded migration safely moves and cleans them. Sleep retains aggregate vitals needed by existing Sleep views and readiness. Missing fields stay absent, daily and series coverage remains `unknown` because the API does not state completeness, and conflicting provider observations remain source-aware.

The adapter bounds the decoded response to 4 MiB, accepts at most 30 daily rows per provider request, and accepts at most 1,440 detailed HRV points per daily row before shared validation and chunking. The source interval covers the provider wake date plus at most the preceding 24 hours needed by bounded overnight samples. Persisted account IDs, source keys, and revision tokens remain opaque through the shared writer.

COROS connect and terminal-auth transitions mirror safe `ready` or `reconnect_required` Health sync state only while the exact service-connection generation and pending projection claim remain current. The authoritative transition atomically stores a generation-keyed pending marker before the derived write; a bounded scheduled repair retries failed mirrors and clears only the exact marker after success. Browser clients retain compatibility reads but cannot create, update, or delete the COROS token root; server-owned OAuth and disconnect callables own all mutations and remove token children first. Token-root deletion transactionally supersedes pending claims only while the root remains absent, then updates Health and atomically preserves `reconnect_required` when current service metadata owns that state. The root credential-generation guard also blocks an in-flight daily write after deletion or recreation. This ordering invalidates an already-running stale projection and prevents an empty client-created root from reviving a legacy orphan. Imported Health and Sleep history is retained. Recursive account deletion removes the user-owned source records, sample chunks, sync state, Sleep sessions, and operational queues, while deletion-aware queue transitions cannot recreate a failed-job copy after cleanup has started.

Suunto Health uses distinct `suunto_247_activity`, `suunto_247_daily_activity_statistics`, and `suunto_247_recovery` source records. It maps heart rate averages/minimums/maximums, HRV, SpO2, altitude, accumulated steps and energy, daily steps and energy, recovery Balance, and StressState without mixing them with workout FIT or Sleep values. Ratios become canonical percentages, joules become kilocalories, and documented StressState codes become categories while invalid sentinel `0` remains missing. Complementary or corrected Activity/Recovery rows sharing a timestamp merge per metric: the later non-null provider occurrence wins, while a later missing/sentinel value cannot erase an available measurement. Activity and Recovery retain bounded sample series by local date and offset; daily statistics retain multiple device sources behind one-way device identifiers. Suunto can include its current local day beyond an older daily-statistics request, so the worker fully validates the bounded response and discards complete days outside the original target instead of treating them as a failed request. Historical completeness is unknown and the current local date is partial.

Suunto uses a production-wide rolling seven-day reconciliation sweep that advances a bounded account page every 30 minutes and pauses for 24 hours after a completed sweep, plus signed Activity/Recovery webhooks. Before persistence, each valid notification is resolved through one-way-keyed, server-owned per-user OAuth account bindings to every active Firebase connection and transactionally rechecked against each exact account token, the current token-root lifecycle revision, authoritative connection metadata, and account deletion. Retained Suunto account tokens may predate the root's newest OAuth revision; the binding matches the token generation while the current root revision is captured separately so later work cannot adopt a replacement lifecycle. Unknown, disconnected, deleting, malformed, and oversized signed deliveries are acknowledged as permanent drops without retained ingress; authentication failures remain rejected, while transient binding or durable-write failures return retryable errors. Accepted notifications durably stage one compact local-day ingress per active connection and acknowledge before retryable asynchronous queue fan-out. Queue creation and processing remain fenced to the captured token, root, and connection generations. Raw webhook samples are not retained, and the worker deletes any ingress that later becomes non-retryable. Suunto Sleep history requests also enqueue matching Health ranges of at most 28 days while the independent Health kill switch is enabled. Each response is bounded to 4 MiB, provider errors are made opaque before telemetry, and one provider 401 receives one guarded token-refresh retry. Connect, terminal-auth, disconnect, deletion, and scheduled derived-state repair reuse the same generation-fenced lifecycle contract as COROS. See [Suunto 24/7 Health integration](suunto-integration.md) for the complete provider mapping, delivery, rollback, and operations contract.

Garmin Health uses production-wide Ping/Pull callbacks for Daily, Stress Details, HRV, User Metrics, Body Composition, Pulse Ox, All-day Respiration, Blood Pressure, Skin Temperature, and Health Snapshot summaries. Callback URLs are treated as short-lived credentials: the public endpoint validates the exact Garmin host, family, token shape, and 24-hour upload window, deduplicates descriptors, resolves unique provider accounts in bounded batched lookups, and writes compact UID-scoped live queue batches before acknowledging. Ambiguous bindings are dropped, and the existing dispatcher expands valid batches into authenticated pulls asynchronously. Pull responses are capped at 10 MiB and 10,000 summaries, then normalized into daily/interval/point/profile records and bounded sample series. Writes checkpoint every 32 normalized records with only a digest, stable receipt time, cursor, and cumulative outcomes; a six-minute task budget advances the same live row to a fresh queue revision, and the next pull resumes only when the normalized digest matches. Raw provider responses are never staged. Queue admission, checkpoints, and every provider/Health write are fenced to the current queue revision, token credential, token-root OAuth generation, provider identity, connection generation, operational switch, and deletion state. New OAuth connections pin the provider identity; active legacy connections are verified against Garmin's authenticated user-ID endpoint before their first callback pull. Callback URLs are removed on every terminal queue outcome and stripped from failed-job copies. The normal Garmin history action adds a durable all-family Health cursor alongside Sleep for every eligible connected Pro user while Garmin Health is enabled. A dedicated single-concurrency worker requests inclusive windows of at most 90 days, persists progress after every window, paces Garmin calls, and rechecks the exact queue/lifecycle/deletion fence before each request. Summary Resender remains a bounded operational recovery tool. See [Garmin Health integration](garmin-integration.md) for the exact family mapping, exclusions, delivery contract, and rollback procedure.

## Stable metric catalog

Metric IDs describe stable product semantics. A provider name or native field name must never become a metric ID. Provider-specific meaning belongs in `native.metric`, `semanticVariant`, native units, qualifiers, and source metadata.

| Category | Stable metric IDs |
| --- | --- |
| Movement | `steps`, `wheelchair_pushes`, `distance`, `wheelchair_push_distance`, `floors_climbed`, `active_duration`, `moderate_intensity_duration`, `vigorous_intensity_duration`, `altitude` |
| Energy | `active_energy`, `basal_energy`, `total_energy` |
| Cardiovascular | `heart_rate`, `resting_heart_rate`, `heart_rate_variability`, `blood_oxygen_saturation`, `respiration_rate`, `blood_pressure_systolic`, `blood_pressure_diastolic`, `pulse_rate` |
| Wellness | `stress_level`, `stress_state`, `stress_duration`, `body_energy`, `body_energy_change`, `recovery_score` |
| Body | `body_weight`, `body_mass_index`, `body_fat`, `body_water`, `muscle_mass`, `bone_mass`, `skin_temperature_deviation` |
| Fitness | `vo2_max`, `fitness_age` |
| Sleep references | `sleep_duration`, `sleep_score` plus the applicable cardiovascular metric IDs for referenced Sleep vitals |

Each catalog entry fixes its value type and canonical unit. The current canonical units are count, meters, seconds, kilocalories, beats/minute, milliseconds, percentage, breaths/minute, kilograms, kg/m², mmHg, Celsius, ml/kg/min, years, score, and category.

### Metric semantics

Every value or reference includes:

- `aggregation`, such as total, average, minimum, maximum, latest, or sample;
- `semanticVariant`, which distinguishes meanings that must not be combined, such as a provider daily total and a ten-minute bucket total;
- `origin`: recorded, provider summary, or Quantified Self derived;
- `recordingMethod`: device, manual, provider calculated, Quantified Self calculated, or unknown;
- quality and coverage metadata;
- optional device attribution;
- a native metric/value/unit representation;
- a canonical value only when `normalizationStatus` is `canonical`.

`native_only` and `not_comparable` entries deliberately omit a canonical value. The runtime validator rejects a canonical unit or value that disagrees with the catalog.

## Firestore model

### Source records

`users/{uid}/healthSourceRecords/{sourceRecordId}` stores one provider source record. A source record contains its calendar date and interval, source type, opaque source key, opaque account key, ordered content revision, maximum observed revision-order watermark, coverage, device, metric entries, searchable `metricIds`, and sample-chunk IDs. Legacy records without the optional watermark use their content revision order as the initial watermark; no schema-version migration is required.

The source-record ID is a deterministic SHA-256 identifier derived from the Firebase UID, provider, raw provider account ID, provider record type, and provider record key. The account key is a separate deterministic hash. The persisted source key is another account-scoped deterministic hash of the provider record key, and the persisted revision token is a source-record-scoped hash of the adapter token. Raw provider account IDs, record keys, and revision tokens remain in writer memory only for identity, revision, and digest calculation; none is persisted or logged.

### Sample chunks

`users/{uid}/healthSampleChunks/{chunkId}` stores compact arrays for one provider source record, metric, semantic variant, and series. Offsets and value arrays are chunk-local and must align exactly. Coverage is repeated series-level metadata, so its `sampleCount` is the validated total across the source series rather than the current chunk length. Each chunk retains the provider receipt time so sample freshness does not substitute a local write timestamp.

Chunks are permanent leaf documents by schema. Firestore Rules do not grant access to descendants, which makes document-only deletion safe when a higher provider revision replaces stale chunks.

### Sync state

`users/{uid}/healthSyncState/{provider}` stores the safe aggregate state shown by Health: ready, permission missing, reconnect required, failed, unsupported, or disconnected, plus bounded timestamps and an opaque error code. Raw error messages and payload excerpts are rejected.

This collection is not the OAuth connection source of truth. Provider credentials and stable raw account identity remain in their existing server-owned integration stores.

For Garmin, Suunto and COROS, failed attempts carry the optional `retryPending` flag: true displays **Retrying**, while false or absent displays **Sync failed**. Successful and authoritative lifecycle status updates clear the flag; stale updates preserve newer state and source timestamps. Existing failed records keep their legacy display until a subsequent update; no migration or stored status-enum change is required. The flag is app-only operational metadata and is not added to MCP projections or consent.

Final failure status uses the queue's existing retry-exhaustion callback and commits with the live retry counter's DLQ transition. Only this status bookkeeping resolves a current credential inside the transaction, requiring the same account and OAuth generation and retaining all connection/root guards. Queue utilities, ownership, retry policy, provider requests and data/recovery write paths remain unchanged. Release the Health frontend and the existing Health/Sleep workers through separately approved deployments.

Pending status also requires the current queue revision and processing lease. The existing claim authorizes the owner without requiring legacy rows to have a stored UID; no queue ownership migration is introduced.

### Sports Lib scalar serialization boundary

Quantified Self pins `@sports-alliance/sports-lib@21.0.3` and uses its exported Health and Sleep data classes as the
canonical scalar serialization boundary. A canonical Health `value` metric stores a versioned `sportsLibData` envelope
inside that metric entry; a normalized Sleep session stores one versioned aggregate envelope at the session root. Each
entry in the envelope is the exact single-key JSON returned by the explicitly mapped class's `toJSON()` method:

```ts
{
  schemaVersion: 1;
  metrics: {
    value?: { Steps: 10000 };                 // Health metric entry
    duration?: { 'Sleep Duration': 28800 };  // Sleep session aggregate
  };
}
```

The field keys outside the Sports Lib JSON are Quantified Self semantic slots, not alternate Sports Lib type aliases.
Readers accept legacy scalar-only documents and the versioned representation. When the new representation exists, they
require the exact envelope version, allowlisted semantic key, canonical Sports Lib type key, one finite scalar, matching
value type, and an exact `fromJSON()`/`toJSON()` round trip. Unknown, alias, additional, ambiguous, non-finite, or
legacy-conflicting values fail closed. Successful reads consume and remove the internal envelope before projecting the
existing domain/result shape. After the guarded production migration reached a zero-candidate dry run, new writers use
the Sports Lib envelope as the only persisted canonical scalar copy. Health retains provider-native values and goal
metadata but omits duplicate `canonical` values; Sleep retains session structure, stages, samples, provenance, and
non-scalar score metadata but removes the duplicate aggregate paths on changed documents. Adapters cannot supply or
override the server-derived envelope. Legacy scalar readers remain available for rollback and untouched historical
documents during the observation window.

Existing legacy canonical fields may remain beside the new representation on untouched documents during the rollback
window; new and changed documents do not create another copy. Quantified Self still owns timestamps, provider/source
attribution, opaque account identity, revisions, quality, coverage, conflicts, stages,
bounded sample series, and raw provider fields. Sports Lib JSON never wraps a complete source record or Sleep session,
and no JSON object is added per sample point. Native-only and non-comparable values remain outside this canonical scalar
boundary.

## Hard bounds

Bounds protect Firestore document size, transaction limits, client reads, and projection memory. They are not a time-based retention policy.

| Boundary | Limit |
| --- | ---: |
| Metrics per source record | 128 |
| Sample points per chunk | 1,440 |
| Sample chunks per source record | 200 |
| Estimated source-record payload | 256 KiB |
| Estimated sample-chunk payload | 900 KiB |
| Estimated payload per revision | 4 MiB |
| Worst-case old + new replacement data | 8 MiB before index/protocol overhead |
| Summary query range | 366 calendar days |
| Sampled query range | 31 calendar days |
| Public source-record page | 1–32 source records; default 32 |
| Firestore source-record fetch | Public page plus one look-ahead source record |
| Public chunk page | 1–8 chunks; default 8 |
| Firestore chunk fetch | Public page plus one look-ahead chunk |
| Sample points returned | 1,440–11,520; default 10,000 |
| One Health workspace source aggregate | 2,048 source records |
| One Health workspace sample aggregate | 256 chunks and 100,000 whole sample points |
| One Health workspace serialized aggregate | 16 MiB across retained source records and chunks |
| Workout-backed Health query page | 128 event or activity candidates |
| One workout-backed Health query | 2,048 candidates and 1 MiB projected output |

The validator counts recognized input JSON-escaped UTF-8 bytes cumulatively while walking aligned metric/sample values, charges raw sample strings before trimming, and stops before retaining the element that would cross 4 MiB. The writer then cleans, measures, and retains one sample chunk at a time with the same cumulative ceiling before applying the exact final source-record-plus-chunks check. This bounds validation and construction amplification; the final estimate remains authoritative because repeated chunk metadata changes the persisted size.

The per-revision payload stays below half Firestore's 10 MiB transaction request limit because replacing a source record can both write the new revision and delete the previous revision. The largest combined source-record/chunk fetch, including both look-ahead documents, is under 17 MiB. That leaves material serialization and projection headroom below the 32 MB non-streaming response limit for a second-generation HTTP function. See the official [Firestore quotas](https://firebase.google.com/docs/firestore/quotas) and [Cloud Functions quotas](https://firebase.google.com/docs/functions/quotas).

Automatic indexes are disabled for every health collection except the date field needed by unfiltered range reads; the four explicit provider/metric/date composites remain available, alongside the source-type/metric/date composite for bounded manual Training references. This leaves write-request headroom for index entries and protocol overhead.

Sample projection never splits a stored chunk to fit a point budget. It returns only complete matching chunks and reports truncation. The chunk cursor identifies the last consumed source chunk, which also lets sparse provider-first pages advance when their matching result is empty.

## Revision and replacement contract

Provider adapters must supply a non-negative ordered revision and a bounded stable token. The writer hashes that token before persistence and calculates the content digest itself, excluding receipt/write timestamps so an exact redelivery remains idempotent. The source record separately stores `maxObservedRevisionOrder`; advancing that watermark for identical later content does not change the content revision shared with its sample chunks.

| Incoming revision | Result |
| --- | --- |
| No stored source record | Write the source record and all chunks atomically |
| Lower than `maxObservedRevisionOrder` | Return `stale`; write nothing |
| Same token and digest at the current watermark | Return `unchanged`; write nothing |
| Same token and digest above the current watermark | Advance only `maxObservedRevisionOrder`; return `unchanged` without rewriting chunks |
| At the current watermark with different token or content | Throw `HealthSourceRecordRevisionConflictError`; write nothing |
| Above the current watermark with different token or content | Atomically replace the source record, write current chunks, and delete stale leaf chunks |

Every transaction rechecks the account-deletion tombstone and user root through `getUserDeletionGuardStateInTransaction` before reading or writing feature data.

## Query and projection contract

`HealthRangeQuery -> HealthRangeResult` is the only public health range contract.

The query accepts inclusive `YYYY-MM-DD` boundaries, provider and metric filters, sample inclusion, page limits, point limits, and stable `{ calendarDate, id }` cursors. Both the browser and Functions validate the same limits and create the same Firestore plan.

Only one provider-or-metric predicate is used per Firestore collection to avoid a combinatorial index surface. Provider filtering takes precedence when both are supplied; the shared projector applies the remaining metric filter to the bounded source page. Paging is therefore source-page based: a page can contain fewer observations or chunks than its limit, including an empty matching sample page. Callers follow the corresponding cursor until its truncation flag is false.

Daily summaries, discovery, coverage, freshness, and conflicts describe the current source page. `sourceRecordAggregateComplete` and `sampleAggregateComplete` are true only when the corresponding result was produced without an input cursor and has no later page. A paged consumer combines observations/chunks across every page before presenting range-wide aggregates; `findHealthConflicts()` recomputes conflicts across source-record page boundaries. Each observation carries effective source-record-or-entry coverage and device attribution for this purpose.

The result contains:

- source-aware observations with native/canonical metric entries;
- complete sample chunks when requested;
- per-date observation and Sleep-reference IDs;
- metric discovery with providers, value types, canonical units, aggregations, semantic variants, origins, recording methods, first/last dates, and sample availability;
- per-provider/account and semantic-series coverage, including requested, recorded, missing, partial, and unknown day counts;
- per-provider/account semantic-series freshness with observed/received timestamps and explicit fresh, stale, or unknown state;
- conflicts between overlapping observations with identical canonical semantics but differing values, including origin, deterministic provider/account source pairs, and involved recording methods;
- independent source-record/chunk cursors and truncation flags.

The projector never fills gaps. A metric recorded on one of seven requested days reports one recorded day, not seven values with six zeroes.

### Direct and server reads

`AppHealthService.watchRange()` remains the bounded live one-page path. It uses owner-scoped Firestore listeners, then runs the shared projector in the app. Separate source-record/chunk listeners can emit one side of an atomic replacement first; the projector suppresses any chunk whose revision disagrees with a parent source record present in the same source page, reports `sampleRevisionMismatchCount`, and marks the sample aggregate incomplete until the listeners converge.

`AppHealthService.loadMetricRange()` is the `/health` workspace path. It accepts exactly one selected metric, deliberately omits provider predicates, and uses the metric/date indexes so a provider-first page cannot fill with unrelated metric families. It walks source records in pages of 32 and chunks in pages of 8, retaining only the bounded aggregate described above. Provider filters are then applied locally and are never persisted as a preferred source. The loader stops at the first aggregate cap and returns an explicit incomplete state instead of silently projecting a partial result.

Catalog availability is resolved separately across all stored Health history. `AppHealthService.loadAvailableMetricIds()` runs one owner-scoped, server-resolved indexed count capped at one match for each stable metric ID; it never downloads or scans the user's complete Health history. Sleep availability uses a one-document query against the normalized Sleep-session collection. The already bounded selected-window and fixed 30-day priority Sleep reads also keep HRV available when they contain average or overnight HRV but no standalone Health HRV record exists. Health and Sleep apply successful availability results independently: a pending, denied, or failed domain remains unfiltered so a transient read problem cannot create a false absence, while the other domain can still hide confirmed absences. A visible notice explains the degraded state after a denied or failed check. After the checks settle, an unavailable selected/default metric falls back in product priority order (Sleep, Heart rate, HRV) and then to the first displayed catalog metric. Provider sync timestamp advances re-run Health metric availability discovery.

After every page is loaded, `projectLoadedHealthRange()` recomputes observations, sample revision filtering, coverage, freshness, daily references, and conflicts over the entire retained aggregate. The workspace ignores results from stale in-flight requests after metric/range navigation and refreshes the selected metric plus its priority summaries when Health sync-state timestamps advance.

The app's read-only sample viewer supports up to 90 days by loading existing chunks in successive windows of at most 31 days, with the same 8-chunk pages and **one cumulative** 256-chunk/100,000-point/16-MiB budget (not a fresh budget per window). Heart rate keeps a separate 1-year exception: it walks those same bounded windows and creates temporary daily `HealthMetricValue` entries before projection rather than drawing a year-long intraday trace. No Function, provider request, Firestore schema/index/rule change, write, or migration is involved. Existing histories therefore work without waiting for a new sync. The public callable and MCP sample-query limit remains 31 days.

`health-heart-rate-summary.helper.ts` only summarizes canonical recorded `activity_interval_average`, `activity_interval_minimum`, `activity_interval_maximum`, and `daily_15_second` HR series. Each source record, series, account, device, provider-local date and UTC offset remains independent. Means are unweighted arithmetic means of valid recorded samples, not averages of chunk averages or estimates for missing intervals. Identical timestamp duplicates count once; conflicting duplicates, missing chunk indices, and mixed parent revisions invalidate the affected derived group. Parent ownership, membership, provider/account, date/offset, bounds, and revision must match. A truncated read drops its boundary date and all later days from calculated results, preventing a partial page from becoming a misleading daily mean; the original provider summaries remain available. Normal source/day coverage is never upgraded by this calculation. QS-derived entries use existing canonical Sports Lib display conversion and explicit derived origin/calculation metadata, and are never persisted.

Provider-reported daily extrema and Garmin's rolling 7-day mean keep their own series. A calculated daily mean is added for Garmin's representative samples without duplicating its reported extrema. Suunto's mean/lowest/highest interval averages are explicitly named as such, never called true daily HR extremes. Optional recorded interval minima/maxima have separate calculated summaries. The explorer promotes the reading name to the chart heading with provider attribution underneath, explains the time periods/calculations, and identifies omitted sample-only providers even when another source has summary charts. Snapshot HR retains session-specific labels and is not treated as all-day HR. The existing sample-only empty state still handles a completely empty long-range view.

`AppHealthService.queryRangeViaServer()` calls `queryHealthRange` for consumers that need an authenticated server read. The server executes source-record and chunk queries in one read-only Firestore transaction so both snapshots share one consistent read time.

The callable derives the data owner exclusively from `request.auth.uid`, requires App Check, validates every bound, logs only a safe error class, and returns the same `HealthRangeResult` shape.

### Workout-backed Weight and VO2 max

`queryActivityHealthRange` is a separate Health-only contract rather than an extension of `HealthRangeResult`. The frontend sends exactly `body_weight` or `vo2_max` plus the selected Health window's inclusive start/end milliseconds. The callable derives `users/{uid}` from Authentication, requires App Check, reads exact 128-document internal pages, and stops explicitly at 2,048 candidates or 1 MiB of projected output. It selects only the metric, source timestamps, bounded source fields, and activity type needed for projection. The response contains one-way observation and source-account keys, canonical values/units, provider, and a bounded discipline; it excludes event/activity IDs, names, locations, Firebase UIDs, provider account IDs, and raw creator fields. Candidates whose provider cannot be recognized are counted toward the safety bound but omitted instead of receiving invented Quantified Self provenance.

Weight reads `events.startDate + stats.Weight`. Sports Lib profile Weight is repeated on child activities, so querying the parent event emits at most one context observation per imported event. Legacy event roots can omit provider attribution; for those candidates the callable batch-reads the exact server-owned Garmin, Suunto, COROS, and Wahoo event-metadata documents. Exactly one provider match is required, provider-account identity contributes only to the one-way source key, and ambiguous or unknown provenance is omitted instead of guessed. This is labelled `workout_profile_context`: it is not a weigh-in and is shown only when the active provider-filtered window contains no real `body_weight` Health observation.

VO2 max ranges candidates with `activities.startDate + stats.\`VO2 Max\`` and plots each retained value at that same child activity timestamp. This keeps an in-window child activity discoverable even when a merged parent event started outside the selected range. The individual activity preserves its discipline, whereas the parent event reduces child VO2 values to a maximum and is therefore deliberately excluded. Workout series use `workout_imported_<discipline>` and remain separate by provider, opaque account, discipline, origin, recording method, and unit. Consecutive identical values are collapsed within one source/discipline run by retaining its latest observation; a later changed value begins another run. Provider Health User Metrics and workout estimates are never averaged or merged.

The two indexed paths are `events(startDate, stats.Weight, __name__)` and `activities(startDate, stats.\`VO2 Max\`, __name__)`, ascending. The client never queries `events` or `activities` directly. No historical migration or backfill is needed because the projection reads already imported workout documents on demand.

## Conflict policy

Source records remain source-aware. The foundation does not pick a preferred provider, blend values, or hide duplicates.

A conflict is emitted only when canonical entries share metric ID, calendar date, aggregation, semantic variant, origin, canonical unit, and overlapping time intervals, come from different provider/account sources, and contain different scalar values. Native-only entries and different semantic variants are not declared conflicts.

The Health workspace defines no preferred-source policy for calculations or the metric explorer. Overview cards and Highlights remember display-only source choices, without changing that data policy. It gives every provider/account/aggregation/semantic variant/origin/recording method/unit its own labeled series, isolates native-only or non-comparable values, and highlights comparable conflicts without selecting or averaging either value. Multiple accounts use local ordinal labels; opaque account keys are never rendered.

## Health workspace contract

The Health explorer hides `distance`, `active_duration`, and `altitude` from both the complete and availability-filtered
metric pickers. Previously saved selections of these metrics fall back to Resting heart rate through the normal workspace
selection handling. This is a frontend display policy only: provider requests, ingestion, storage, shared metric definitions,
and MCP access are unchanged. Steps, floors climbed, and moderate/vigorous intensity durations remain selectable.
Garmin imports distance and active duration from `dailies`, bundled with steps, energy, heart rate, and stress.
Altitude is mapped from Suunto 24/7 Activity `entryData.Altitude` into interval sample chunks; the Garmin Health mapper
does not emit altitude. Suunto's same Activity response also supplies heart-rate and other 24/7 samples, so there is no
altitude-only request to disable in the current integration. Altitude readings are not workout ascent/descent totals.

Health uses the shared `app-compact-row` primitive for Highlights and provider chart sections, with its compact stacked
layout. Dividers separate sections instead of nested card outlines; the metric explorer and normalized Sleep chart do
not add another card wrapper. The Sources sheet, date controls, observation-table disclosure, provider isolation,
Sports Lib display formatting, chart calculations, and data-loading behavior are unchanged. See
[`frontend-ui.md`](./frontend-ui.md#shared-compact-rows) for the shared presentation API.

Highlight trend charts retain a visible, Sports Lib-formatted Y-axis and gridlines within their compact height.
Their X-axis shows recorded-local time for one-day windows and dates for longer windows, using a compact tick target.
ECharts reserves label space and suppresses overlapping labels on both axes without increasing the chart height.
Health metric lines use a consistent 1px stroke in Highlights and the explorer, including coloured HRV segments.
Hover retains that stroke weight; data markers, personal-range shading, and the shared Sleep chart are unchanged.

Health and Dashboard Health charts share explicit source/reading labels: daily resting HR, average sleep HR and minimum
sleep HR are not interchangeable. Full numeric cards show the selected record's provider-calendar date and series device
attribution when available; no physical device is guessed from a provider/account. Invalid calendar dates are omitted,
not normalized into a different day. Dates retain the normal metadata style; numeric emphasis stays on the unit.
Source captions and menu triggers wrap
instead of truncating their measurement meaning. Health's Sleep highlights name Sleep HRV and average sleep HR explicitly.
Dashboard/library thumbnails retain a visible source caption. Library rows include the full source/reading and sparse
evidence in their accessible description outside the decorative, accessibility-hidden thumbnail.

The shared Health chart model selects dots for one or two numeric observation times, or histories with no nearby
readings to connect. These views state the recorded reading count and **No trend inferred**. For longer line histories,
gaps use three times the median positive recorded cadence, bounded by metric-specific presentation limits: three days
for daily physiology and other routine numeric signals, fourteen days for body weight/composition and paired blood
pressure readings, and thirty-five days for VO₂ max and fitness age estimates. Skin-temperature deviation retains the
three-day limit, not the body-composition limit. These are visual continuity limits, not physiological thresholds;
one or two observation times still use dots regardless of metric. Intraday cadence stays adaptive. Missing periods
remain gaps, and isolated readings remain visible even in compact charts. Bars and categorical states retain their
existing representation. The same policy reaches Highlights, explorer charts, Health overview cards, Dashboard tiles
and their thumbnails without changing source identities, source preferences, readings, units, HRV baselines or queries.
This is frontend presentation only: no MCP/Assistant metric or consent contract, manual-entry mutation, Training
calculation, Firestore schema/rule, Function, migration or deployment requirement changes.

Exactly two canonical numeric observations in one point-only source/reading series also expose a shared
`twoReadingComparisonText`: signed recorded difference plus both provider-calendar dates, formatted by the app date
formatter and canonical Sports Lib/user-unit path. Same-day readings show their recorded-local times and offsets.
This is not a trend, slope, interpolation, causal claim or medical interpretation; dots and **No trend inferred** remain.
The summary is withheld for native-only scales, totals, categories, invalid dates/timestamps, duplicate timestamps,
single readings and histories with more than two observations. Sources are never joined to manufacture a pair.
Health overview/history/Highlights and Dashboard Health/HRV cards render the same text. Health thumbnails retain their
compact layout and carry it through the model's accessible description and library source tooltip.

### Public Health previews

The homepage introduces Health after the Training section and links to the indexable, prerendered
`/features/health` overview. Both surfaces consume `HEALTH_FEATURE_CONTENT` and the same deferred
`HealthPreviewComponent`. That component only adapts deterministic, source-labelled sample data; it does not
read account data or initialize Health data services. The public page explains that Health remains in beta
and is available to every signed-in user, with the existing provider connection and history-import requirements.

Sleep uses the existing standalone `ChartsSleepTrendComponent` (still re-exported by `AppChartsModule` for
workspace/dashboard consumers) and `HealthSleepStageSummaryComponent`. HRV and weight use
`HealthMetricSeriesChartComponent`, the canonical display helpers, and the same HRV personal-range helpers
as Health. Changes to those renderers, colours, tooltips, and interactions therefore apply in the app, on home,
and on the feature page. No public-only chart renderer or chart options are maintained. The HRV fixture
includes baseline history outside its visible 14-day window; sleep stage totals agree with the sample night.
SSR emits the copy, links, metadata, and preview placeholders; charts load in the browser when in view.

### Authenticated workspace

The authenticated `/health` route is client-rendered and `noindex`, with owner-scoped reads for every signed-in, onboarded user. All signed-in users see a **Health** item without a beta badge after Dashboard, Calendar, and Training in primary navigation; signed-out navigation does not expose it. There is no UID allowlist for workspace navigation. The Dashboard header does not duplicate the Health or Training navigation links. Provider connection and history-import plan checks are unchanged. Each selectable metric can also be added as an independently configured owner dashboard tile; the Health workspace remains the full explorer.

### Category overview

#### Calmer change summary

On Health's **All** overview, **Your recovery** sits before the existing highlights and metric cards.
The same flat shared component uses a compact **At a glance** presentation before Dashboard Today for the signed-in
owner, following the existing Show/Hide Today preference. It is absent from another person's Dashboard, focused metric history and category views.
It does not hide, reorder or rewrite saved Dashboard charts or change the Health card availability rules.

The heading, accent rail and disclosure are presentation-only `SummaryDisclosureComponent` inputs/projection slots.
The same shell hosts `NoteComparisonSummaryComponent` on the private note destination and public homepage/Health
example, but it does not reuse recovery/Glance classification or headline builders for note differences. Their neutral
source-labelled rows and optional median table are described in [Timeline notes](timeline-notes.md#beforeafter-comparisons).

Health's recovery summary covers Sleep and nightly HRV from reads already owned by that surface. Existing HRV
personal-range classifications count as assessed evidence: positive means within range, caution/negative means
outside range, and neutral/missing baseline or recent average means insufficient evidence. Within range is not
proof of a stable time trend or a medical all-clear. Sleep is recorded context, not a newly classified normal signal.
Dashboard's `dashboard-glance.helper.ts` projects five existing Today assessments: Readiness's Ready/Mixed/Recover
label and score, the TSS-backed training-state label, recorded Sleep score/date, HRV's personal range and overnight
HR's existing sleep-source baseline tone. It consumes already-formatted values and reuses those assessments unchanged.
Sleep adds no good/bad score threshold; overnight HR is not daily resting HR. No anomaly engine, extra score,
threshold, query or cross-source average is added. The Training workspace and its calculations are unchanged.

Health keeps its comparison counts and outside-range signals visible with their source. Dashboard shows only one
sentence combining the existing Ready label, training state and recorded sleep on ordinary days, without counts,
another score, scope rows, repeated notices or disclaimer copy.
Its surface-free accent rail reflects that same dominant state without a separate status icon; recorded, insufficient and
loading evidence stay neutral rather than borrowing the within-range appearance. Color is supplementary to the sentence.
The combined Dashboard summary prioritizes existing caution/outside-range, unavailable, insufficient and loading
states before the normal-day sentence, showing at most two attention clauses. `attention`/`available` presentation
states preserve existing assessments without calling them personal ranges. Missing data cannot become an all-clear.
Dashboard is always sentence-only: no disclosure control or mounted evidence breakdown, including Mixed/Recover,
missing, failed and loading states. The existing Today card retains the scores, charts and supporting evidence instead
of duplicating them under the sentence. Yesterday's sleep cannot satisfy today's Readiness gate and any older score
in Today is explicitly last available. TSS training state stays independent when sleep is loading or fails, and a missing
training-state classification cannot become available. Loading remains a loading sentence.
Health retains its **Show details** disclosure for source-separated evidence, existing range/baseline wording and recorded
dates using shared local date and canonical metric formatters. It resets silently when the owner or presentation changes.
Loading, failed refreshes, bounded incomplete reads and missing evidence remain distinct from within range.
Health follows the same selected Highlight account and semantic series, with missing or filtered choices unavailable without
overwriting preferences. Dashboard attributes Sleep and HRV independently from their already-loaded evidence,
matching HRV's actual latest observation rather than borrowing the source of the newest Sleep night or a paged chart.
Multiple matching accounts/providers say **Multiple recorded sources**; a missing attribution is left explicit.
HRV details label the assessed seven-day average separately from the latest nightly reading, reusing the existing
Sports Lib-formatted values. Rejected numeric ranges cannot retain a within/outside-range conclusion in their details;
valid neutral baseline/recent-night progress stays visible. The disclosure is local, resets on owner change, emits selection
haptics only for user toggles and never writes settings.

MCP impact: presentation only. No exposed metrics, read/write contracts, scopes, consent, provider actions,
backend requests, Training calculations or storage schemas change. No migration, Rules or Functions deployment is required.

The Health landing view groups the existing available catalog into Body, Vitals, Movement & energy, Recovery & sleep, and Fitness. This is presentation only: the canonical stored categories and IDs remain unchanged. On both mobile and desktop, All shows the existing **Your recent Health** highlights first, then selects at most six other available metrics in product order (Weight, HRV, resting heart rate, Steps, VO₂ max, Sleep), filling missing slots from available categories. Only exact metric IDs already represented by a currently visible highlight are excluded from All's cards; if a highlight is unavailable or filtered away, the corresponding catalog card remains eligible. A category hides the highlight block and shows all of its available metrics, including those covered by highlights on All. Category counts and lifetime availability are not reduced. Unverified catalog entries remain visible under the existing independent availability rules; an empty 30-day card does not imply no lifetime history. When highlights cover every available metric, the empty card grid does not falsely claim that no readings exist.

Cards reuse `DashboardHealthChartComponent` in a fixed 30-day overview mode, `DashboardHealthService`, the shared three-read queue/cache, canonical Sports Lib unit formatting, and existing ECharts/Sleep renderers. Reads start near the viewport and are cancelled on card teardown. Source changes and user-unit changes reproject bounded evidence locally. The overview applies workspace provider filters to Health, baseline, workout-context and Sleep evidence before source selection. Each metric remembers its explicit source/reading choice in account settings across visits, category changes and provider updates; a filtered or missing selected reading stays explicitly unavailable. No cross-source latest value or average is calculated. The recorded date comes from the selected observation's provider-calendar date, never its receipt time. Failed refreshes retain prior readings with the shared stale-source notice.

View history reveals only the selected metric's full-width charts and source-observation table, never unrelated highlights above it. The priority summary is projected into the category overview's highlight slot, retaining the existing source tabs, remembered highlight-source choices, chart renderers and data windows. Back to overview keeps category/card source choices, date range and global provider filters. The overview and its highlights stay mounted while hidden so source choices and completed reads survive this round trip; switching accounts clears its private state. Providers discovered by overview cards join the existing owner-scoped in-memory Sources inventory. The overview does not claim a source is absent based on the remembered detail metric; individual cards show their own availability. Its 30-day anchor advances on sync/manual refresh or when returning from history after midnight. The existing header Sources sheet and Add measurement dialog remain the entry points. Successful manual saves reveal their metric/date in history. Imported rows remain read-only, and all eight manual types, paired blood pressure/pulse, VO₂ metadata, mutation IDs and revision checks use the existing path.

MCP impact: no public metric IDs, types, units, allowlists, scopes, consent, measurement read/write proposals, Assistant reviews or plugin contracts change. This layout reuses already-supported Health data and manual entry capabilities. It adds no FTP, max-HR or threshold-HR ingestion/reference contract, Training calculation, provider action, backend write path, migration or deployment requirement.

The workspace opens on the category overview; detailed history initially selects Resting heart rate for the latest 30 days when that metric is available. Highlights keep the priority order Sleep, Heart rate, then HRV and keep differing source semantics separate. HRV is shown only when an individual nightly recovery series has at least three observations in the current 14-day highlight window. The workspace loads 73 days of summaries so every plotted highlight date, including the oldest one, can be graded using its own complete preceding 60-day personal-range window. The selected HRV explorer loads a separate bounded 60-day pre-window summary context and includes the same pre-window span in its Sleep read; this gives the first visible date a complete baseline without expanding the visible date range or loading sample chunks. Stable opaque series identities join that context to the visible provider/account/semantic series without exposing account keys. Multiple eligible nightly values on one calendar day reduce to a median before the baseline calculation, preventing duplicate summaries from giving one night extra weight. The reusable personal-range and chart-overlay helpers calculate and render the same model in Highlights and the explorer. The baseline is the mean and population standard deviation from distinct days. One standard deviation around the mean is the normal band, between one and two deviations is cautionary, and beyond two is far outside; distance is symmetric, so an unusually high HRV can also be cautionary. The headline status compares the current seven-day average, requiring at least three distinct recent nights, with today's rolling 60-day range. Separately, each plotted nightly value is graded against the 60-day range ending on that date. Dates without enough point-in-time baseline data remain neutral. Explicit ECharts line segments and points preserve those historical green/yellow/red/neutral statuses instead of being recolored from the latest headline; the tooltip names the status for the hovered night. The shaded band follows each observation's own rolling range rather than repeating the selected window's final range. The shared ECharts renderer uses an invisible lower-bound series plus a filled range-width series, on a separate daily timeline from the window start through its end, including actual observation timestamps. The band steps forward using only history at each timestamp and remains visible through missing readings while 14 distinct days remain in the trailing 60 days. Measurements remain gaps; baseline-building dates stay unshaded. Axis bounds include all displayed historical ranges, and tooltips show the range on the hovered date using Sports Lib formatting. Both the compact Highlight and full explorer use this same renderer; the existing baseline calculation and source separation are unchanged. This deliberately approximates Suunto's personal-range presentation without claiming its unpublished proprietary calculation, and it is not a medical interpretation. A lone sleep-derived HRV scalar already present in the Sleep highlight is not repeated in a mostly empty HRV card. Every baseline remains scoped to one provider, local account, aggregation, semantic variant, origin, recording method, and unit; values are never blended across those boundaries. The explorer groups the user's available historical metrics by the stable catalog categories; an empty current date window does not remove a Health metric that exists elsewhere in Health history. Its Suunto Stress state chart preserves the provider's documented category order and maps relaxing, active, passive, and stressful to the app's green, blue, gray, and red palette through a discrete ECharts data dimension. Line segments, points, axis labels, and tooltip markers use the same mapping, while category text and vertical position keep the state understandable without color. Average or overnight HRV found in the loaded selected or recent Sleep sessions can also surface HRV for legacy/unreferenced Sleep data. `/health?metric=<registered-metric-id>` opens detailed history, including `metric=sleep`; `/health` opens the category overview. Opening an overview card or Highlight, choosing a different metric, and returning to overview add Angular Router history entries. Browser Back/Forward restores the metric and overview/detail visibility without another navigation, settings write, haptic pulse, or reset of the inspected date window and provider filters. Valid URL metrics take precedence over late account-settings hydration; invalid parameters leave the overview using its saved selection. Catalog availability fallback replaces the current entry, and an account change clears the metric parameter and pending metric navigation. Unrelated query parameters and fragments are retained. The selected metric and `today`, `14d`, `30d`, `90d`, or `1y` range are validated and stored together as the client-owned `appSettings.healthWorkspace` account preference; a missing or invalid metric falls back to Resting heart rate and a missing or invalid range falls back to 30 days. Detailed samples are loaded through 90 days by the app reader in shared-contract-sized 31-day Firestore windows under one cumulative 256-chunk, 100,000-point and 16 MiB budget. The 1-year choice remains available for daily-summary readings and the existing calculated Heart-rate daily view. When the active provider selection is sample-only, Health, dashboard tiles and the dashboard configurator disable 1 year and normalize an older saved 1-year selection to 90 days. This app-only aggregation does not change the MCP or callable representative-sample contract, which remains 31 days. Late settings hydration restores untouched selections without replacing a choice made in the current session, and queued writes are fenced to the signed-in UID. The older/newer window position and provider filters remain local to the current workspace session and reset on the next visit. Today is one calendar day and can be paged one day at a time.

Heart-rate presentation leads with **Heart rate** and **Average sleep HR**. The shared Material measurement menu puts minimum sleep HR, naps, recorded lows/highs, rolling averages and unknown/native variants under **More measurements** when primary readings exist. A saved secondary selection remains named on the trigger and checked in that submenu; secondary-only histories remain directly accessible. Source menus still contain only the selected measurement's sources. Daytime Garmin `daily_15_second`, Suunto `activity_interval_average` and their QS daily means share the frontend `daytime` measurement choice. Daily means remain explicitly labeled **Latest daily average** and **Calculated by QS**, with recording explanations and coverage retained. Extrema and rolling averages are not equated with daytime averages, sleep HR or resting HR.

To keep a chosen daytime source through resolution changes, the frontend projection derives an optional `alternateResolutionKey` for the exact canonical daytime/daily-mean pair. Its identity retains provider, account, unit, value type and normalization; only the known aggregation, semantic variant, origin and recording method change to that pair's counterpart. Exact saved keys take precedence. Only one eligible matching counterpart can resolve a missing key, and resolution never writes settings. Different accounts, native values, sleep readings, extrema, missing data and ambiguous matches do not become fallbacks. Existing opaque IDs and stored preference schemas are unchanged. This applies to Health history and Dashboard/overview projections, with no new reads, provider imports, calculation changes, Training changes or MCP/Assistant surface changes.

Overview and Dashboard titles describe the selected heart-rate/resting-HR reading and sleep SpO₂ statistic. Overview **View history** saves its current selected series through the existing `metricSources` preference before navigation; detailed Heart-rate history initially renders only the chosen source within the chosen measurement. A local **Compare sources** action reveals other eligible source charts separately, with the selected source first; hiding comparison does not write preferences or change selection. Other missing pins remain explicitly unavailable. The shared picker first selects the measurement, then lists only sources for that measurement. History's coverage notice describes per-chart completeness without adding missing days across unrelated series. A resting-HR support note explains that Suunto's imported daytime and sleep HR are separate from Garmin's daily resting summary; this integration does not import separate Suunto resting HR.

HRV history uses the same shared measurement/source picker and selected-source-only chart presentation. Dedicated overnight averages (`overnight_rmssd`, `overnight_average`, then Sleep `sleep_overnight_hrv`) lead automatic selection ahead of a generic Sleep-session average or spot/intraday statistic. Explicit saved pins, including secondary or unavailable readings, retain precedence. **Overnight HRV** is the primary measurement; **Average sleep HRV**, within-night readings, highest five-minute HRV, RMSSD spot checks, SDRR overall-variation spot checks and daytime HRV remain distinct secondary choices. Unknown and native-format readings remain separate. Comparing sources renders individual charts for the selected measurement, without merging records or borrowing a baseline. The nightly summary presents the existing seven-day average, latest recorded night/date, and 60-day range together; neutral states retain the latest night and baseline progress. All values use Sports Lib unit formatting, the chart continues to plot nightly observations and historical range bands, and average/range calculations are explicitly attributed to QS. This frontend presentation change adds no reads, calculations, Training behavior, stored fields, or MCP/Assistant contract changes. The production/beta total-script ceiling increases from 13,600 to 13,610 kB after the new view exceeded the previous ceiling by 5.50 kB; the 1,460 kB initial-script limit and public startup checks remain in force.

Detailed Heart-rate history leads with a prominent existing Sports Lib-formatted **Latest reading**, its recorded date and visible source-specific recording coverage. The selected source stays in the compact measurement/source picker; comparison charts name each provider/account. The shared history header retains the metric picker, date navigation and accessible dashboard icon action without repeating the explorer heading. Background recording-method explanations move to **Recording details**, alongside update information, device, raw reading count and plotted-point reduction. Sparse-history and two-reading caveats, QS calculation attribution, source-format labels and incomplete-load/conflict alerts remain visible. Unknown completeness is never described as complete. Comparison and recording disclosures are local presentation state and use the shared haptic service only for deliberate valid actions. These changes do not change reads, calculations, source keys, preference schemas, MCP/Assistant contracts or provider imports.

Health display copy uses **Recorded readings**, **Reading type**, **Updates**, and explicit recording-completeness messages instead of storage, normalization or query terminology. Source-format values remain marked and non-comparable; differing readings remain visible and marked. The recorded-day counts, uncertainty, daily-average versus extrema meanings and QS calculation attribution are preserved. Loading/truncation/revision notices describe missing or updating readings and the user's next action without exposing internal limits or chunk names. Semantic labels and accessible chart descriptions share the same frontend presentation helpers; source keys, normalization flags, calculations and server contracts remain unchanged.

These are frontend presentation and selection changes only. Canonical metric IDs, units, source identities, saved preference shapes, ingestion, calculations and read bounds are unchanged. MCP impact review: no MCP/Assistant exposed metric, data/tool contract, consent, mutation or bundled instruction changes; no new imported reading is exposed through those surfaces.

Totals render as bars, scalar or point readings as lines/points, and categorical readings as stepped series. Health metric charts use the shared ECharts host, theme, tooltip, resize, and mobile-interaction stack; Sleep continues to reuse its normalized Sleep chart. Each chart point retains its source-recorded timezone offset. Axis labels select the nearest reading's offset and tooltips use the exact reading's offset, preventing a provider-local day from being presented as the preceding UTC day while still handling offset changes across travel or daylight-saving transitions. When no valid offset exists, the deterministic UTC fallback remains. Detailed chunks load for Today, 14-day, 30-day, and 90-day windows. The 1-year view uses stored summaries, plus the calculated Heart-rate daily projection where applicable; sample-only selections are capped at 90 days. Today combines the day's source-attributed summaries with any available intra-day chunks, but it does not imply continuous coverage where a provider supplies intermittent samples or daily summaries only. Coverage, freshness, device attribution, partial results, superseded revisions, conflicts, and safe sync state stay visible. The expandable source-observation table is the accessible textual equivalent of the charts.

The **Sources** action sits beside the Health title on mobile and desktop through the shared header's `pageHeaderTitleActions` slot. Its standard Material bottom sheet owns source selection, provider recency/status, and the Connectivity link; there is no separate source footer, inline source-chip row, or bottom View options control. The draft applies to Highlights and the metric explorer together, without blending series or changing data queries. Known sources accumulate from existing successful Health, Sleep, activity-context, and sync-state reads in an owner-scoped in-memory inventory. This keeps choices stable across metric/window navigation without a new inventory query; switching accounts clears both inventory and filters. A selected provider remains selected even when the current metric/window has no readings, with an explicit empty state and Show all sources escape. All sources is represented by an empty filter; a lone provider is attribution-only. An unchanged draft preserves the filter, Cancel changes nothing, and auth, metric, window changes, or teardown invalidate an open draft. Sources needing attention are summarized by a small header indicator and explained in the sheet.

In detailed history on both mobile and desktop, the metric heading itself is a Material button opening a **Choose metric** bottom sheet. There is no separate outlined select or duplicate heading. The sheet reuses the available category groups and metric icons, keeps availability reactive while open, and focuses/marks the current choice. Selection applies immediately through the existing saved-preference path; dismissal leaves it unchanged and restores focus to the title. Auth, metric/window changes, returning to overview, and teardown invalidate late selections. The previous desktop metric rail is replaced by full-width history; source selection is unchanged.

Date controls remain local to the chart. On mobile (up to 720px), a compact Material range menu sits between the older/newer arrows; desktop retains the inline range toggle. The inspected dates and Today jump have their own full-width row below the metric heading. Metric/range changes and explicit Highlight or overview metric source choices enter the existing account-settings write queue; workspace source filters remain local and independent of those display choices. Selection feedback uses the shared haptic service, without feedback for hydration or unchanged Apply. The shell owns feedback for route-path changes; query-only changes keep feedback with the active workspace, avoiding a duplicate pulse for metric navigation. This navigation change has no MCP/Assistant wire impact: the eight manual measurement types, units, paired blood-pressure/pulse fields, VO₂ metadata, mutation/revision checks, independent `measurements:write` consent, and proposal/review contracts remain unchanged; no imported measurement or new stored field is exposed.

Transient preference saves and additional source reads share a reserved 24px progress slot in the inspected-date row, with a Material spinner, tooltip, and polite screen-reader status. They do not insert banners above the plots: those banners changed the available flex height and repeatedly resized desktop charts as data settled. Available readings remain mounted during partial-source loading. Actual source failures and save failures remain explicit notices, including the existing save Retry action. Timeline-note arrivals continue to update overlay series only, without resizing chart axes or changing the grid. Query bounds, source separation, owner fences, and note visibility are unchanged.

Highlights with multiple sources use standard Material tabs, keeping every source’s latest Sports Lib-formatted reading in its tab label while mounting one chart or Sleep summary at a time. Each of Sleep, Heart rate, and HRV stores its explicit selection under appSettings.healthWorkspace.highlightSources. The preference contains only a stable opaque provider/account view key, independent of timestamps, ordinal labels, units, or the currently selected semantic variant; it does not make that provider authoritative. Missing or filtered choices select an explicit Preferred source / Unavailable placeholder, never another account's chart or Sleep summary. Available tabs remain deliberate replacement choices. No preference is written for hydration, missing data, data reordering, or an unchanged tab. Per-highlight touched state protects local choices from late settings echoes while still hydrating untouched highlights. Writes merge only touched Highlight keys through the existing owner-scoped settings path and serialized metric/range queue, including UID fences and the save-failure/Retry notice. Sleep and HRV attribution and calculations, source filters, queries, ingestion, and backend schemas remain unchanged.

Overview cards store explicit choices separately under `appSettings.healthWorkspace.metricSources`, keyed by registered Health metric (including `sleep`). Numeric preferences retain the complete opaque source/reading series identity, so average/minimum and daily/Sleep readings cannot substitute for each other. Sleep overview preferences hash the existing provider/account selector into an opaque key; the shared Dashboard adapter resolves that alias alongside legacy saved Sleep tile keys without exposing raw account IDs in the preference. Existing Dashboard tiles retain their independent source choices, and detailed history still renders all sources. Automatic overview defaults remain automatic until a user chooses a source. Per-metric touched state protects optimistic choices from late settings, while untouched preferences hydrate independently across visits. Writes include only touched metric entries, merge with existing settings, reuse the metric/range queue and owner fences, and retain failed selections for Retry. Account changes clear local choices and discard queued writes for the old owner. A saved card remains visible when its source is missing or filtered; no alternative source is selected. The overview has a reserved save-progress slot; save failures and Retry are outside the hidden history container and remain accessible in either view.

This adds only client-owned display settings through the existing owner-only Firestore settings path. No new callable, rules, index, migration, or deployment of Functions is needed. MCP/Assistant read and mutation contracts, scopes/consent, exposed metrics, manual-measurement types/units/revisions, ingestion and Training calculations are unaffected; no data-write surface is expanded.

The legacy Dashboard HRV adapter also keeps an absent preferred account or locally chosen reading unavailable instead
of substituting the first chart. Its existing Health account preference is unchanged, and local choices do not overwrite
that preference. A shared source picker permits an explicit replacement when another reading is available. Both HRV
and Highlight tabs keep position-based component identity with source-controlled selection, preventing Material from
silently preserving a different active tab during preference hydration or source reordering.

The **Today’s heart rate** highlight uses only canonical recorded-device all-day chunks: Garmin `daily_15_second` representative samples and Suunto `activity_interval_average` readings. It does not substitute scalar summaries, daily extrema, Garmin's rolling seven-day average, Sleep HR, resting HR, COROS HRV-associated HR, or snapshots. Its bounded sample read covers today and the adjacent provider calendar dates, then clips actual timestamps to the viewer's local midnight-to-midnight window (including DST). This avoids losing midnight readings when provider and viewer calendar dates differ. Each eligible account stays separate; the latest Sports Lib-formatted value is accompanied by its local recorded time and timezone, not a live claim. Providers without today's eligible points and the whole card when empty are hidden, including under source filtering. When only another account has points, the saved source stays explicitly unavailable until the user selects a replacement. Same-user background refreshes retain loaded content until replacement data resolves. The explorer's selected range and the Sleep/HRV highlight windows are unchanged. No ingestion, Firestore schema, Rules, or Functions changes are involved.

**HRV stability** summarizes variation in one comparable nightly series using the population standard deviation divided
by the mean. The displayed percentage uses one median reading per date. Today uses its existing current HRV source and
seven calendar dates ending today. Health history and dashboard HRV charts use seven dates in a 14-day view or 30 dates
in longer views, ending on the last date shown. The minimum coverage is three or ten nights respectively. The calculation
uses the original projected nightly summaries before chart downsampling and works while the personal range is still building.
This display-only value adds zero reads and lives outside the scoring and persistence models and the MCP contract.

### Shared dashboard reads

`HealthMetricQueryService` wraps the existing bounded Health, Sleep and workout-evidence readers. Identical owner/metric/window/sample-mode requests share one promise. A priority queue permits at most three active requests; selected previews take precedence over waiting thumbnails and suggestions. Successful reads remain cached for 60 seconds, with at most 12 completed entries. Rejections are evicted. Closing the last interested preview cancels queued work; active reads finish without updating destroyed subscribers. Account changes clear caches and reject old-generation responses.

One-shot Sleep range requests use a single server query for native sessions before decoding and enrichment. Taking the first live-listener emission can otherwise cache only the locally available nights as a complete longer range. The query retains the same date bounds and overnight buffer, with no additional fetch or polling; concurrent requests and completed results still use the shared cache. Server failures reject instead of turning incomplete cached sessions into a successful range. Live Sleep subscribers keep their existing cache-first listeners.

That server-read mode also covers optional HRV pages and heart-rate source/sample pages, so a one-shot Sleep result waits for enrichment rather than unsubscribing on an empty cached emission. HRV requests share by read mode as well as owner and dates; a cache-first live subscription cannot satisfy a server-confirmed request. Health chart scalar and sample pagination likewise requires server results instead of accepting the SDK's offline cache fallback as complete. Existing page sizes, range limits, safety budgets, native-Sleep fallback on optional enrichment errors, and the 60-second shared chart cache remain unchanged. Live dashboard HRV, Sleep, activity, route and derived-metric subscriptions continue receiving later updates.

One-shot overnight-HR enrichment runs at most four daily queries concurrently. It waits for all required days before projecting the result, and an error stops the remaining queued queries while preserving native Sleep readings. This bounds request bursts without changing the queried dates or adding reads. Live ranges of more than four daily windows use the same bounded
server-read path and refresh on committed Garmin Health sync-state changes, coalescing changes during an active batch.
The four-range limit applies across all active finite overnight-HR reads. Identical owner, window, freshness mode and
Garmin sync-state requests share an in-flight range until both its source and sample pages settle, including on failure.
Replacing a Sleep snapshot or closing a dashboard cancels waiting reads with no remaining subscriber. Started server
reads retain their slots until settlement. Concurrent subscribers to an identical query set also share the latest active
batch result. Small live ranges retain direct sample updates. Current Readiness requests select the eligible current source and its preceding 14-night same-source baseline;
Health overview requests only the latest night per source. Historical chart/detail ranges retain full-window enrichment
when opened. Dashboard Today and the Health overview can display native keyed Sleep summaries during enrichment;
Readiness waits for the remaining evidence before presenting its score. A current COROS night needs no historical Garmin
sample reads for Readiness.

`DashboardHealthService` composes those results without writing Health data or triggering metric rebuilds. Visible thumbnails load lazily; only five suggestion candidates are considered when the Health browser opens, and pinning a single metric skips catalog evidence. HRV loads the same separate 60-day pre-window summary context as the explorer. Sleep references use the existing permitted metric mapping. Health and workout failures are retained independently so surviving readings remain renderable. Explicit limits, stale source revisions, sample-only long ranges and empty periods have separate explanations; examples never qualify a suggestion. The Health add/edit browser uses `dashboard-health-preview.helper.ts` for deterministic canonical examples, projected through the same Health renderer and user-unit conversion as real data. Example source keys, availability and notes never enter settings or discovery; saved tiles do not enable this fallback. The preview flag is local to library renderers.

The Health hub uses this reader for its selected metric, pre-window HRV context, selected Sleep window and workout evidence. Sleep requests depend on the time window rather than unrelated metric selections. Successful manual mutations and observed provider-sync advances invalidate the shared owner cache. Dashboard subscriptions refresh atomically, retaining their last chart until the new result arrives. If a source refresh fails, the adapter retains that source’s last successful result for the same metric/window, labels it as previous readings, and offers Retry. A successful empty response clears the old readings. The Health hub clears dashboard drafts and pending pin actions when the signed-in owner changes; scrolling and focus do not invalidate the cache or clear Timeline notes.

`dashboard-health-context.helper.ts` reuses `buildHealthMetricWorkspaceView`, `buildHealthChartModels`, canonical Sports Lib formatting and the existing HRV personal-range helpers. Workout profile Weight remains explanatory fallback context, never a plotted weigh-in. Workout VO2 max, manual readings and provider readings keep separate identities. Standalone HRV can render without a personal range; only supported nightly series receive that overlay. No backend endpoint, integration, calculation or public data scope is added.

The shared Health projection appends samples to locally owned series arrays rather than copying the growing array
for every reading. It formats only the bounded observation-table page after sorting; all samples and the total
row count are preserved. Dashboard source and unit changes reuse the current bounded evidence without restarting
its subscription. Range changes and explicit invalidation retain the existing refresh and error semantics.

Dashboard source eligibility is derived from drawable points within the selected time bounds, not merely the existence of source records. Invalid numeric values and empty categorical values do not qualify; finite zero readings do. Sleep source choices use the existing renderer's real-point validation. Initial selection, source options, thumbnails and discovery share this filtered context. A saved unavailable identity is retained without being offered as a new source choice. Completed browser contexts also feed matching thumbnails directly; this adds no reads and does not replace the shared invalidation subscriptions.

QS-calculated Garmin sleep-window average/lowest HR uses the same account-matched stored Daily samples and coverage policy as Readiness. Read-time annotations select `qs_` semantic variants, `quantified_self_derived` origin and `quantified_self_calculated` recording method, keeping them separate from provider Sleep aggregates. Labels say **Calculated by QS** and identify the 15-second representative samples; native fields win. No new Health records or manual-edit authority are created. See [Readiness today](training-workspace.md#readiness-today) for bounds and compatibility.

Sleep duration, Sleep score, average/minimum sleep heart rate, recorded resting heart rate, maximum sleep blood oxygen, and average sleep respiration also project directly from already-loaded normalized Sleep sessions in both Health and Dashboard. A separate Health reference is not required, so Suunto and Garmin sessions qualify alongside COROS references when those fields are actually recorded. Minimum heart rate is never substituted for resting heart rate; maximum oxygen is never presented as an average. Typed references win for their exact session/field and retain their existing semantics without duplicate points; missing-reference nights reuse a known matching account identity. Providers/accounts and nap/main-sleep readings remain separate, and missing or invalid values never become zero. The Health picker retains observed summary metric availability for the signed-in owner across empty windows, clearing it on account change. This is a read-time frontend projection with no new requests, ingestion, storage or MCP scope changes; HRV projection and personal-range calculations are unchanged.

The Health explorer includes those Sleep readings in provider availability. Its loading/empty state waits for all relevant sources, while a surviving Health, Sleep or workout series remains visible when another source is pending or fails, with a partial-source notice. Sleep-only summaries do not suppress the shorter-range notice for all-day sample sources without supported daily summaries. The shared `healthMetricUsesSleep` predicate follows the existing Sleep-reference metric mapping for both the dashboard reader and Health loading state.

The shared Sleep reader attaches the Health writer's existing owner/provider/account hash locally (once per account per shared read). This keeps summary source keys stable across windows with or without typed references. Main-sleep summaries sort before naps for initial selection; an explicit saved nap selection is preserved. It adds no network reads and does not mutate normalized sessions. If Web Crypto is unavailable, the shared workspace projection can reuse an unambiguous typed-reference account for all HRV and summary fields, including unreferenced nights from that exact identified provider account. Conflicting references withhold the alias. An unidentified session can reuse only its own document's reference, never another session's account based on matching dates or values.

The Health explorer and both dashboard adapters use the same loaded typed-reference evidence for their visible and baseline account mapping. A reference in either window can identify sibling nights in the other window; conflicting references across windows still withhold the alias. Identity evidence does not add readings to either projection. Typed HRV, heart-rate and other Sleep-summary references suppress direct Sleep fallbacks only when the reference timestamp is drawable in that projection's time window. A reference outside the chart can identify the account without hiding its visible Sleep reading. These frontend corrections preserve existing queries, storage, Training calculations and MCP/Assistant contracts.

The overview HRV status calculation retains the full source history and includes displayed fallback timestamps that the unbounded projection suppressed. This keeps the plotted reading, point color and tooltip classification aligned without dropping or replacing existing baseline observations. Matching still uses the complete series identity, so accounts and distinct HRV statistics remain separate.

`withHealthSleepAccountKeys` is shared by `AppSleepService.watchForDashboard`, `HealthMetricQueryService`, and `DashboardHrvService`, so the live Health highlights and HRV tile use the same account identity as the explorer. It reuses an already attached read-time key and retains native Sleep evidence if hashing fails. The Health projection suppresses an enriched overnight Sleep HRV copy only when its originating Health observation is loaded with the same account, provider date, value, semantic provenance, and overlapping sleep interval. Chart consumers also pass their visible time bounds: an originating summary outside that window cannot suppress a drawable Sleep fallback. Independently recorded Sleep HRV and copies whose source observation is unavailable or has changed remain visible as separate semantic evidence. The HRV tile gives each semantic series its own stable chart key so different readings from one account remain selectable; saved Highlight preferences and thumbnail ordering continue to match the account key. This frontend-only correction adds no queries, persisted fields, ingestion or Training calculation changes, or MCP/Assistant contract changes; the shared nightly enrichment and public safe projections remain unchanged.

The separate MCP HRV personal-range projection also uses the exact Health writer identity to assign one response-local account ordinal to identified Health and Sleep from the same owner/provider/account. Their source and semantic series remain separate even when values and statistics match. Unidentified Sleep does not match an identified account, including a provider account literally named `default`. This implementation correction preserves tool names, scopes, schemas, field masks, read/output bounds and Sports Lib formatting; no plugin rebuild, registered-client rescan, new grant, storage migration or Training change is required. See [Shared HRV personal range](mcp-server.md#shared-hrv-personal-range).

### Metric display and unit-preference boundary

Every canonical Health or Sleep value shown to a user—including cards, rows, chart labels, tooltips, legends,
accessibility text, and exports—must originate from the matching Sports Lib data class. Presentation uses both
`getDisplayValue()` and `getDisplayUnit()` from the same selected Sports Lib instance; it must not reuse storage or
catalog units, manually round a canonical value, or hard-code unit text. When a metric has a user-selectable unit,
the app applies the signed-in user's `settings.unitSettings` through `shared/unit-aware-display.ts` and Sports Lib's
`DynamicDataLoader` before deriving either display field. The Health/Sleep mapping in
`shared/sports-lib-health-data.ts` is the only bridge from a canonical Health metric ID to its Sports Lib data class.

Explicitly native-only or non-comparable provider readings are outside that conversion boundary. They retain a clear
provider-native label and are never represented as canonical values or as values converted to the user's preferred
units.

Weight and VO2 max remain discoverable in the Health catalog for workout evidence: either may exist only in imported workouts rather than `healthSourceRecords`. This existing workout exception is independent of manual entry; the other catalog metrics remain history-filtered. Selecting either metric starts the direct Health-record load and the bounded workout-evidence callable together for the same remembered window. Request generations discard both stale results after metric, range, or older/newer navigation. A failed workout query does not hide successfully loaded provider Health measurements; the workspace identifies that partial source explicitly. Workout coverage is shown as not applicable rather than implying daily measurement completeness, raw creator fields are not presented as device attribution, and the latest workout observation still supplies last-observed context.

Manual Weight, VO2 max, body fat, blood pressure, muscle mass, body water, bone mass, and blood oxygen use the existing Health schema rather than another store. A compact Material **Add measurement** action is always available in the Health header, independent of the explorer selection or data availability. Its picker lists every supported entry type and preselects the viewed metric when applicable. On save, the workspace clears local source filters, opens the saved metric, and moves the current range to the observation date when necessary; the remembered range is unchanged. Manual observations retain the same canonical metric IDs as provider measurements and remain source-separated.

The save and delete callables derive the owner from Authentication, require App Check, validate strict request shapes and Sports Lib values, reject future or pre-2000 timestamps, and recheck the account-deletion guard inside the write transaction. Creates use a client UUID only as an idempotency key; persisted source/account keys are opaque hashes. Updates and deletes require the exact current source-record revision, so a stale tab cannot overwrite or remove a newer edit. Manual records are canonical point measurements with provider `QuantifiedSelf`, origin `recorded`, recording method `manual`, aggregation `measurement`, the user's observed timestamp and timezone offset, and no sample chunks.

Blood pressure is one atomic source record containing `blood_pressure_systolic` and `blood_pressure_diastolic`, plus optional `pulse_rate` measured at the same time. The callable uses systolic as the entry discriminator (`metricId` and `canonicalValue`), requires `diastolicValue`, and optionally accepts `pulseValue`; those paired fields are rejected for other entry types. Editing from any of the three observations first reads the complete owner-scoped record from the server under the displayed revision, since a range projection contains only the selected metric. Adding/removing pulse updates both the stored metrics and their index membership. Delete confirmation explicitly covers the entire pair and optional pulse.

Body fat, muscle mass, body water, bone mass, and blood oxygen are independent manual point measurements. They use `DataBodyFat`, `DataMuscleMass`, `DataBodyWater`, `DataBoneMass`, and `DataBloodOxygenSaturation`, with the existing canonical IDs and units: masses in kilograms and body fat/water/SpO2 as percentages. Muscle mass is not a muscle percentage, and bone mass is not a bone-density score. Values must be finite and positive; percentages are capped at 100 and masses at the existing 1,000-kilogram input-integrity ceiling. Numeric bounds are not diagnostic reference ranges. These entries accept neither VO2 context/method nor blood-pressure paired fields. The same authenticated, revision-fenced save/edit/delete flow applies, and manual SpO2 does not create or modify a Sleep session. This extension adds no schema, index, Function endpoint, migration, Training calculation, or MCP surface; MCP body measurements remain Weight-only. Resting HR, standalone pulse, HRV and manual Sleep entry remain out of scope.

A provider or manual Health Weight is a true measurement. Workout Weight remains contextual fallback and is shown only when the active provider-filtered view contains no true Health Weight; it is never plotted or exposed as a weigh-in. Manual VO2 max remains separate from provider Health and workout series through provider/account, origin, recording method, and semantic variant. The user records a `general`, `running`, or `cycling` context plus `lab_test`, `field_test`, or `other_estimate` method. Only Running/Cycling lab or field observations become separately labelled Training references; general and other-estimate values remain Health-only. The nearest imported workout VO2 value within 14 days may be shown as a neutral comparison, never merged into or used to reinterpret the reference. Manual Sleep is not implemented; Sleep remains in `sleepSessions` and appears in Health only through typed references. No migration, backfill, or Firestore schema change is required. The Training manual-reference query requires the new `healthSourceRecords` composite on `source.sourceRecordType`, `metricIds`, and `calendarDate`; deploy it and wait for readiness before the Functions update.

Manual dialogs bind to the account present when they open and close on account changes or workspace teardown.
All numeric fields use the shared manual-entry ceilings and explicitly validate finite, strictly positive numbers,
including the optional pulse when present. Material hints/errors format the bounds through the canonical Sports Lib
display helpers. Inputs retain native number semantics and decimal keyboards but hide browser number steppers without
overriding Material internals. Blank required readings/date/time fields have inline errors; no new clinical reference
ranges are imposed, and the callable remains authoritative.
Save/delete callable payloads carry an `expectedUserID` assertion that must equal the authenticated UID; it never selects
an owner. This also rejects requests whose authentication changes during App Check or SDK waits/retries. Stale dialog
results, mutation completions, and retry actions cannot update the replacement account's UI.

Deleting a manual measurement atomically removes its leaf source record and writes `{ deleted: true }` at
`users/{uid}/manualHealthMeasurementDeletions/{opaqueSourceRecordId}`. This server-only terminal marker contains no
measurement value, observed timestamp, or raw mutation UUID. Creates check marker absence inside their write transaction,
so even a delayed or changed-content retry cannot resurrect a deleted measurement. Markers have no TTL because create
UUIDs have no retry expiry; they are removed by the existing recursive user-account cleanup. Health/Sleep schemas and
queries remain unchanged, and the real source-record deletion continues to invalidate the Training view.

While a manual mutation is pending, the workspace disables the add action and replaces its icon with a same-sized
Material spinner, with a live accessible status. Weight persistence stays canonical kilograms. The current Sports Lib weight preference selects kg or lb display;
inputs and edits convert through `DataWeight`, including matching displayed bounds. Distance/pace preferences never
reinterpret Weight. Manual muscle and bone mass retain their explicit kilogram units.

### MCP and Assistant manual entry management

Independent `measurements:write` now deliberately exposes management of the same eight manual UI types, not imports.
The dedicated MCP projection supplies exact observation instants/offsets, canonical values plus owner-unit Sports Lib
display, opaque owner/connection/grant-bound references and current revisions. Existing aggregate body-measurement
reads remain identity-free and separately consented. No migration or duplicate persistence model is introduced.
New newest-first manual queries require the `source.sourceRecordType` / `startTimeMs` / document-ID composite, with
the optional `metricIds` array filter variant in `firestore.indexes.json`.

MCP and app Apply reuse `saveManualHealthMeasurement` / `deleteManualHealthMeasurement` domain functions with an
optional transaction precondition that validates the connection or exact Assistant consent/proposal before any write,
including idempotent retries. Update accepts only identical immediate retry content at expected revision + 1; any later
edit still conflicts. Non-VO2 native metadata omits absent qualifiers rather than relying on Firestore's ignore-undefined
setting. Creates/deletes retain the existing terminal-marker and account-deletion behavior. New capabilities must
extend the deliberate MCP type/unit map, strict projection, canonical review and fixtures; shared stored fields are
never public by default. See [MCP](mcp-server.md#manual-health-measurement-management) and
[Assistant](assistant.md#manual-health-measurements) for permission and lifecycle details.

The source sheet presents the existing owner-scoped Health and Sleep sync-state reads without adding provider requests. It does not offer history-import actions; connection and import management remain in Connectivity under their existing access and cooldown rules. Failed or denied sync-state reads are shown explicitly rather than interpreted as an absent connection or import. Provider statuses, recency thresholds, and ingestion/backfill behavior are unchanged.

## Sleep compatibility boundary

`users/{uid}/sleepSessions` remains the canonical normalized Sleep model and current Sleep query path. Unified health source records must not copy a Sleep session, stage intervals, provider fields, or respiration/SpO₂/HRV sample arrays.

When a health source record needs a Sleep relationship, it stores a typed `sleep_reference` containing the existing Sleep document ID and one allowlisted aggregate field:

- duration or score;
- average, minimum, or resting heart rate;
- average or overnight HRV;
- maximum SpO₂;
- average respiration.

The validator also requires the health metric ID to match the referenced Sleep field. For example, `durationSeconds` maps to `sleep_duration`, while `vitals.averageHeartRateBpm` maps to `heart_rate`. The referenced value is resolved by the Sleep consumer; it is not copied into the health source record.

The Health workspace also has a read-time compatibility projection for normalized non-nap Sleep sessions that contain average or overnight HRV but have no equivalent typed Health reference. It displays each field as its own Sleep-session semantic series, keeps it separate from standalone Health HRV, and suppresses the projection when a matching typed reference for the same Sleep document and field is already loaded. The HRV highlight and its rolling 60-day personal ranges use only these Sleep-session variants plus provider nightly-average variants; activity-interval and Health Snapshot HRV remain source-separated explorer data and are not interpreted as nightly recovery. Within one provider account, a dedicated provider overnight average is preferred over a generic Sleep-session average. The 73-day highlight query loads summaries only, preserving the workspace rule that detailed sample chunks are limited to 1d, 14d, and 30d explorer windows. The projection does not write, migrate, or duplicate Sleep data.

Sleep duration, in-bed duration, stage-duration totals, score, aggregate sleep heart rate, aggregate/overnight HRV and
sample count, maximum SpO₂, and average respiration use the same Sports Lib 20.3 scalar boundary described above.
Exact stage intervals, sample arrays, provider fields, dates, and session identity remain ordinary normalized Sleep
fields. Dashboard, Health, Training, derived-metric, and MCP readers all dual-read the representation without changing
their existing public result shapes.

## Security and privacy

- Firestore Rules permit owners to get their own health documents and issue only explicitly bounded list queries.
- All browser writes are denied. Provider adapters use the Admin SDK writer.
- The callable requires Firebase Authentication and App Check and ignores any caller-supplied UID.
- Provider account IDs, provider source-record keys, and provider revision tokens are hashed before persistence. Credentials, raw payloads, raw values in logs, signed URLs, and free-form provider errors are prohibited.
- Large metric/sample arrays are excluded from automatic Firestore indexes.
- Health source records, sample chunks, and sync state live below `users/{uid}`, so the native `cleanupUserAccounts` function recursively removes them with the account.
- Background and transactional writes no-op when the user is missing or deletion is active.

## Retention and disconnect

Disconnect stops future provider access and changes safe sync state; it does not delete already imported health history. This matches the existing retained-import model and prevents a connection toggle from silently erasing historical analysis.

Account deletion writes the deletion tombstone before deleting the Firebase Auth user; if that marker cannot be stored, deletion fails closed and the account remains so recursive cleanup cannot begin without a writer-visible deletion signal. After Auth deletion, the configured extension removes all health source records, chunks, and sync state through recursive deletion of `users/{uid}`. There are no top-level unified-health collections that require a separate cleanup query.

Time-based health retention is intentionally uncapped for now. No `expireAt` field or TTL override exists for `healthSourceRecords` or `healthSampleChunks`. Storage remains bounded per document, replacement, and query. Revisit time-based retention only with an explicit product/privacy decision and measured storage data.

## Provider adapter checklist

Issues #611–#613 should implement each provider independently against this foundation:

1. Confirm the documented API family, delivery mode, history/range limits, sampling cadence, permission/scopes, and revision behavior.
2. Map only documented fields. Preserve the exact provider field/unit and semantic variant.
3. Supply a stable provider account ID, record type/key, ordered revision, and stable provider revision token. The shared writer derives account-scoped opaque persisted identities from the raw account ID and record key and hashes the revision token before storage. A revision token is an identifier such as an ETag or version marker, never an OAuth/access credential.
4. Normalize units only where conversion is defensible; otherwise use `native_only` or `not_comparable`.
5. Preserve recorded/provider-calculated/manual origin, device, quality, and partial coverage.
6. Send bounded aligned sample series to the shared writer; never hand-build chunk documents.
7. Update safe sync state with opaque error codes only.
8. Recheck connection, entitlement, permissions, and account deletion at ingress and again before persistence.
9. Test duplicates, stale/newer revisions, missing fields, partial days, timezone boundaries, unit conversion, sample bounds, and disconnect retention.
10. Update this document, the provider guide, provider Help/policy/integration pages where behavior becomes user-visible, and provider-specific operational documentation.

## Operational and release notes

The Health foundation receives production COROS, Suunto, and Garmin records, and `/health` now provides the source-separated product surface. COROS, Suunto, and Garmin backfills keep their existing provider history controls rather than adding a foundation-wide migration.

Operators can separately prepare a bounded existing-user catch-up using
[`backfill-existing-health`](health-backfill-operations.md). It queues Health-only work for
Garmin/Suunto and combined daily Health/Sleep work for COROS, with dry-run discovery, existing
plan/connection guards, opaque submission receipts, and conservative resume semantics. It does
not scan Health measurements to infer missing history, change provider mapping, or enable
automatic backfill on connection. The receipts remain under the user's existing sync-state
subtree and are removed by recursive account deletion. Production execution requires explicit approval.

A release that begins using these collections must apply compatible Firestore indexes and Rules before enabling provider writes or Health reads, then deploy the Health callables and application through the normal release workflow. The workout-evidence extension adds two read indexes and `queryActivityHealthRange`, but changes no Firestore schema, Rules, provider ingestion, or backfill behavior. Deploy the indexes before the callable and frontend.

The Sports Lib 20.3 transition uses a separate user-scoped admin migration; it does not refetch provider history,
change OAuth credentials, reconnect accounts, or alter webhooks. Deploy dual readers before new writers, then run
`migrate-health-sleep-sports-lib-data` in dry-run and bounded execution modes for `health` and `sleep` independently.
Every execution transaction re-reads the document and account-deletion guard, updates only `metrics` for Health or
`sportsLibData` for Sleep, and is idempotent. An opaque document ID returned as `nextStartAfter` resumes the next page.
After execution, repeat the dry run and require zero candidates and zero invalid documents before beginning the
observation window. The `sleepSessions.sportsLibData` map is excluded from automatic indexing; Health already disables
automatic indexing for the whole source-record document. Once that verification passes, the reviewed writer cleanup
stops persisting duplicate canonical scalars while retaining legacy readers. Removing those readers remains a separate
later change after the observation and rollback window.

After that window, the same bounded migration supports an explicit `--remove-legacy-scalars` cleanup mode. It first
strictly decodes and round-trips the stored Sports Lib envelope, then removes only duplicate Health canonical value/goal
maps and normalized Sleep aggregate paths. Cleanup is dry-run-first, deletion-guarded, idempotent, cohort-resumable, and
uses checkpoints that cannot be reused across additive migration, cleanup, dry-run, or execution modes. It preserves
provider-native Health values, Sleep/session structure, non-scalar score metadata, source fields, and legacy readers;
unexpected or conflicting data is left untouched and blocks cohort advancement.

Useful local verification:

```bash
npx vitest run src/app/shared/health.shared.spec.ts src/app/shared/sports-lib-health-data.shared.spec.ts src/app/services/app.health.service.spec.ts src/app/services/app.sleep.service.spec.ts src/app/helpers/health-workspace.helper.spec.ts src/app/helpers/health-metric-chart.helper.spec.ts src/app/components/health/health-workspace.component.spec.ts --reporter=verbose
npm --prefix functions test -- src/health/validation.spec.ts src/health/writer.spec.ts src/health/query.spec.ts src/health/callable.spec.ts src/health/activity-query.spec.ts src/health/activity-callable.spec.ts src/health/lifecycle.spec.ts src/health/sports-lib-data-migration.spec.ts src/sleep/writer.spec.ts src/firestore-indexes.spec.ts
npm run test:rules
npm --prefix functions run build
npm run build
```

The in-app Help, Suunto integration page, provider privacy copy, and shared Sleep/Health operations documentation describe production-wide Suunto availability and its independent rollback switch.
