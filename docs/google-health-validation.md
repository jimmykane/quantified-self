# Google Health workout validation

[QS #1158](https://github.com/jimmykane/quantified-self/issues/1158) tracks the import decision. This developer tool checks the read-only Google Health v4 contract and the existing QS TCX parser. It cannot connect a QS user, write an event, refresh credentials or register a webhook.

## Offline verification

Use Node 22. Install the existing lockfiles with `npm ci` and `npm --prefix functions ci`. Rebuild Functions after any client or parser changes. The CLI loads those compiled modules without starting Firebase.

```sh
npm --prefix functions test -- src/google-health/client.spec.ts src/shared/activity-file-parser.xml.spec.ts src/shared/parsing-options.spec.ts
npm --prefix functions run build
node --test --test-timeout=15000 tools/google-health/*.test.mjs
node tools/google-health/cli.mjs validate
```

The synthetic callback tests briefly need both loopback interfaces on port 8080. They use fake grants and never follow a redirect to Google. The fixture check reads five public blobs at [Sports Lib v23.13.0](https://github.com/sports-alliance/sports-lib/tree/v23.13.0/samples/tcx/google-health) from a local sports-lib checkout beside the main QS checkout. Set `QS_SPORTS_LIB_REPO` to an absolute path for another layout. The published package excludes the files. A trackless lap must retain its totals. Missing laps must fail with `EVENT_EMPTY_ERROR`, and mixed files in either order must fail with `PARSING_LIB_ERROR`.

## Live validation

Use only with explicit permission for the personal test account and a separate agreement on the sample limits. [Google has no separate data sandbox](https://developers.google.com/health/setup). Keep the development project in External Testing with billing disabled and only the authorized account listed. The CLI does not change those settings.

Use the web client in `qs-health-api-dev`, with exactly `http://localhost:8080/oauth2callback` registered. Store its JSON in `~/.config/quantified-self/qs-health-api-dev.oauth.json` outside all checkouts. Use a private directory (0700) and a regular owner-only file (0600). The common `QS_LOCAL_CONFIG_DIR` override is supported. Never set up the private file in CI, emulator profiles or a deployed runtime.

```sh
node tools/google-health/cli.mjs live
```

Open the loopback address printed by the command in the same machine's browser. The first grant requests activity and fitness read access. When there are exercises, the second requests activity and location read access for [TCX export](https://developers.google.com/health/reference/rest/v4/users.dataTypes.dataPoints/exportExerciseTcx). Use the same personal account for both. Each attempt expires after 15 minutes. A different [Health identity](https://developers.google.com/health/reference/rest/v4/users/getIdentity), missing permission or refusal blocks exports. No offline access is requested. Process exit releases the in-memory grant. Google's account permission can remain until revoked.

The sample includes today and the previous 29 local calendar days. [Exercise discovery](https://developers.google.com/health/reference/rest/v4/users.dataTypes.dataPoints/list) reads at most two pages of 25, keeps string IDs and selects up to six distinct records for varied sport and GPS coverage. Each gets the normal media request and one with `partialData=true`. No retries, backfill, additional telemetry endpoints or automatic date expansion. The maximum is 16 Health reads including two identity checks. HTTP budgets are 15 seconds and 2 MiB for JSON, 60 seconds and QS's 30 MiB activity limit for TCX. These are local safety limits. A rate limit or permission failure stops the run.

## Reading the result

If `identity` returns `account_not_linked` (HTTP 400), consent worked but the account has no active Google Health link. [Google’s troubleshooting guide](https://developers.google.com/health/troubleshooting) covers first-time mobile app setup and legacy Fitbit migration. Do not retry until linking is complete.

- `activityOnly` reports whether the first token actually excluded location. `truncated` indicates another page was available. `no_exercises` can mean a missing sync or an empty window. Check the linked Health profile before concluding that a sport is unsupported.
- `sourcePlatform` is a [known upload platform](https://developers.google.com/health/reference/rest/v4/users.dataTypes.dataPoints#DataSource.Platform) or `null` for missing, unspecified or unfamiliar values. It never affects selection. For example, `HEALTH_KIT` describes the Apple Health import path and cannot identify the recording device.
- `sampled` indicates the run completed. Check each export separately. `invalid_xml`, `unavailable`, `too_large`, parser failures and skipped cases cannot demonstrate fidelity. Inspect `downloadMs` and `bytes` for transfer cost. Per-request latency does not measure the delay between recording and export availability.
- `default` uses current QS defaults. `preserveSport` switches off only `tcx.inferIndoorWithoutPosition`. Compare each source lap and stream with the corresponding QS result. A missing position can also mean a redacted track. Sport groups are sampling labels, never a production mapping.
- Each normal or partial export has its own `coverage`. For `gps` and `heartRate`, compare `tcx.samples` with `trackpoints`. A GPS sample requires both coordinates on one point. `present`, `incomplete` and `missing` describe all, some or none of the points carrying the signal. A lone coordinate is incomplete. Sparse recording can be intentional. `not_expected` means the summary explicitly reports no GPS and the TCX has none. A trackless file reports `no_trackpoints`.
- Each channel reports QS `parsed` and `matched` counts separately for `default` and `preserveSport`. `retained` means every original sample matched, `incomplete` means some matched, and `missing` means QS had no readings despite source samples. `no_match` means QS had readings but none matched. `no_source`, `unavailable` and `inconclusive` cannot establish loss. These cover absent TCX samples, failed requests or parsing, and ambiguous timing or activity alignment.
- `raw` counts finite TCX observations, `parsed` counts finite QS values, and `matched` checks readings on the Sports Lib one-second grid. `gaps` counts intervals longer than one second, including legitimate sparse recording. `collisions` indicate multiple readings in one slot. `additional` counts populated slots without an original sample in that stream. These may contain calculated values. Unplaced readings cannot establish a match.
- Summary checks compare available Google values with the parsed single activity after unit conversion. Lap totals use the original TCX. Allow one second, metre, kcal, beat or cadence unit of rounding, and 0.01 m/s for average speed. `no_source` means the input lacked that measurement. Compare discrepancies before inferring data loss, especially around pauses and differences between active and elapsed time.
- Share only a reviewed, sanitized capability summary. Keep real reports, raw files, account data and credentials out of Git and issue attachments. The CLI writes no workout files. Use Ctrl-C to stop. If a browser grant expires, close its tab before starting a new authorized session.

## Integration boundary

The reusable client owns read-only requests, response validation and safe status codes. The local harness owns grants, sample selection and comparison. Production must use the [provider integration lifecycle](provider-integration-guide.md) for account ownership, durable OAuth, history, queues, canonical workout matching and removal. Current public event storage can expose originals. Resolve retention and sharing before writing Google exports. Help and monitoring remain unchanged because there is no user-facing connection, deployed endpoint, queue, scheduled job or persistence change.
