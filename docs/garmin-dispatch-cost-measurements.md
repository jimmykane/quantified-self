# Temporary Garmin dispatch cost measurements

Investigation: [#759](https://github.com/jimmykane/quantified-self/issues/759).
Removal: [#825](https://github.com/jimmykane/quantified-self/issues/825), a #759 subissue in cost epic #764.

These diagnostics explained the shared queue-write trigger's invocation volume while checking scheduled recovery.
They used existing snapshots, queue scans and dispatch results. The schema and queries below document the
October 2026 investigation. Built-in Monitoring and billing data remain the source for container starts,
startup latency, memory, errors, billable instance time and actual costs.

The instrumentation and its removal preserve queue admission, task identity, markers, deletion guards,
leases, acknowledgement and retry behavior. Summary logging is best effort.

## Deployment scope

The instrumentation was deployed with explicit approval on October 6, 2026 from reviewed source commit
`3edb6527e54adff44495dbbe42ecf30122727f11`, using a fixed clean snapshot. Both updates were active at rollout:

| Function | Generation | Update time (UTC) | Deployed version |
| --- | --- | --- | --- |
| `dispatchGarminPingBatchOnWrite` | Gen 2 | 2026-10-06 16:07:59 | `dispatchgarminpingbatchonwrite-00042-roc` |
| `dispatchSleepSyncQueue` | Gen 1 | 2026-10-06 16:08:31 | 119 |

The Garmin revision was ready and served 100% of traffic. Before/after checks preserved runtime, triggers, resources,
retry policy, secret bindings and the enabled 30-minute reconciliation schedule. Both uploaded source archives matched
the reviewed compiled owners and contained no forbidden local configuration files. Both measurement streams were confirmed.
The first post-update scheduled reconciliation was observed on October 6 at 16:30:09 UTC with both task classes scanned.

The first complete UTC collection day was October 7. The October 22–28 window yielded an estimated 193,093
invocations. About 97.5% were ignored and 74.9% were other-provider or other-type writes after applying the
5% sample weights. The latter category used 7,233 observations, with an approximate sampling-only 95%
count margin of ±3,249. All 336 scheduled summaries covered both task classes. Their counters reconciled,
with zero caught dispatch errors. Gross dispatcher cost was €0.5854 for October 21–27 Pacific billing dates.
The current dispatch design is retained for the cleanup. [#759 attribution and cost evidence](https://github.com/jimmykane/quantified-self/issues/759#issuecomment-6488741174)

## Historical schema for the Garmin Firestore dispatcher

Message: `[GarminPingBatchDispatcher] Invocation summary`, `telemetryVersion=1`, `dispatchSource=firestore`.
The service is `dispatchgarminpingbatchonwrite`. Each recorded invocation contains only allowlisted `provider` and
`queueType`, `writeKind`, `outcome`, `enqueueConfirmed`, `sampleRate`, `sampleWeight`, `durationMs` and `queueAgeMs`, plus the version/source.
Unrecognized provider/type values become `unknown`. No user/document/event IDs, revisions, callback URLs, payloads,
health values or error messages are included in these new summaries.

| Outcome | Meaning | Sample rate |
| --- | --- | --- |
| `deleted_write` | Before snapshot exists and after snapshot is absent | 5% |
| `missing_data` | Missing event or document data | 5% |
| `other_provider_or_type` | Write does not describe a Garmin Ping batch | 5% |
| `already_processed` | Batch is already processed | 5% |
| `already_dispatched` | Batch already has a dispatch marker | 5% |
| `same_revision` | Update did not introduce a new durable revision | 5% |
| `invalid_revision` | Update cannot establish a valid replacement identity | 5% |
| `dispatched` | Task existence confirmed and current batch marker committed | 100% |
| `stale` | Queue state/revision changed or marker no longer belongs to this delivery | 100% |
| `leased` | An active processing lease prevented dispatch | 100% |
| `deleted` | Revision-guarded account-deletion cleanup completed | 100% |
| `deferred` | Malformed batch left for scheduled reconciliation | 100% |
| `error` | Handler threw; original event retry behavior is retained | 100% |

Routine ignored calls are independently sampled. `sampleWeight=20` for 5% samples and `1` for full coverage.
`enqueueConfirmed` counts confirmed new or already-live tasks in this invocation, including a confirmation followed by
a stale or failed marker transition. It is not a unique newly created task count. Confirmed calls are logged in full.
An unsampled delete does not decode its before snapshot. Sampled deletes use before fields for workload attribution.
`queueAgeMs` is relative to `dateCreated`; invalid/future timestamps produce `null`. `durationMs` measures handler
wall time in fractional milliseconds. The clock stops before sampling, diagnostic snapshot decoding and log payload
construction, so sample-specific work is not extrapolated to unsampled calls. It excludes module import/framework
startup and is not billed CPU or billable instance time.

For each UTC day and outcome/workload, estimate invocations with `sum(sampleWeight)`. Estimate total handler duration
with `sum(sampleWeight * durationMs)` and the mean with that sum divided by `sum(sampleWeight)`. Ignored-call counts
and durations are estimates; report the observed sample count, rate and uncertainty. An empty sample does not prove
that a category never occurred. Do not infer a precise avoidable percentage from worker-to-dispatcher ratios.

## Historical schema for scheduled recovery

The existing `[SleepSyncDispatcher] Reconciliation completed` log keeps `inspected`, `dispatched` and `skippedRecent`.
One aggregate per successful reconciliation adds `telemetryVersion=1`, `dispatchSource=scheduled`, `durationMs` and
`workloads` and `scannedTaskClasses`. Each workload uses the same bounded provider/type categories; there are no
per-document diagnostic logs. `scannedTaskClasses.sleepSync` and `.garminHealthBackfill` indicate which classes the
existing scans examined. A false flag means that class was skipped because it had no available task slots; its empty
workload/counts are not evidence of an empty queue. A true flag still describes the existing bounded scan, not the
entire queue. Summaries are emitted only after all selected scans complete; scan failures retain the existing errors.

| Per-workload field | Meaning |
| --- | --- |
| `inspected` | Candidates produced by the existing scans, including those not reached when capacity ends |
| `considered` | Candidates reached by the existing dispatch loop |
| `enqueueConfirmed` | New or already-live task confirmed; does **not** count only newly created tasks |
| `markedDispatched` | Current queue revision's dispatch marker committed |
| `markedUndispatched` | Marked from a previously unmarked revision |
| `markedStaleRecovery` | Marked after the existing stale-dispatch threshold |
| `markedLeaseRecovery` | Marked after retained processing lease expired; takes precedence over other reasons |
| `skippedRecent` | Existing dispatch marker was too recent |
| `skippedCapacity` | This task class had no remaining slots |
| `skippedInvalidDate` | Existing cleanup path handled invalid creation time |
| `skippedGuard` | Identity/deletion-guard admission returned false, including its handled lookup failures |
| `unconfirmed` | Task enqueue returned false |
| `notMarked` | Task was confirmed but identity/marker guard prevented marking |
| `errors` | Dispatch loop caught an exception; whole-run failures still use existing error logs/Monitoring |
| `oldestQueueAgeMs` | Oldest valid age among this run's scanned candidates, not the entire queue |

For each workload, `markedUndispatched + markedStaleRecovery + markedLeaseRecovery = markedDispatched`.
Across workloads, marker counts match the existing `dispatched` total. A confirmation followed by an error need not
produce a marker. These are observations/attempts, not unique jobs; the same pending revision can appear in several runs.

## Historical collection and interpretation

Use Cloud Logging with explicit UTC start/end bounds and these filters:

```text
resource.type="cloud_run_revision"
resource.labels.service_name="dispatchgarminpingbatchonwrite"
jsonPayload.message="[GarminPingBatchDispatcher] Invocation summary"
jsonPayload.telemetryVersion=1
```

```text
resource.type="cloud_function"
resource.labels.function_name="dispatchSleepSyncQueue"
jsonPayload.message="[SleepSyncDispatcher] Reconciliation completed"
jsonPayload.telemetryVersion=1
```

Select only timestamp, revision labels and the documented summary fields. Check query limits/pagination and logging
latency; do not treat truncated or partially delivered results as a complete day. Keep query exports outside the
repository and record aggregate conclusions in #759. No additional logging/Monitoring resources are needed.

After 2–3 complete days, compare sampled ignored-write categories against admitted outcomes and existing worker and
webhook summaries. Review Garmin batch scheduled recovery, worker errors/retries/dead-letter outcomes and scanned
queue age before proposing changes. Waiting alone cannot recover the prior period's missing ignored-call classification.

For savings, use at least a week of comparable complete days, accounting for request volume, container starts and
billing-export availability. Extend the window when starts are sparse. Service billable time is not the sum of handler
durations, and worker executions are not unique dispatched revisions. Confirm data processing/recovery remains complete.
A create-only trigger would miss replacement revisions written onto existing documents.

## Cleanup rollout and verification

#825 removes the Garmin dispatcher's temporary invocation summary and the extra reconciliation fields.
The scheduled summary still logs `inspected`, `dispatched` and `skippedRecent`. Worker and webhook summaries,
the queue observation heartbeat and its alerts, and native Monitoring metrics continue to provide operational
coverage. See [Sleep sync operations](sleep-sync-operations.md#cloud-monitoring-830).

After explicit production approval, use the repository-pinned Firebase CLI from a verified clean commit and
deploy only these two Functions. Follow the [Firebase tooling guide](firebase-tooling.md).

```sh
npm run firebase -- deploy --project quantified-self-io \
  --only functions:dispatchGarminPingBatchOnWrite,functions:dispatchSleepSyncQueue
```

1. Record both update times, the verified source commit, the active Garmin revision and the scheduled Function version.
   Confirm the effective trigger, retry and scheduler configuration. Verify that the ready Garmin revision serves all
   traffic and has received requests during the check window.
2. Observe two natural 30-minute scheduler runs and a window with ordinary Garmin traffic. For each Function, query
   from its own UTC update cutoff using the resource and message selectors above. Omit the historical
   `telemetryVersion` predicate so the query can see the retained summary and detect a temporary summary even if its
   version field changes. Check the Garmin service across revisions for zero new invocation summaries. Match the two
   scheduler runs to `[SleepSyncDispatcher] Reconciliation completed` and confirm each summary contains exactly the
   three baseline totals. Extend the window if traffic is sparse or logs are still arriving.
3. Check all four Health & Sleep heartbeat series for fresh observations. Confirm each lane also emits a
   `queue_sample` with numerical `dueSample` and `ageLowerBoundMs` values during the window. An idle lane can
   report zero for both. The heartbeat counts `queue_sample_unavailable` too, so check `probe_failures` for
   unknown or unavailable observations and investigate a lane without a usable sample.
4. Check ordinary worker and committed outcomes, dispatch and processing failures, and new dead letters.
   Record the observed window and results in #759 and #825 before closing #825. #759 has separate acceptance criteria.
