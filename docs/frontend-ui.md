# Frontend UI Composition

## Shared styles

Use the [shared presentation recipes](design-system.md#shared-presentation-recipes) for recurring panels, chart headers, table controls, icon dimensions, public layouts and supporting text. Reuse shared Angular components when they already provide the same interaction and accessibility contract. Keep layout and responsive differences in each feature's component stylesheet and theme values in the shared styles.

## App header navigation

The app's location labels come from static `shellHeader` arrays on the activated routes. The last label is the current
page; preceding labels provide the parent context. Empty-path lazy children inherit the nearest configured location.
Settings can append an allowlisted `shellHeaderSections` label for its selected section. Route labels are independent
of SEO titles and never expose resource IDs, arbitrary query values or resolved user data. The shell updates this
context on successful navigation, including redirects and query-only changes.

Desktop shows the hamburger, Quantified Self brand, horizontal location and existing toolbar actions. At the shared
handset breakpoint, signed-in users see the compact brand mark beside the current location. When the available
width is especially narrow, the mark sits above the page title. Parent labels appear above the title when space permits.
Signed-out and auth-pending users retain the compact Home brand beside their location. The hamburger continues
to open the existing navigation drawer. If context is unavailable, the brand remains accessible at every width.
Existing action handlers retain ownership of navigation and haptic feedback.

## App header progress

Provider history uses a lazy authenticated icon action and the same live cards on the owner's Dashboard and in its
Material panel/bottom sheet. The status uses a compact 40 px action with a provider count badge when applicable and
a tooltip for the full status. Phone action gaps are tighter. The toolbar remains one row at 64 px, with additional top
safe-area space when the grace-period banner is absent. A narrow location uses a compact two-line title within that row
when concurrent import, processing and account actions reduce its available width. At the smallest location widths,
the full parent path is available in the accessible label and tooltip. The grace-period banner provides its
own measured height and top safe-area space above the toolbar. `AppShellHeaderComponent` reports its measured header
height so shell content, navigation offsets and scroll hiding remain aligned. No additional provider work starts
when the header, cards or details panel render. See [history progress](connection-history-import.md#shared-header-and-dashboard-progress).

## Homepage example loading

Home opts its shared public examples into `PublicFeaturePreviewComponent.prepareAhead`. After the view attaches,
the existing `chartViewportQueue` uses the shell's scroll root and 600px lookahead to release nearby examples one
per frame. Their Angular defer blocks can start before they enter the visible viewport; their original viewport
trigger remains available. Far-away examples stay deferred, and teardown cancels pending queue work and ignores
late readiness results. Other public pages keep the default viewport-only behavior. Server rendering preserves
placeholders without starting browser work. Already-started module downloads can finish after navigation.

Homepage placeholders retain their dimensions but have transparent fill/borders, avoiding a gray panel flashing
before the example. A slow download still needs time and can leave reserved space. Keep actual chart renderers,
themes, sample fixtures, canonical displays, reduced-motion behavior and interactions unchanged. This scheduling
does not introduce account-data reads. Review Help for changed user workflows; none are introduced here.

Verify normal scrolling and direct section links on phones and desktop, both themes, delayed chunks and navigation
away during preparation. Record whether the actual example is prepared below the visible viewport, as well as
whether a visible placeholder still paints a fill. Keep the production startup/combined-preview budgets and SSR
snippet exclusions intact; these visual checks do not establish field INP, Search Console recovery or growth lift.

## Deferred content recovery

Every `@defer` in the app's external templates has an eager `@error` block containing
`DeferredLoadErrorComponent`. This includes navigation, the three deferred Settings sections, dashboard maps and
every public feature preview. Keep the original defer triggers, lazy dependencies, SSR placeholders and public
`data-nosnippet` wrappers. The fallback itself must be available before the failed deferred dependency loads.
See [Angular's deferred-view error states](https://angular.dev/guide/templates/defer#handling-deferred-loading-errors-with-error).

The fallback uses a fixed area label, a polite status message and an explicit **Reload page** Material button.
It warns that unsaved changes may be lost; rendering never reloads, clears storage, signs out or performs a write.
The clicked button owns one selection haptic and prevents double dispatch. A five-second UI reset permits another
explicit attempt if the browser cancels navigation; it never initiates a reload itself. Teardown cancels that timer.
If navigation throws, the fallback stays usable and points to the browser's reload control.

Uncaught route/module import failures retain the global handler's one automatic reload per tab session, including
Chrome's failed dynamic import, Safari's `Importing a module script failed` and Firefox's import-loading wording.
The handler writes its shared session guard before reloading. Missing or blocked session storage skips automatic
navigation, and storage/navigation exceptions cannot replace the original error report. Deferred-view errors and
account-settings import failures retain their explicit recovery actions; nested causes do not trigger this reload.
The `account/settings-load-failed` classification takes precedence even when the error's own message matches a
browser import failure; these errors do not consume the automatic route-reload guard.

`DeferredLoadDiagnosticsService` reports one fixed-label warning per allowlisted area per app instance, including
the specific public preview key. It adds no exception text, URL, account content or persisted tracking state.
Reused error views report changes to their area input, while the shared service still deduplicates each area.
Optional haptic failures cannot prevent reload or break the blocked-navigation fallback.
Invalid area values are neither displayed nor sent. Server rendering does not report browser failures.
This is shared rendering/recovery only: Training records, MCP tools/projections/approval, consent and provider
actions are unchanged. Settings drafts remain in memory until the user explicitly reloads.

`npm run test:workflows` includes a compiler-AST guard for external HTML templates, including hidden/nested files
and nested defer blocks. It also rejects inline deferred template literals in runtime TypeScript, so those views
cannot bypass the external-template guard; `.spec.ts` fixtures remain exempt. New deferred views need the same eager
fallback and a rendered error-state test.
Focused tests exercise the actual parent error blocks, cancellation, telemetry failure, SSR and haptic ownership.
Browser verification must cover phone/desktop widths, both themes and a short map container with scrolling.
The optimized production build with recovery/build tags exceeded the preceding total-script cap by 3.33 kB.
Matching beta/production `allScript` error caps move from 14.20 to 14.21 MB for this addition; the 1474 kB initial cap
and warning budgets remain unchanged. This is bundle accounting, not a runtime speed measurement.

## Goal-based account setup

Onboarding offers **Analyze my training**, **Sync between services**, and **Compare device recordings**,
with **Let me look around** as a secondary action. All paths retain the required account policies and
unchecked optional consent. Saving valid preferences writes legal consent first, then includes
`onboardingCompleted` in the main profile upsert (including when Sports Lib serialization omits that field).
It does not repeat the completion write through `setFreeTier`. Onboarding reads access from the already
loaded, claim-merged user through `AppUserAccess`; Basic access alone is not Pro access. Before navigation,
it waits at most ten seconds for that same authoritative user stream to publish completed setup and required
consent, preventing the route guard from redirecting against an older snapshot. This wait is cancelled when
the view is destroyed; account changes prevent navigation. Failures retain consent and allow retry.

After terms, Analyze opens `/subscriptions?setup=analyze` for new and Starter accounts. The picker offers
free Starter and the current Pro billing options. **Continue with Starter** opens Dashboard directly.
Returning from an unfinished Pro checkout opens the picker again. Accounts with existing paid access
go straight to Dashboard. Exploration opens Dashboard and Compare opens its workspace directly.
Sync opens `/subscriptions?setup=sync`. Starter members select **Choose a Pro plan** at the end of setup
and can review Pro billing options or use **Use QS without sync** to open Dashboard. Existing Basic
members see their current membership and use **Upgrade to Pro** to change it in the Stripe billing
portal. Existing Pro access (including existing admin, legacy and grace-period rules) goes straight to
`/services?setup=sync` with **Continue to Connections**. Checkout and the Basic portal upgrade preserve
the sync hint. Confirmed Pro checkout offers Connections. A previously completed Basic checkout
still offers Dashboard. The hint only expands the existing
data-flow panel. Provider tabs retain this hint, while MCP and OAuth callback,
connect or reconnect navigation take precedence. It never connects providers, enables a sync path or starts
checkout. After source and destination connections are established, the existing matrix and sync controls
own path selection and explicit opt-in. Connection offers and provider entitlement checks remain in Connections.

The compact Compare path, explicit service/price/MCP return destinations and legacy `start=connect` /
`start=upload` URLs still work. Return URLs allow only curated destinations and the exact sync display hint;
they never accept provider actions or external redirects. Reloading saved consent with a remembered goal
resumes the consent screen for explicit continuation. A deliberate tour or step change wins over late account
checks. Training calculations, planning behavior and MCP permissions/contracts are unchanged.

Initial goal-based setup verification exceeded the preceding 14.82 MB total-script cap by 3.96 kB.
The final production build passes matching beta/production `allScript` error caps of 14.83 MB; initial
and warning budgets are unchanged. This accounts for compiled output, not a runtime performance claim.

The conditional Sync plan handoff and saved-profile navigation fix measured 8.96 kB above the subsequent
14.84 MB total-script cap, raising beta and production to 14.85 MB. The measured initial
bundle remains 1.41 MB (335.36 kB estimated transfer), below its unchanged 1474 kB cap. Warning budgets are unchanged.

Consent-gated onboarding goal events and bounded App Check recovery exceeded that total-script cap by
1.11 kB. Beta and production now share a 14.86 MB `allScript` error cap; initial-load and warning caps stay unchanged.

## Dated Training calibration bundle allowance

The Running pace and manual HR controls, published Sports Lib 23.12.0 and public-guide integration measured
14.87 MB of total scripts, 11.11 kB above the previous 14.86 MB cap. This raised matching beta/production `allScript`
error caps to 14.88 MB before the Firebase/Angular patch upgrade documented below. At that stage the initial bundle
measured 1.41 MB (335.55 kB estimated transfer), below the unchanged 1474 kB cap. Warning budgets stay unchanged.
This is compiled-output accounting, not a runtime performance claim.

## Shared homepage and onboarding terrain

The homepage hero, optional Field guide and general account setup use `TerrainComponent` in
`src/app/components/shared/terrain/`. Geometry, light/dark illustration palettes, camera movement, lazy loading,
fallbacks and lifecycle management have one implementation. Both consumers import this standalone component;
changes to the renderer apply everywhere. Only composition, opacity and CSS fade variables belong to each page.
The static fallback assets live in `src/assets/terrain/`. Its native 3D mountain
illustration uses fictional sample loads reshaped into scenery; it does not visualize an account or expose
readable Training metrics. The compact Compare account step never mounts this component. The geometry helper
is pure TypeScript; the renderer is imported after browser rendering and pins Three.js to 0.180.0.
ECharts remains the product-chart renderer. This decorative WebGL exception needs lit 3D relief and contour
occlusion, with no quantitative axes, tooltips or input data contract.

Light and dark scenes follow `AppThemeService`. Material tokens control text and the blend into the card;
the terrain itself uses slate/silver illustration palettes, cool ridge lighting and a small mipmapped
procedural bump texture. Faint contours and a short feathered highlight retain the data-terrain detail.
A 4.5-second camera glide introduces depth on first display and when entering the optional intro, blending
into a gentle continuous camera orbit with a `24000 / 1.1` millisecond cycle. Entering the intro replays the glide on the
existing renderer so time spent on the starting-point screen cannot consume the intro's movement.
Passive animation paints at up to 30 fps; pointer panning, theme and size changes can repaint immediately.
Resize notifications coalesce into the next animation frame. The renderer updates the canvas backing size and
paints in that frame to prevent an empty canvas from flashing during layout changes. The backing buffer is
resized only when its pixel dimensions change, and the camera field of view transitions smoothly between
38° and 42° as the aspect ratio passes through 0.7 to 0.9.
The homepage binds its existing hero animation control to the shared `motionPaused` input, pausing both the
provider connection effects and the terrain. Pausing freezes the current camera and resuming does not advance
paused time or override reduced motion. Onboarding does not add a playback control. Touch input disables pointer panning; reduced-motion preferences disable
all camera motion. Enabling reduced motion centers the camera and ends the entry glide without replaying
it; disabling it resumes only the slow drift. Rendering suspends offscreen and in hidden tabs without
advancing either animation while hidden. Destroying the view releases frames, GPU
resources, listeners and observers, and a late module response cannot initialize a destroyed view.
Static light/dark PNG renders of the approved native terrain cover WebGL/module failure and context
loss. During loading, both the poster and canvas stay hidden: the still image has different lighting and an
aspect-ratio-dependent crop, so showing it before WebGL produces a visible jump on landing. The first successful
frame reveals the live canvas with a 600ms opacity transition; reduced-motion users get no reveal animation.
Failures show the themed still image immediately, without delaying page content or attempting a reload.
Both pages stay usable in all cases. The homepage keeps the terrain within the copy column, fades it behind
the headline and access note with theme tokens, and gives the secondary action an opaque surface. Its copy and
navigation are independent of WebGL readiness, and the artwork is hidden from assistive technology.
The renderer remains a dynamic import after browser rendering; importing the shared component does not eagerly
load Three.js. This is decorative presentation, so existing app help, Training behavior and MCP contracts need no change.

At integration, production scripts totaled 15.204 MB, up 1.84 kB from the same build on
`develop`. Production and beta share a 15.21 MB total-script error cap. The initial bundle measured
1.43 MB (340.75 kB estimated transfer). The terrain renderer loads separately from homepage startup.

## Frontend build identification

`npm run build`, `build-beta` and `build-production` use `tools/angular-build.mjs` after the existing public-snapshot
generation. The wrapper passes Angular/esbuild compile-time constants without generating or rewriting source files.
Sentry keeps `release: environment.appVersion` and the current version-based sourcemap upload. Separate initial-scope
tags identify `build_commit`, `build_run` (`GITHUB_RUN_ID.GITHUB_RUN_ATTEMPT`, or `local`) and `build_dirty`.
Both error and transaction events inherit these tags; signing out changes user identity independently.
The strict App Check diagnostic scrubber retains only these validated build fields alongside its existing allowlist;
it continues dropping arbitrary tags and private payloads. In-memory SDK transport tests cover the outgoing envelope.
Search by version plus commit/run when multiple deployments reuse a package version. Tags do not replace sourcemaps
or identify a failing request's cause.

GitHub builds verify that the actual checkout matches `GITHUB_SHA`; missing/mismatched metadata fails the build
instead of attributing it to another commit. Local builds mark tracked or untracked changes as dirty; archives without
Git use an unknown commit. Beta's intentional manifest edit can also set the dirty tag. Only validated public SHA/run
identifiers and a boolean enter tags; branch names, repository paths, secrets and arbitrary environment values do not.
Direct `ng build`/`ng serve` without these constants report unknown metadata rather than reusing stale generated data.
Use the npm build entry points for deployable artifacts. Build/tool regression tests run in the existing workflow guard.

## JavaScript caching in release builds

Production and beta use the Angular build metadata in `dist/stats.json` to partition the hashed JavaScript in
`dist/browser/ngsw.json`. The `app` group prefetches the CSR HTML entry scripts (including the first-paint theme script),
module preloads, the Angular bootstrap module, the home, sign-in and account-settings entries, supported locales and their static
imports. The `feature-js` group
fetches feature modules and workers on demand. Both groups use Angular's release-specific content hashes.
The release commands run `tools/prepare-service-worker-javascript.mjs` before verifying the manifest. The base
Angular config keeps the conservative prefetch policy when the release preparation step is bypassed.

An online visit can load a route before the first service worker takes control, including when another tab installs
the worker. The app passes previously loaded same-origin chunks to the worker so they are available offline. Within an installed version, a previously
unused feature needs one online load. If a release changes a feature's URL, that version also needs one online load
of the new code. An old tab requesting a removed feature can recover through the existing reload flow. Other tabs on
that release keep their current page and can accept the update prompt when ready. These rules cover
JavaScript availability. Route navigation and account data have their own offline behavior.

## Font and icon caching across releases

Bundled Fontsource fonts and the Material Symbols icon font are emitted under `/media/` with content-hashed
filenames. Include `/media/**` in the service worker's `assets` group with `installMode: lazy` and
`updateMode: prefetch`: only requested assets enter the cache, and unchanged hashes can be reused across releases.
Do not prefetch every language subset and font weight on installation.

Production and beta Hosting apply `Cache-Control: public, max-age=31536000, immutable` only to font/image files
under `/media/` whose filenames end with the build's eight-character content hash. A changed file gets a new URL.
Unhashed assets, HTML, `manifest.json`, `ngsw.json` and the worker script retain their existing cache behavior.
Keep release `outputHashing: all`; do not give the whole `/assets/` directory an immutable policy.

`src/firebase-hosting.config.spec.ts` verifies the Hosting URL boundary and uses Angular's manifest generator to
check lazy media coverage and stable font hashes when a release changes. After release builds, run
`npm run verify:service-worker-output` and check that emitted `/media/` fonts appear in `ngsw.json`'s `hashTable`.
Browser cache eviction, cleared site data and a first visit still require downloads; a network revalidation does
not necessarily transfer the font body. This changes no user controls or workflows and needs no app-help update.

## Public hero font loading

The homepage hero keeps Inter as its first-choice font. Its heading and paragraphs use the local
`QS Home Inter Fallback` face while the bundled web fonts load. Regular Arial and Arial Bold have separate
width and vertical metric adjustments; a browser without those local faces retains its normal sans-serif fallback.
The hero fallback adds no font download, script, preload or hidden text and does not change Material Symbols,
button or numeric font families. Once Inter loads, the final typography and layout are unchanged.

The homepage section shortcuts are a separate font-loading boundary. Their `QS Home Navigation` face reuses the
bundled Inter 500 asset with `font-display: optional`. If it arrives too late, those links retain the normal system
sans-serif for that navigation instead of swapping and potentially gaining a flex row. Cached or early Inter remains
eligible for the initial layout. This intentionally permits fallback typography on a slow visit; it does not constrain
row heights, clip links, preload another font or change Material typography elsewhere. See
[Google's font-loading guidance](https://web.dev/learn/performance/optimize-web-fonts#optional).

The adjustments in `home.component.scss` were measured against the bundled Fontsource Inter 400/800 faces:
2048 units per em, 1984 ascent, 494 descent and zero line gap. The width scales use representative homepage
paragraphs (106.99%) and its bold heading (104.28%); divide Inter's vertical ratios by each width scale for the
fallback ascent/descent overrides. Recheck these values after a font or substantial hero-copy change.

Verify with the production-prerendered homepage, a cold font cache and deliberately delayed Inter responses.
Record layout-shift entries and the hero/action positions before and after `document.fonts.ready`, at 320, 360,
390 and 414 px plus desktop. Also check normal fonts, light/dark themes and browsers without metric overrides.
Include 744, 757 and 768 px: the shortcut row can wrap near these tablet widths even when the hero remains stable.
Record the actual viewport width and shortcut/integrations positions, rather than relying on an emulation preset.
These controlled measurements isolate font swaps: they do not establish a new Search Console result or explain
every shift over a real visit. Keep Search Console's dated URL-group data, PageSpeed's URL/origin field data,
and initial-load lab data separate; see [Google's report guidance](https://support.google.com/webmasters/answer/9205520)
and [CLS diagnostics](https://web.dev/articles/optimize-cls).

## Homepage feature order

The hero keeps the original provider heading, logos and introduction together in a compact block. Training, Workouts,
Plans, Health, Assistant, Maps and Comparisons follow; detailed integration rows and their existing actions remain after
those product sections. Copy and shared previews stay unchanged. `#home-integrations` targets the moved detail section,
with a local visually hidden heading so jump-link focus and subsequent keyboard navigation remain in that section.

Home and Features link three published plans to named sections on `/features/training-plans`. The dedicated feature
page renders every catalog description, duration, enrollment link and applicable source credit in its initial HTML.
Its structured `ItemList` uses the same names, ordering and public fragment URLs. Keep this catalog outside the
deferred example’s snippet exclusion. The production output check verifies both discovery pages and the catalog.

The release build measured 15.27 MB of total scripts with the public catalog. Develop already exceeded its 15.26 MB
limit by 5.52 kB before this addition. Production and beta use a 15.28 MB total-script cap.

## Garmin and ChatGPT guide

The guide keeps its example narratives in the lazy article route. Ten static images illustrate the cycling
comparison, setup, ride, race, training block, swim chart and workout workflow. An accessible table shows
the Garmin-only comparison on phones. The article and Connections share the question catalog and copy control.
Connections shows three questions initially and reveals the remaining ten on request. The expanded guide
exceeded the 15.29 MB total-script cap by 11.49 kB in production. Both release configurations use a 15.31 MB
cap and retain the 1474 kB initial limit. A later `develop` beta build measured 4.29 kB over that cap.
Both release configurations now use a 15.32 MB total-script cap with the same initial limit.

## Navigation startup rendering

Keep the Material sidenav container mounted so the existing navigation service can open it. Its contents use
`@defer (on idle; when sidenav.opened)`: construction leaves the bootstrap task, the browser can prepare the closed
menu during idle time, and an early opening also triggers rendering. Once rendered, closing and reopening retain
the same view. Destruction cancels pending idle work. The menu continues to read the current account and theme;
sign-out must remove private navigation even when the view was prepared earlier. No account initialization, access
checks, required consent, provider subscriptions or recovery work moves behind this boundary.

### Navigation CPU verification (27 October 2026)

Source-mapped Chrome traces found approximately 101 ms of sidenav-template samples inside a 683 ms bootstrap task
under **6× CPU slowdown**. Equivalent optimized full-app builds used the existing `demo-stripe-billing` environment,
isolated synthetic services, no service worker, a visible 390×844 viewport, unthrottled loopback HTTP and
`Cache-Control: no-store`. Both builds included identical local-only observation scripts, excluded from the release.
The runtime baseline is `4417e3b94d8e03d9d79cf055b49f20e9a5e3eac4`; the subsequent base budget-only update does not
change these runtime assets. Profiler-start overhead is excluded from application tasks.

| Local measurement | Before | After |
| --- | ---: | ---: |
| Bootstrap task, separately profiled reload | 683 ms | 460 ms |
| Largest task before Home ready, three reloads: median (range) | 284 ms (261–738) | 234 ms (231–454) |
| Home ready, same three reloads: median (range) | 1,900 ms (1,568–2,758) | 1,845 ms (1,683–2,386) |
| First menu click Event Timing, three unthrottled loads: median (range) | 64 ms (56–88) | 56 ms (56–64) |

The repeated CPU recordings use three before loads followed by three after loads in one trace per build; warming,
order and shared-machine noise limit the comparison. The menu interactions alternate before/after builds and use
normal CPU speed, so they are separate from the throttled startup figures. An initial first-open-only experiment
added about 39 ms of click-handler work; idle preparation avoids that common-path tradeoff. An opening before idle
still has to construct the view, covered by a deterministic regression test rather than a field-latency claim.
This change splits startup work; it does not remove the menu's CPU cost or demonstrate improved field INP or a
resolved Search Console report. Home-ready timing ranges overlap substantially.

Retain real Material drawer tests for the early-opening path, idle preparation, view reuse, teardown and feedback.
Cover onboarding removing both pending and prepared menus, then re-registering a fresh drawer on completion.
The retained menu's identity, role badges and private actions must follow sign-in, account changes and sign-out.
Review user-facing Help when changing navigation; this scheduling-only change preserves its labels and actions.

## Sign-in route loading

Account access checks use `AppUserAccess`, which has only type imports and stays synchronous. `AppUserUtilities`
inherits that policy for existing private callers, while retaining the original settings defaults and migrations.
Public shell/guards must import the access helper rather than the settings class. Profile merging and claim merging
load the settings utilities through `loadUserSettingsUtilities` only when an authenticated profile needs normalization;
an anonymous visit does not execute that module. Release service workers pre-cache it and its static dependencies
with the app version because authenticated startup requires them; optional dynamic imports remain on demand.
This changes caching, not the initial JavaScript execution graph. Normalize before publishing a ready profile. Keep `switchMap` around
asynchronous snapshot merges, the account-identity check after server verification/normalization, existing generation
guards, complete-profile requirements and read deadlines. A failed download propagates into the existing blocked
profile recovery flow. A module import failure uses `account/settings-load-failed` and the existing explicit
page-reload action: browsers may retain a failed native import for the document lifetime, so a same-page profile retry
is insufficient. Keep the account blocked, preserve the signed-in session and use download-specific guidance.
Authentication, App Check, consent and entitlement rules keep their existing lifecycle. Event-detail chart selection stays synchronous in the chart helper, where its
canonical catalog is needed, rather than pulling that catalog into `AppUserService`.

The production output check rejects the settings class and chart catalog in homepage startup. An authenticated tool
such as Compare Files can still need those modules. Moving account initialization off startup also moves some shared
code into deferred chart previews: the preview-only raw static limit is 192 KiB, with a separate 3,050 KiB cap for
homepage startup plus that preview. The latter was about 3,042 KiB before this split. Report both loads and benchmark
first chart use as well as startup; do not satisfy a startup budget by silently moving an equivalent stall onto a click.
Use production source maps only for dependency attribution, not proof that every source listed in a map executes.

`LoginModule` imports its forms, loading/haptic primitives and required Material modules directly. Keep activity-data
services and broad `SharedModule`/`MaterialModule` dependencies out of this route: merely entering sign-in should not
construct the activity workspace. The production-output check follows the sign-in module's static dependency graph
and rejects those dependencies; the component regression uses a throwing activity-service provider to catch eager
injection. Keep rendered forms, account-linking, error/recovery dialogs and selected-plan navigation covered when
changing these imports.

Profile Get Started from the hydrated homepage using equivalent production-mode builds and isolated anonymous local
services. Separate click Event Timing from the asynchronous wait for sign-in to render, and report cold/warm conditions,
CPU throttling and source-map exclusions. A smaller lazy payload or a fast local click does not establish field INP;
Search Console and CrUX need their own post-release observations.

### Account utilities verification (27 October 2026)

Compared with base `59e2a73ba95f1fe46d1fb82f408e57a50e5b16d8`, the production build's raw static dependency graphs are:

| Graph | Before | After |
| --- | ---: | ---: |
| Home startup | 2,911.4 KiB / 95 assets | 2,674.3 KiB / 90 assets |
| Deferred signal preview, incremental | 130.7 KiB | 188.6 KiB |
| Home plus signal preview | 3,042.1 KiB | 2,862.9 KiB |
| All public startup graphs, union | 4,112.2 KiB | 4,113.2 KiB |

Code moved off anonymous startup; it was not removed from the entire app. The chart/catalog normalizer remains available
on account and feature paths. The preview budget change above exposes the 57.9 KiB incremental first-use tradeoff.

Local browser checks used equivalent optimized full-app builds with the existing `demo-stripe-billing` environment,
synthetic Auth/Firestore/Storage data, no service worker, a 390×844 visible viewport, Chrome's **6× CPU slowdown** and
unthrottled loopback HTTP with `Cache-Control: no-store`. Both builds had the same local-only observation script.
After warming both journeys, three runs per build per journey alternated before/after order. The observer records
DOM readiness followed by two animation frames; it does not establish network/CDN or field performance.

| Local timing | Before median (range) | After median (range) |
| --- | ---: | ---: |
| Home ready, six loads | 2,299 ms (2,176–2,350) | 2,239 ms (2,204–2,311) |
| Get Started click → sign-in ready, three runs | 526 ms (508–543) | 542 ms (502–546) |
| Signal placeholder enters viewport → preview ready, three runs | 570 ms (566–597) | 589 ms (561–623) |
| Long-task time before Home ready, six loads | 1,487 ms | 1,444 ms |

The reproducible result is an **8.1% smaller Home graph** and a **5.9% smaller Home-plus-preview graph**. The short local
run shows overlapping timing ranges and slightly slower sign-in/preview medians. It does not demonstrate an INP win or
resolve Search Console's field report. The largest startup task remains about 420 ms under this artificial slowdown.

Functional checks cover anonymous/sign-in startup, returning Basic/Pro and legacy settings, direct Dashboard/Training/
workout links, saved miles and dark theme, required consent, selected yearly Pro handoff, free completion, sign-out and
account changes. Delayed/failed normalization and timeouts retain the profile gate; obsolete async results cannot publish
access. A real local 503 reproduces browser import caching and the explicit reload recovery restores the same session.
An old open document with removed assets follows the existing bounded chunk-reload recovery, after which Get Started
works. These local checks do not exercise a real service-worker release, live App Check attestation, Stripe Checkout,
provider delivery or server-computed Training data. Those contracts were not changed.

## Route headers

Authenticated product routes use the shared `app-page-header` primitive from
`src/app/components/shared/page-header/`. It owns the common route-heading hierarchy, Material theme typography, and
responsive action placement. Import the standalone component directly from a standalone route, or use its export from
`SharedModule` in an NgModule-owned route.

Use the `route` variant for a primary workspace heading and the `compact` variant for embedded workspace context such
as Dashboard Today. Both variants use the same visible Material `headline-small` title role and a 40 px title row;
`headingLevel` controls document semantics rather than visual size. This keeps Dashboard Today, Calendar, Training,
Routes, and signed-in Compare files aligned without promoting an embedded section to an `h1`. The component
provides:

- `title`, `titleId`, and `headingLevel` for the page or section heading.
- `eyebrow` and `subtitle` for concise context and data currency.
- `status` for a consistent pending or warning title state.
- `leadingIcon` for a static, theme-colored Material icon in the shared 26 px leading slot.
- `pageHeaderLeading` for an existing icon action. Set `leadingAction` to preserve its Material touch target while
  keeping the title visually compact. Do not combine `leadingIcon` and `pageHeaderLeading` on the same header.
- `pageHeaderContext` for projected, domain-specific status content that replaces the eyebrow without adding a banner.
- `pageHeaderTitleActions` for a compact workspace-wide control that must stay beside the title at every breakpoint,
  such as Health Sources. Keep this slot small; normal route actions belong in `pageHeaderActions`.
- `pageHeaderActions` for existing Material controls. Route actions move to a dedicated full-width row below 800 px;
  compact headers retain their inline action layout.

The Dashboard, Calendar, Training, Routes, Send activities, signed-in Compare files, and Settings workspaces use this component. A
page should not add route-local heading font sizes, action-row breakpoints, or a second title treatment. Keep page CSS
limited to the surrounding layout and domain-specific action groups.

Guest and public marketing views may retain a distinct hero composition. Their heading styles must remain local to that
public surface and must not become a new authenticated workspace-header pattern.

Dashboard loading messages use a reserved single-line status/greeting row below the header. **Today**, its date,
and its calendar action remain mounted through preparation, refresh, failure, and completion. A small Material spinner
shows pending work; failures keep the accessible Retry action. The status row keeps its height when it clears, including
when Today or the owner greeting is hidden. Do not replace the page title with changing loading messages.

Today's summary also reserves space for the completed readiness/confidence/recovery content and the HRV personal-range
details before the initial reads settle. Its primary cells align content to the top, and the loading progress bar and
completed score share one slot. Load warnings replace the explanation in its existing slot, retaining an accessible
status rather than adding a row. Keep these minimum block sizes independent of loading, missing-data and recovery states;
removing a reservation when a read finishes reintroduces scroll jumps. Small phones reserve extra wrapped-text space,
and tablets place the four drivers below the primary summaries instead of squeezing them into narrow columns. These are
minimums, not clipped or fixed heights: enlarged text and longer messages may still expand. Check loading-to-complete
geometry around responsive breakpoints as well as ordinary desktop/phone screenshots when changing Today copy or layout.

Above 720 px, Today uses tighter cell padding and smaller minimum heights for the primary summaries, selected compact metrics,
and optional recovery band. Phone spacing and wrapped-text reservations stay unchanged. Desktop cells still grow
with their content; do not truncate recovery messages or HRV range details to meet the compact minimums.

Today configuration is stored in the versioned `dashboardSettings.today` field. The owner opens the same lazy Material
editor from **Dashboard options → Customize Today** or the global dashboard chart manager. The editor keeps a local
draft until Save, writes only that field through `DashboardConfigurationService`, and uses its conflict checks. Cancel
and dismissal do not persist. Training state and Readiness retain their larger top views; a single summary fills that
row. Compact metrics follow the saved order, with at most four columns on desktop and two on phones; the last row
expands to use the available width. The editor separates shown metrics from Add metrics. Reordering uses handles plus
accessible up/down buttons, announces the resulting position and keeps focus on the moved metric. Checkbox focus is
also retained when a metric moves between the shown and available lists. Recovery left and Today's suggestion remain optional full-width
context/footer blocks. **Today’s activities** is an independent opt-in under Additional information, disabled for both
new and legacy profiles. It renders recorded rows between metrics and the suggestion; Calendar keeps planning and
selected-day details. `CalendarActivityRowComponent` and `buildCalendarActivityRow` own the same sport icon, title,
tags, duration, navigation and optional compact impact presentation for Calendar and Today. Today does not fetch
additional Training impact snapshots for this list. The rows use two columns on desktop and one on phones, with
wrapping rather than clipping. Loading, empty, partial and failed reads stay distinct, with an explicit activity-only
Retry. Selected missing metrics keep an explicit empty/error/loading slot; disabled blocks leave none.
An empty Today explains that no items are selected, offers Customize Today and retains the existing title, date and
calendar action. Save is enabled only for a changed draft. Restore defaults explains the starter layout before
saving; errors remain visible outside the scrolling editor content and use actionable, nontechnical copy.

New profiles explicitly start with Training state, Readiness, Load and Sleep. Hydrating an existing profile without the field
preserves its legacy summaries and metrics, with Recovery off unless explicitly saved as enabled. Restore defaults and Reset to starter dashboard select these same
four items. Readiness still uses all its existing drivers when a driver cell is hidden. The greeting uses only displayed
assessments. No formulas, source observations, API/MCP contracts or stored derived snapshots change.

Today scopes its derived and Sleep subscriptions to enabled consumers, independently of visible charts' dependencies.
`DashboardTodayDataService` is scoped to the rendered card. All enabled activity totals and recorded rows share Calendar's bounded
summary listener for the current browser-local day, across all sports, using the same exclusions/TSS/ascent rules.
They do not follow event-table or chart filters. Weight uses a bounded newest-first query for actual Health point
measurements, without a chart-window cutoff or workout-profile fallback. Steps uses today's daily Health projection
from one source. Both follow the saved Health metric source pin, never sum providers, retain source/date context and
report incomplete reads. The shared Health query cache/queue, aborts and owner checks prevent duplicate or stale reads.
Steps displays the recorded calendar day independently of the daily interval's end timestamp or browser time zone;
its date still follows the account's regional formatting preference. Weight retains its actual measurement timestamp.
Opening the editor starts one read-only availability scope for all candidate metrics. Selected and available rows use
the dashboard manager's availability states, with text and icons for ready, checking, missing, updating, history and
failed reads. User-facing labels use concise, formal wording such as **Data available**, **Partial data available** and
**More HRV history required**. These checks reuse Today’s activity and Health readers, the same eligible Sleep evidence and four existing
load/recovery snapshots. They never ensure/rebuild snapshots or generate a suggestion. Selection and ordering do not
restart checks; closing the editor or changing accounts releases its listeners and aborts pending Health reads. A minute
clock updates expiry and the local activity day. Recorded zero is available evidence; the displayed zero for an empty
activity day is not. Missing data never disables a choice. Status text describes its checkbox and wraps below the
reorder controls at narrow widths. Missing snapshots say **Not calculated yet**, rather than implying an active update.
Availability follows the same ready Form-series/compact-snapshot precedence as Today, ignoring unused fallback errors.
Health checks use the current profile's source pins, units and ascent settings while the editor is open; same-owner
profile updates do not restart the Sleep or training snapshot readers. Dashboard charts and picker previews resolve snapshot kinds through
`dashboard-derived-dependencies.helper.ts`, including each composite KPI's complete input set. Hiding Today drivers
must not remove data needed by a chart. The legacy Sleep/HRV chart listeners run only when a matching chart is present.
The manager waits for its overlay to finish closing before opening Customize Today, restores focus after the editor
closes and publishes the normal configuration-change event after a save. This reconnects Today readers even when the
profile observer receives the same already-updated settings object. A failed editor load gives actionable feedback;
a subsequent explicit opening can retry. The launcher is fenced to the account and originating view: navigation during
loading cannot open a late dialog, and destroying the originating view closes an already-open editor. Unsubmitted drafts
remain unsaved; a save already in progress retains its existing account-safe completion checks.
The combined feature uses matching beta/production `allScript` caps of 14.80 MB: its measured total is 26.45 kB above
develop's 14.77 MB cap. The initial 1474 kB and warning budgets are unchanged. The editor stays lazy. This records
bundle accounting only, not a device runtime speed claim.

The native Sleep tile can render its recorded duration, score and date while the initial readiness evidence is loading.
It uses the same eligible completed-night selection and suppresses the readiness score until the full required read settles.
The current read limits Garmin sample enrichment to the current source and its comparison baseline, with finite batches and
active read sharing as described in [Health reads](unified-health-data.md). For an imported current-day COROS session with
missing timezone information, the viewer's timezone can resolve a consistent completed wall-clock night; ambiguous historical
or DST timestamps keep their original representation.

Today distinguishes calculation evidence from same-day presentation. Once both initial reads settle, it withholds the
Readiness score, confidence and signal indicators until the latest eligible completed main night ends on the current
browser-local date. It says **Awaiting today’s sleep**, retaining the independent TSS-only Training state, eligible
previous-night Sleep and Overnight HR values labelled **Last available** with their date, and the weekly HRV average
with its latest reading's date. A failed Sleep read says **Readiness unavailable** and clears that evidence. The existing
refresh timer also reevaluates at local midnight using calendar arithmetic, including DST, and remains owner/disposal
scoped. The score slot and minimum layout reservations remain mounted while awaiting sleep. This is a Dashboard Today
presentation change: the shared 48-hour formula, Training workspace, saved daily history, Calendar and MCP/Assistant
contracts, consent, queries and mutations are unchanged. No backend deployment or data migration is required.

## Workspace Shells

Signed-in navigation uses twelve direct links in flat, labelled sections: **Overview** (Dashboard, Calendar, Activities, Compare & benchmark, Send activities),
**Training & health** (Training, Plans, Health, Timeline notes, Assistant), and **Explore** (Routes, My Tracks).
Below these, **Help & support** opens the Help, Release Notes,
contact, bug-report, policies and GitHub actions. The installed version appears below those actions in the support menu.
The account menu lists Account & settings, Connectivity, Subscription, eligible Admin, Appearance and Sign out.
The bell beside Account & settings is a separate menu item named Notification settings. It opens
`/settings?section=notifications` and opens the Notifications management drawer. Only the matching link is marked current. The unread release count remains visible on Help & support.
Appearance offers Light, System and Dark as radio menu choices. Guests have a direct Compare & benchmark row
after Home. Appearance has its own row. Home, Membership, Login and Android's account-recovery states retain their existing access.
The comparison page provides New comparison and Saved comparisons links to the existing routes, with the selected
section first in the content. A route-specific reuse strategy keeps the same workspace, tab strip, loaded comparison data,
filters, pagination, upload draft and panel views alive when switching between those URLs. The active section follows the
route data, including direct links and Back/Forward. Leaving the comparison page or changing accounts discards the draft.
The section links are disabled while a comparison is being created.

Use native Material list links and menu triggers, which expose the current page and support keyboard navigation. The
app shell owns navigation feedback; opening a menu or selecting a non-routing action has its own selection feedback.
The utility rows are at the bottom of the drawer when space allows. The entire drawer scrolls at short heights,
with the existing safe-area padding and touch target minimum. Keep the primary routes grouped without nested navigation.
This changes the navigation presentation only; Training, planning, Health and MCP contracts remain the same.
**Timeline notes** retains the existing `edit_note` icon.
Its native Material list link closes the drawer and navigates to `/health/compare`, where saved-note rows open their
existing comparison charts. **Manage notes** separately opens the existing editor/manager; navigation never launches a
creation dialog. The lazy landing page reuses the owner-scoped paginated note service, appearance helpers and shared page
header, without a second CRUD implementation. It keeps the regular row highlight on both the landing and selected-note
routes; the Health overview link uses exact-path matching.

Health All's `components/shared/health-change-summary/`, Dashboard Today's
`components/summaries/dashboard-daily-briefing/`, and saved-note/public-example
`components/shared/note-comparison-summary/` share `components/shared/summary-disclosure/` for presentation.
The shell owns headings, flat/rail layout, Material disclosure, haptics and local scope resets only; domain adapters
retain their existing calculations. Its plain variant keeps the disclosure control and accessible region label without
visible headings or a surrounding border. Rail callers can set `showTitle=false` for one colored headline with an
accessible region label; no empty heading is left behind. Existing callers retain visible headings by default.

Note comparisons keep source-labelled differences and coverage visible and put the median table under **Show details**,
without hiding the history chart. Their rail stays neutral regardless of the sign of a difference. Health keeps
**Your recovery** with comparison counts and outside-range readings visible while source/range evidence is collapsed.
Health and note comparisons use the existing Material Show/Hide button pattern with `aria-expanded`, `aria-controls`
and a mounted hidden region when details are available. Preserve 44px button targets and reset disclosures on owner
change without feedback or persistence. Do not add raised cards or expansion panels.

Dashboard's **At a glance** continues the owner's greeting in one flowing Material text button: the greeting stays
neutral and each assessment phrase uses its own semantic foreground color. Positive phrases remain green beside
caution or unavailable phrases; punctuation stays neutral. Keep both inline, with a sentence separator, no status
dot, chevron, extra row, card or visible heading. Let the sentence wrap naturally on narrow screens. Selecting it
collapses or reopens the existing Today metrics; details start open and reset to open on owner changes.
The sentence owns `aria-expanded`, `aria-controls` and one selection haptic, with a 44px minimum touch target.
The owner’s greeting/status slot reserves the same height while the update banner, loading copy and completed
assessment replace each other. Its wrapping allowance follows the header container width, so mobile layouts and
sidebars keep the Today card anchored. Text can still grow naturally for exceptional copy or accessibility settings;
never truncate the assessment or add loading-driven animations, observers or haptics to stabilize it.
Disable its ripple and filled interaction state through Material’s public APIs; preserve a neutral keyboard focus outline.
One short sentence combines the existing training state and Readiness assessments with the most relevant supporting
Sleep, seven-day HRV or overnight-HR signal; unavailable, attention, missing and loading evidence precede an ordinary
HRV range result. The sentence and detailed scores/source context are both visible by default; collapsing leaves
the sentence visible. The sentence wraps at narrow widths without truncation or a forced break between the greeting and assessment. Hiding Today also hides the sentence; saved charts remain
controlled by their existing settings. See `training-workspace.md#dashboard-daily-briefing` for composition rules.

Headline-only rails use shared semantic foreground tokens `--qs-status-positive` and `--qs-status-caution` from the
Material green and existing amber tonal palettes (40 in light, 80 in dark), keeping text legible independently of the
app's blue dark-theme accent. Unavailable uses the Material error token; loading/missing uses on-surface-variant text
and an outline rail. The text always states the assessment so meaning does not depend on color. A positive sentence
requires available Training/Ready assessments without missing or attention evidence; recorded sleep alone is not an
all-clear. Sleep gains no good/bad threshold, and overnight HR remains distinct from daily resting HR. Preserve the
existing Today status line, metrics, source/error distinctions and refresh behavior. The sentence adds no data readers,
score, persistence, AI request or MCP/Assistant contract.

Authenticated product workspaces, except Settings, use the shared `qs-workspace-page` shell from `src/styles.scss`. It
owns the 1440 px maximum page width, border-box sizing, and common responsive inline gutters. The browser and Android
app use 12 px of top and inline padding at widths up to 720 px and in landscape viewports under 960 px wide and up to
480 px tall. Android applies its system-bar and cutout insets around the WebView. Apply the shell on the route root
alongside the route-specific class and keep outer spacing in the shared stylesheet.
Settings uses a centered 800 px directory modeled on Connections. The profile summary at the top shows the account
identity and plan; **Edit profile** opens a small Material dialog for the name and user ID. Preferences exposes Theme,
the unit preset, regional formatting, week start and activities per page directly. **Customize units** opens a management
drawer for the individual units. **Training & display** lists Training load, Workout power, Charts & summaries and Maps;
**Account & privacy** contains Notifications, usage analytics, marketing emails and the explicit Delete account action.
Rows show their current or staged summary and use the Connections-style bordered directory surface and trailing
Manage action. On phones the labels and summaries stack and the management drawer occupies the available width.

The drawer uses Material's over mode, the Connections header with a Back action, a bounded native scroll surface,
and the app toolbar's visible top offset. It opens at the top of the selected section and returns keyboard focus to its
invoking row on closure. Its editors remain mounted once loaded so switching or closing a drawer preserves drafts
and avoids repeating the independent Training, power and notification loads. The profile dialog also preserves name
drafts when closed. A staged draft outside the currently open editor is identified on the directory. Deferred editor
failures use the existing explicit recovery component.

Valid `section` query parameters open their corresponding drawer or scroll to the inline privacy or data-management row.
The `dashboard` legacy link opens Charts & summaries, including the original elevation exclusion controls, and `profile`
opens the account dialog. The `delete-account` link scrolls to Data management; clicking Delete account opens the
existing confirmation. The `app` link and absent or invalid parameters show the overview. Back, Escape and backdrop
close the management drawer and remove the parameter. Routing and hydration stay silent. User-initiated entry and exit
use a selection haptic, and Material handles the menus and profile dialog.

Theme saves immediately through the theme service, and notification categories and device controls maintain their
existing immediate-save behavior. The remaining preference forms have a scoped **Save changes** action. Preferences
saves regional format, week start, page size and any explicitly staged unit preset. Customize units saves individual units
including weight. Charts & summaries saves chart defaults and elevation exclusions, Maps saves map preferences, and the
privacy row group saves explicit consent choices. The profile dialog saves the name independently. Training load and Workout power retain their
existing independent editors and save operations. All of these paths use the existing account-settings and feature
services. The shared progress indicator and error/retry feedback reflect actual writes; the parent settings form blocks
duplicate submissions and account deletion during a save. Other sections and controls remain editable while a write is
in progress. The account write merges only submitted edited fields and acknowledges only values that still match the
submitted draft, so concurrent account refreshes and newer local edits are preserved. Invalid fields in one area do not
block saving an unrelated area. A saved regional format waits for the entire account form to be clean before reloading.

Unit presets edit their full coupled unit bundle and preserve independent weight, week start and regional format.
An explicitly staged preset belongs to Preferences until a shared unit edit in Customize units transfers the bundle into
that editor. Saving weight leaves a preset staged in Preferences. Drafts and validation stay scoped to their editor,
and either preset can be reapplied. Chart line continuity remains an atomic pair when either field is edited.
Explicit consent off values persist as false booleans; untouched consent settings are omitted from account updates. This is a presentation and save-scoping change using the existing settings fields,
Training settings editors and public contracts; there are no new MCP tools, actions, scopes or read projections.

### Connection feature cards

Provider connection overviews wait for the first server-confirmed snapshot of the owner's provider metadata.
Cached absence and pending writes keep the status unresolved. After 10 seconds, one independent Firestore Lite read
uses the same app, Auth session and App Check. Concurrent views share a pending verification for the same provider
and session. The first server result, including a confirmed missing document, settles the check. A listener result
supersedes the pending read. After Lite succeeds the original listener continues delivering updates. Ordinary
cache-enabled consumers keep their existing behavior.

An explicit listener error or a Lite access denial ends the check immediately. Other Lite failures leave the
listener active until the original 15-second deadline. If neither read confirms the status, the view shows
**Status unavailable** with **Retry**. Retrying reads metadata without initiating a new authorization.

Sentry records slow reads as metadata confirmations. A separate `processing` failure identifies a view that
could not apply the metadata. Read diagnostics include the provider, stage, source, elapsed time, last snapshot
state and any allowlisted fallback error code. Keep account identifiers, document contents and raw errors out
of these fields. Provider APIs, queue monitoring and MCP contracts are unchanged.

Connections feature cards keep one title, description and action. They do not repeat a promotional checkmark line or a generic cooldown duration. History import keeps actual last-requested and next-available dates together as quiet metadata, with activity and Sleep/Health timings separate. A request date is not a completed-delivery date. Existing pending/error states, provider limits, eligibility checks and exact expiry timers remain unchanged; presentation reuses already-loaded metadata without new provider reads or mutations. Monitoring and MCP contracts are unchanged.

Regular `/services` opens a directory. The visible provider catalog determines the count, independently of the sync matrix. MCP appears under Connected apps and loads on selection. A `serviceName` link opens the same provider controls in a Material drawer. Keep each connection owner mounted while the list is visible so the directory uses the existing metadata reads and only one instance handles an authorization return. History and sync shortcuts reuse the provider tools and the matrix’s source and destination. Count each enabled path once, including when both endpoint rows show it. Preserve the separate guided Analyze branch and the Sync setup tabs described above.

Trial copy uses a current active Pro price and confirmed absence of paid history, with Get Pro on unknown or failed billing reads. The exact price is a display selection on Membership, never authorization for checkout. Connected, loading, detailed and attention/recovery states retain their existing controls. Selection haptics belong to accepted tab/disclosure changes and membership/dashboard navigation, not hydration or unchanged selections.

## Dialog actions and haptic ownership

Use the global Material dialog surface with `mat-dialog-title`, a bounded `mat-dialog-content` scroll owner, and
`mat-dialog-actions`. Confirmation, account-linking, sign-in error, browser guidance and CSV export use these same
shell conventions. Merge uses compact Material radio options with explicit stats/comparison consequences instead of
custom selectable cards. Confirmations keep text Cancel and the themed primary/destructive action alongside each other
when they fit on a phone; long labels wrap instead of forcing every confirmation into two full-width button rows.
Activity deletion names the activity/selection and limits its warning to those activities, their data and original files.
CSV export keeps its actions outside the scrolling column list and has one `ngSubmit` owner, without a duplicate
button-click export. Its visible option labels are sufficient; redundant Include-in-export tooltips are removed so
swiping across the labels keeps native touch scrolling.

Haptics belong to the accepted user action, not the overlay opening lifecycle. Use `appHapticTap` for unconditional
enabled dismissals such as tag-editor Cancel. Handler-owned feedback follows guards for rename submissions, merge
choices/actions, benchmark selection/swap/alignment, account-linking methods, CSV submission and account-deletion
acknowledgement. Material change events cover toggles and checkboxes; they do not vibrate for programmatic form
hydration or typing. Duplicate/unchanged choices, invalid submissions and busy actions stay silent. The dialog uses
selection feedback when returning a draft or starting an operation; the existing mutation owner retains success/error
feedback after persistence. Destructive confirmations retain warning feedback, without pretending the deletion has
already completed. Do not combine a directive and handler for the same action.

Reuse `AppHapticsService` so unsupported devices, reduced motion, pointer type and rate limiting keep their existing
behavior. Tests mock this service and cover initialization, no-ops, disabled actions and accepted outcomes. Browser
checks verify control wiring, wrapping, focus and scroll ownership; actual vibration still requires a supported phone.
These changes affect presentation and local feedback only; event, plan/workout, provider and MCP contracts remain
unchanged.

## Compact choice menus

Prefer `CompactSelectComponent` (`app-compact-select`) for short single-choice sets such as goal type, priority,
progress mode, optional plan and status. It reuses the Connection History menu pattern from #1034, the shared
`styles/_table-filters.scss` text-button mixin and `qs-menu-panel` surface. Supply a visible label, current value,
allowlisted options and a disabled state; nullable values represent an explicit option such as Independent goal.
The menu shows the selected checkmark and `menuitemradio`/`aria-checked`, supports keyboard/Escape and focus return,
wraps long labels and keeps 44px targets. Do not recreate this dropdown with outlined fields or custom popup CSS.
In an existing labelled header, `hideLabel` can omit the separate caption to keep the picker on that row. Keep the
`label` input meaningful: the trigger still announces the label and current choice. Event Details uses this for the
phone performance-chart picker beside Hide; standalone fields retain their visible labels.
The component owns menu-opening haptics; the caller validates/commits the accepted change and owns its selection
haptic. Unchanged, disabled and stale choices emit nothing. Retain `mat-select` where a Material form-field/CVA/error
state is needed, searchable pickers for long catalogs, and segmented controls for immediately visible alternatives.

## Searchable sport and tag selection

Reuse `ActivityFilterPickerComponent` (`app-activity-filter-picker`) for sport catalogs and searchable tag choices,
including form fields such as the AI workout sport. It is the same component used by Activities, event search and
table tag filters. Import the standalone component directly; it owns its narrow Material imports, shared dialog
surface, search field, sport icons, wrapping option labels, thin scrollbars and keyboard/focus behavior.
Do not create another searchable sport dialog or embed a search input inside a `mat-select` option.

Table headers opt into `[textButton]="true"` with a `triggerIcon` on the same picker. The compact text button shows
one selected name or a sport/tag count, keeps sport icons and opens the unchanged searchable dialog. Other form
fields and icon-only tile triggers keep their existing presentation. The shared `styles/_table-filters.scss` mixin
owns button density and icon/text alignment; touch targets expand on coarse pointers.

`TableDateFilterComponent` provides the matching preset menu and native Material range-calendar dialog. Each owner
passes its existing range form and handles preset, Apply, Cancel and Clear outputs; the control never queries or
persists activities. Draft dates stay in Material's pending selection until Apply. Applied custom dates remain in
the trigger with a separate clear action. All dates stays last with its warning, and the owner still confirms it
before loading history. The control owns menu-opening feedback; the owner owns calendar opening and accepted
filter changes. Closing or clearing returns focus to the visible date button. Dashboard projects its merged toggle
after Tags so visual and native keyboard order both remain Date, Sports, Tags, Merged activities.

The shared events table uses static skeleton cells beneath its existing column headings on the first load. Refreshes retain
the same rows, selection, filter toolbar and paginator until the owner completes its existing request, with one thin Material
progress bar and a status outside the busy table region. Dashboard places activity query errors below the filter toolbar so
retrying keeps the filter controls in the same part of the page. Row actions and paging are disabled while those results are stale.
The table defers input-driven row rebuilds and filter-context resets during that request; it does not retain a second
event collection or start a query. Changing the viewer or target owner clears the retained rows immediately and waits
for the new owner's event input before displaying data. Activities keeps the merged-control position during loading
and leaves the shared table responsible for the activity-loading indicator.
Bulk-action loading is separate from the parent-owned history input: either can finish first without unlocking the
other or leaving a pending input stuck. Search clearing and column choices are disabled while busy, including in an
already-open column menu; queued text/catalog filters apply
after loading instead of changing the retained results, and deferred filter-context resets settle when the action ends.
Initial skeleton mounting defers the table's automatic tag-catalog lookup until ready input, so Calendar's empty/error
branches do not add a catalog read. Owner changes clear old catalog choices immediately. Retained row action components
close their open Material menus and disable their controls while the table is busy, without cancelling in-flight work.

The app shell shows one progress bar under the toolbar when navigation takes 200 ms or longer. Router completion,
cancellation or error clears the navigation wait. Activity and saved route details keep the bar active until their first
record arrives or the initial read settles with an error. On private activity links from Dashboard, Activities or Calendar,
an owner-matched row can supply known metrics to the same summary header while the record loads. This preview uses transient
router navigation information and clears when the record arrives, access fails, or the activity changes.

Activity and route details show stored stats as their records become available. The Activity header reserves space for its
actions on wider screens so those actions can appear without moving the metrics. An inline status marks the separate map
and chart load and offers Retry if the original file fails to load. Activity's source retry fetches fresh bytes before
replacing the local file cache. Activity sharing uses its public resolver.

Use `ActivityTypesMultiSelectComponent` for canonical sport catalogs with family shortcuts, selected aliases and
locked choices; use `ActivityTypesFilterMenuComponent` for the equivalent compact toolbar trigger. Both delegate
to the same picker. Direct callers provide `{ value, label, activityType? }` options, `selectedValues`, visible and
accessible labels, and handle `selectionChange`. Keep values canonical and constrain options to the caller's actual
supported sports; sharing UI must not widen a workout recipe or provider's capabilities.

- Multiple selection is the default. It preserves selections hidden by search, keeps the dialog open, offers family
  shortcuts and Clear selection, and retains disabled/locked choices. Done returns focus to the trigger.
- Set `[multiple]="false"` for one required sport and bind a zero/one-element `selectedValues` array. Choosing an
  enabled option replaces the previous value, closes the picker and returns focus. Bulk shortcuts and clearing are
  absent; closing without choosing preserves the current value. `allLabel` supplies the initial empty-state text.
  Single-choice fields inherit normal form density; multi-select filters retain their existing compact field tokens.
- The caller validates emitted values, commits its local selection, and owns one accepted-change haptic. The picker
  owns opening, explicit closing and clear-search feedback. Hydration, typing, disabled and unchanged selections
  must stay silent. Disable the picker while the enclosing workflow is busy or its save outcome is uncertain.

Use the compact choice menu above for short static choices and segmented controls for immediately visible alternatives.
This searchable-picker guideline targets catalogs that benefit from search, icons or multiple selection; it does not
require migrating unrelated controls in a feature change.

Verify search, selected-state retention, single-choice replacement, disabled choices, keyboard opening/Escape,
focus return and one haptic owner. For nested usage, closing the sport picker must leave the parent dialog open.
Check phone-width wrapping and bounded scrolling in light and dark themes with the actual Material overlay.

## Dashboard unit setup

The [preferences invitation](#shared-first-use-preferences) belongs to the account owner's Dashboard,
including the empty state. Saving changed unit preferences in Settings also completes setup.

## Recorded swim distance units

`createSwimDistanceDisplayStat` in `shared/unit-aware-display.ts` selects Sports Lib's display-only
`SwimDistanceUnits` from the first normalized swim-pace preference. Recorded swim length rows, splits, set totals,
homogeneous swimming summaries, swim lap tables, detailed statistics and length/lap chart tooltips use this instance
before resolving the shared unit-aware display. General distance preferences do not override swim units; missing or
invalid swim preferences retain meters. Mixed-sport summaries keep general distance units. Source values and JSON
remain canonical meters. Root and Functions manifests and lockfiles pin the released Sports Lib 21.5.0 package,
which supplies the optional `DataSwimDistance` display-unit constructor. No activity/route reparse, data migration or
derived recomputation is required. MCP numeric metrics,
`distanceMeters`/`poolLengthMeters`, scopes and strict schemas are unchanged; this does not alter planned-workout
display or delivery. Existing Settings interaction/save behavior supplies the unit preference.

`event-swim-distance-display.helper.ts` adds a conservative nominal-yard presentation for complete Suunto pool
recordings. Every source length row must normalize successfully, so filtering malformed records cannot establish
completeness. The activity's recorded Active Lengths count must match all active rows; every length must retain the
same positive pool/distance, a unique ordered index/start, and numeric FIT speed/elapsed fields at their 1/1000
resolution. The intersection of all speed-times-elapsed half-quantum bounds must support exactly one 25- or
50-yard pool and exclude the recorded fractional pool. The native activity total must also agree with the summed
bounds, allowing only FIT summary distance's 1/100 metre resolution. These source fields corroborate a display
choice; they do not independently measure the physical pool. Missing, conflicting, partial, custom, zero-distance,
unknown-length and open-water contexts keep the existing display.

Length rows, rest-delimited splits and set headers pass nominal length counts to the shared display factory.
The returned Sports Lib swim-distance instance delegates only display value/unit to a nominal amount; `getValue`,
`getUnit` and native JSON retain the original canonical amount. Meter preferences ignore the nominal amount.
Pace, recorded/normalized SWOLF, accumulated source statistics, streams, TSS and Training calculations never consume it.
Lap rows, selected lap distance summaries and chart tooltips opt in only for independently corroborated laps:
ordered non-rest sets and positive-distance laps must form a complete pairing. Any recorded active count must be
finite and match its set; absent counts retain the independent timing/distance fallback. Centisecond timing and
the summed speed/elapsed distance bounds must agree. Explicit rest laps never opt in.
Selected distance averages may include recorded zero-distance laps alongside corroborated laps; their zeroes
contribute unchanged. Missing or uncorroborated positive distances retain the existing selected-average display.
Rounded `lapIndex` ownership is not used as proof and is not repaired by this change.

This is a frontend presentation change with no persistence or MCP wire impact. The existing MCP activity-detail
allowlist still returns recorded `distanceMeters` and `poolLengthMeters`; numeric metrics, registered schemas,
scopes, consent, plugin guidance, provider integrations and planning/delivery capabilities remain unchanged.
Existing eligible activity documents benefit without original files, source reparsing, a derived rebuild or a
Sports Lib package change. Parser corrections in later library releases retain their separately authorized
source-backed transition; this display rule does not repair stored canonical data.

Event-level distance summaries classify all activities contributing to the total, even when only a swimming activity
is selected. Summary display caches refresh when unit settings change. Merge and benchmark comparison helpers apply
the same swim display preference to distance differences and their metric keys; the comparison grid refreshes these
differences when the unit settings signal changes. Canonical values and percentage calculations remain unchanged.

Recorded swim sets retain their existing boundaries (through the following idle/rest length) and every expanded
length row. Headers label active length timing as **Swim**, idle/rest timing as **Rest**, and preserve the previous
combined duration as **Total** when both are present. Rest-only groups show Rest without an invented active duration.
Each duration prefers the source `timerTime`, falling back to `elapsedTime` only when timer time is absent; explicit
zeroes remain zero, missing values remain blank, and combined times require complete contributing length timing. Unknown rest or
paused gaps are not inferred from timestamps. The shared display resolver's `durationMilliseconds` option preserves
Sports Lib's existing fractional length formatting. Set pace now uses non-rest distance/time, while row durations,
distances, pace and other detail metrics retain their recorded values. Stable group keys
preserve disclosure state across unit refreshes. Header timings wrap at phone widths, and user disclosure clicks and
Enter/Space toggles use app haptics without feedback for initialization or unit refreshes. This is a frontend display
change; import/storage, event/lap totals, chart markers, Training and MCP contracts are unchanged.

Swim Lengths and derived Intervals share `getCompleteSwimLengthSum` and `getSwimLengthHeartRateAverage`.
Totals require complete nonnegative inputs. Set distance requires every active length's distance or its recorded
pool-length fallback; a rest without distance adds no movement, while an explicit rest distance is retained.
The frontend normalizer retains a `distanceIsInvalid` marker when it rejects an explicit distance. The marker
survives interval-adapter normalization: invalid distances cannot become pool-length fallbacks or omitted rest
zeroes, and invalid rest distance disqualifies derived interval/nominal-pool projection. Source records are untouched.
An unknown active distance produces **Distance unavailable** in the set header and **Unavailable** in that and later
cumulative splits within the set. Expanding the set explains the missing/invalid length, and the next set starts its
own cumulative total. Known individual distances stay visible, including inside expanded interval details.
The computed HR summary weights complete active-length HR by recorded duration, excluding rest, with elapsed time
used only when timer time is absent. Missing HR/timing or zero total time makes that summary unavailable. Computed
energy totals require all contributing active and rest values; an omitted calorie value is not an explicit zero.
These HR/energy summary fields are internal to the Swim Lengths view model; this change does not add them to the
collapsed set header. Recorded per-length HR/energy rows and native watch-lap statistics remain unchanged.

Chart length tooltips share `getSwimLengthDistance` and `getSwimLengthPace` with the length table. A missing active
distance may use its recorded pool length; invalid distances remain unavailable and rests never gain pool distance.
Valid recorded speed has precedence over time/distance pace inference. The fallback requires positive usable active
timing and distance, and rejected timing suppresses pace. Swim lap tooltips use the table's `getSwimLapAnalytics`
pace in the user's swim units, omitting pace for rest or unavailable timing instead of substituting generic pace/speed.
Chart boundaries and lap identities remain recorded; shared multisport/across-leg laps retain generic metrics.
This changes frontend tooltip content only, with no new controls, event writes, Training or MCP changes.

Swim tables expose **Show in charts** for activity-local, positive, unrejected lap/interval windows when event
charts are available on a duration/time axis. Grouped rest windows must remain contiguous. `event-swim-chart-focus.helper.ts`
uses each source activity's start for elapsed coordinates, absolute timestamps for Time, and intersects with the chart
domain. The event card owns the temporary request and invalidates it on event/watch changes; the chart uses existing
`sharedZoomRange` inputs for every panel and the zoom bar, including cached/asynchronous rebuilds. Manual zoom or reset
clears the row highlight. **All intervals** resets only zoom, leaving checkbox/brush selections and saved chart settings
unchanged. The row action scrolls to and focuses the chart region for keyboard users. Invalid/unsupported windows have
no action. Table-view changes invalidate a request whose row no longer exists. Feedback belongs to accepted table and
reset actions; hydration, shared-zoom propagation and no-op actions are silent.

`event-swim-coverage.helper.ts` counts usable stroke-count, distance and timing inputs across recorded active lengths.
It reuses the analytics fallback/rejection rules, preserves explicit zero and counts a multi-field gap once in the
headline. It also reports a mismatch with an available valid integer session active-length count without inferring
which unrecorded lengths are absent. Each watch's standalone Swim Lengths view displays one surface-free disclosure,
with per-field coverage and a bounded, scrollable affected-length list. Original length and lap numbers are retained.
Nested lap details do not repeat the notice. Independent recorded lap summaries can remain usable; the copy describes
length-derived requirements rather than asserting every native total is missing. No metric, persistence or MCP contract
changes are introduced.

The **Show Swim Lengths** setting also controls the swim/rest strip above each metric plot on duration/time axes.
`buildEventSwimLengthMarkers` supplies an optional recorded start coordinate only for positive, unrejected spans
contained by the activity's timestamps. `buildSwimTimelineLanes` groups by activity, orders each lane, and excludes
overlapping clusters and unknown states. It never fills gaps, infers rest from zero cadence, or substitutes timer
duration for recorded start/end boundaries. Distance axes retain boundary markers but omit the strip, since rest
has no distance width. Only activities represented by that metric panel receive lanes.

`buildSwimTimelineSeries` uses the existing lazy-registered ECharts custom series and the metric's x axis. The
plot reserves space for each lane; native zoom/resize transforms its x coordinates, with horizontal clipping and
no contribution to the metric y axis or range statistics. Filled active blocks and dashed hollow rest blocks match
the accessible legend, with separate numbered lanes for compared watches. Hollow blocks retain an invisible filled
hit target. Local hover/click tooltips reuse the length formatter and `escapeConnect`, preventing ECharts from
replaying series indices in another panel. The existing shared chart feedback owns tap haptics; no feedback is
emitted by timeline hydration, and non-interactive previews stay silent. This adds no stored metric, setting,
Training behavior, MCP contract, import change or provider action.

Swimming lap defaults also include the categorical **Stroke** column, selectable through the existing per-sport
Laps column picker. Explicit saved lists, including empty lists, take precedence over the defaults. Stroke labels
come from recorded non-rest swim lengths using their one-based `lapIndex` in the complete activity lap list, before
lap-type filtering; lap IDs and visible row numbers do not determine the association. The same pure label helper
supplies the default swim set header: one recorded stroke is named, different strokes show Mixed, and missing or
rest-only stroke data stays blank. Stroke is display metadata with no numeric average or selected-summary value.
For older FIT imports with overlapping rounded lap windows, the display helper corrects a length's lap reference
only when its active/rest type contradicts the recorded **Active Lap** flag and exactly one lap with the matching
flag starts at that length's recorded start time. Missing or ambiguous metadata preserves the source index; an
explicitly inactive lap never receives a stroke label. This also corrects the expanded length table's Lap column
without changing source records, timing, distance, chart boundaries, Training or MCP data.
The existing per-sport settings write path stores its visibility choice; source activity/lap/length data is unchanged.
Pinned swim-length numbers and lap number/selection cells use an opaque theme surface, including their headers,
so horizontally scrolling values cannot bleed through the fixed identifiers in either theme.
Pending column choices survive background preference refreshes. A failed save restores only that sport's previous
layout, preserving changes to other sport layouts and the temporary lap selection.

Swim lap rows also expose recorded FIT lengths through a surface-free Material disclosure. The expanded row reuses
`EventCardSwimLengthsComponent` in a lap-scoped inline mode; the independent Swim Lengths section, grouping,
recorded SWOLF, and swim/rest/total timings remain available. Membership uses the corrected complete-list lap index.
No 25-yard splits are synthesized: a six- or ten-length rep expands into six or ten recorded rows only if present.
Disclosure state and temporary selection survive unit/column refreshes; controls expose expanded state and region
IDs and emit one selection haptic per accepted toggle. Rest rows have both a label and a theme-based shade, including
opaque pinned cells. Explicit active length messages or a positive integer Active Lengths stat take priority over
an inferred inactive Active Lap flag, including when individual length details are missing or incomplete;
otherwise the recorded flag takes priority, then idle/rest length types. Zero distance plus zero recorded stroke
rate is a fallback only without that metadata, preserving active zero-stroke drills.

The lap table groups consecutive confirmed zero-distance rests only when their chronological windows touch without
overlap and their lap types match. Grouping uses the complete recorded lap sequence before table filtering;
an intervening active/unknown lap, changed type, gap, invalid date or overlapping window prevents merging.
Each display block retains its original laps and shows their table-number range. Its disclosure reuses the lap table
for individually selectable original rows, with existing length disclosures beneath them. Block selection is derived
from constituent selections, including an indeterminate state; selection coverage and Selected avg still count and
average original laps. Keys include the original complete-list index so repeated lap IDs cannot collide.
Block duration is the sum of recorded lap durations, never lap plus length time or a substituted wall-clock span.
Average HR is an estimate weighted by each available original lap's duration; minimum/maximum HR use the extrema.
Partial HR coverage is visible, and unsupported aggregate metrics remain blank while their original rows are available.
This is a presentation-only projection: stored laps, source files, chart boundaries, Training and MCP read contracts
remain unchanged. It requires no Sports Lib change, source reparse or historical-data transition.

Pool swims with overlapping lap schemes or unassigned active lengths use a separate table-only Intervals projection
(`event-swim-interval.helper.ts`). It requires the complete recorded active-length count, valid ordered length indices,
known active/rest types and chronological coverage (allowing one second of FIT timestamp quantization). Missing,
malformed or incomplete evidence keeps the original lap view. Consecutive active lengths form one interval;
consecutive idle lengths form a separate rest. Recorded leading/trailing rests and the final active set are retained;
unrecorded time before/after the lengths is not turned into an invented rest. Native Garmin-style single sequences
with valid active membership keep their existing rows and metrics, including when only rest membership is missing.
A Session end segment or summary is not considered a competing lap scheme.
Every length must start inside its activity. Accepted end-time roundoff is bounded to the activity end only on the
synthetic lap, so a following activity cannot turn it into a cross-leg row. Recorded length clocks, timer sums,
source laps and chart/map boundaries are unchanged.

Derived intervals reuse the swim analytics, summaries, column settings and expandable length table. Strokes and
distance require complete contributing fields; timer time respects explicit zero and rejected timing.
SWOLF also requires complete contributing stroke counts: constructed intervals never use the native-lap pace/rate
fallback to estimate missing stroke totals. Such rows are excluded from SWOLF averages and selection coverage.
Heart-rate averages are duration-weighted from complete length coverage, while maxima require complete length maxima. The
persistent summary also preserves the whole-session peak from original lap/session/stream evidence. No unmatched
native lap metrics are copied into intervals. Corroborated nominal yard display uses the same independent length
evidence as Swim Lengths; the original canonical distance remains in pace/SWOLF calculations and storage.
The importer-dependent interval constructor is separate from `event-swim-interval-metadata.helper.ts`. Shared
distance formatters and the chart worker read only that lightweight metadata registry; file importers/parsers must
remain outside the worker bundle. Expanded interval lengths use the original membership stored in that registry,
so their Lap column never exposes synthetic interval indexes as recorded lap numbers.

An Intervals / Original laps Material toggle defaults to intervals and emits one selection haptic for an accepted
change. Original laps retain their provider types and remain available for inspection. View-specific row identities
prevent selection/disclosure state from leaking between the two representations; ordinary unit/column refreshes
preserve it within the current view. Derived row state follows its time window and swim/rest kind, so live length
regrouping cannot move selection or expansion onto a different interval with a reused row number. Comparison headers
receive the original activity object, keeping temporary projections out of shared selection and color-cache state.
Cross-leg lap ownership also reads original event activities, so a swim display change cannot restore duplicate
source laps in another activity's table.
Column headers expose keyboard-focusable, accessible tooltips distinguishing
interval stroke totals, individual-length counts, recorded per-length averages, stroke rate and normalized SWOLF.
The event section also appears when lengths support intervals but no original laps are visible. Switching to an
empty Original laps view keeps the view toggle available, with an explicit empty message.

This fixes the UI consequence of Sports Lib 21.6.8 refusing ambiguous length-to-lap ownership. The earlier first-match
assignment could attach the next set's lengths to a preceding lap, so it must not be restored. The projection works
with saved length records regardless of null or older arbitrary lap indices. No parser/library upgrade, historical
reparse, source rewrite, Training/CSS/TSS change or migration is required. MCP impact: **no wire impact**; explicit
activity-lap and swim-length projections continue returning source records, including nullable source membership.
No public schema, scope, consent, plugin or backend read/write path changes.

Event lap tables use `getEventLapTableGroups` to append one Session end segment to a single unambiguous sequence.
Its positive recorded interval must follow non-overlapping laps inside the activity and end at the activity boundary
(allowing one second of end-time rounding). Recorded pause gaps are allowed. The final row continues the numbering
and has a compact **Final lap** label without widening the 48px number column. Mixed types, multiple session endings,
missing/overlapping intervals and cross-leg laps retain separate groups. Grouping is per activity, never across sports.
Rows keep their original lap objects, types, metrics and source-index selection/disclosure keys, including when
hydrating another lap type makes an assignment ambiguous. Only the table projection changes: source files, storage,
chart/map marker exclusions, Training and MCP contracts remain unchanged; no reparse or migration is needed.

Merged/benchmark comparisons opt into `includeWholeActivityLaps` in the lap-table visibility projection. A sole
recorded lap stays inspectable even when it repeats its source activity's totals; ordinary activity views retain
duplicate suppression. A single original lap whose positive time span covers the source activity within one second
gets a **Whole activity** caption above its table. That caption is independent of duration/distance summary equality,
so small source-summary differences cannot make compared devices appear to have different lap availability.
Whole-activity rows also retain that source when its session boundary rounds up to one second before the lap end,
even if another compared device has the same lap timestamps. These rows do not receive a cross-leg context label;
actual laps spanning activity legs keep the existing ownership projection. Explicit `mergeType: 'benchmark'`
metadata enables the comparison presentation even without a legacy merge flag.
The caption sits outside the narrow pinned number column and does not change recorded lap types, numbering or metrics.
Each selected comparison source without original laps gets a labelled **No laps recorded** state when its active view
has no projected intervals either. The parent Laps section remains present even when every selected comparison source
has no laps, and disappears when no source is selected. Swim interval projections retain their current default;
switching to Original laps exposes the per-source absence state. This is a UI-only projection: marker exclusions,
cross-leg ownership, original files, storage, Training and MCP contracts remain unchanged; no reparse is needed.

The persistent lap Summary row appears only when an activity/display-group table contains at least two visible original
laps and has summary metrics. A single lap retains its recorded row without a duplicate summary. Count original laps
including any appended final segment before rest-block grouping, not the number of collapsed display rows. Column availability follows the same rule:
session-only Max HR cannot advertise a column in a single-lap table without its own recorded peak. Temporary selection
summaries remain available, including when one lap is selected. Changing the visible lap set recomputes this presentation.

Ordinary lap numbers use a 48px pinned column with 8px inline cell padding instead of the former 88px column. The
independent selection column keeps its 48px checkbox target. Persistent and selected summary labels span those two
columns, with their combined width derived from the same local CSS variables so metric columns remain aligned.
Summary and ordinary rows use separate Material row definitions: CDK measures sticky offsets per definition,
so a spanning Summary label must not shift the number cells over the duration cells in ordinary rows.
Cross-leg context tables retain a 128px number/context column; rest ranges and context labels wrap rather than clip.

Swimming defaults add **Total strokes** and **Normalized SWOLF** to the existing per-sport catalog. Saved lists,
including empty lists, retain precedence. The display-only `DataNormalizedSwolf` extends Sports Lib's numeric data
class. Stroke, total strokes and normalized SWOLF choices are limited to swimming in both the chooser and the
resolved column list, so cycling crank cycles cannot appear under the swim strokes label. The normalized SWOLF
class uses `ActivityUtilities.computeSwimSwolf` and rounds the displayed result to one decimal. The header labels
its reference via the shared swim-distance display: 25 meters or 22.86 canonical meters (25 yards), following the
first normalized swim-pace preference. The score is `(activeSeconds + totalStrokes) * referenceMeters / activeMeters`.
Recorded provider SWOLF stays separate. Complete active timing, distance and counts are required for length-derived
SWOLF and totals. When Active Lengths is a valid integer, the available active-length count must also match before
using length-derived interval metrics or average weights. Expansion always retains the actual recorded rows.
Missing fields or a mismatched count can fall back to valid native interval metrics only without recorded rest
lengths; mixed swim/rest intervals keep unavailable active metrics blank instead of using combined lap totals.
Native lap strokes/time/distance or native pace/stroke rate can supply the score; no stroke count is inferred from
cadence. Physical pool length and stroke still affect efficiency comparisons.

Swim lap performance values use active length records when present, preserving native lap duration/distance totals.
Top and selected swim averages exclude known rest: pace and SWOLF weight by active distance; cadence/stroke rate
weight by active duration. Available cadence fields use that time weighting, with stroke-count/time fallback if no
rate is recorded. Zero stroke rates contribute normally for active drills.
An existing legacy cadence column also uses the active rate and its recorded sample-duration coverage; a missing
native cadence column remains unavailable instead of becoming a duplicate of stroke rate.
Selected accumulated averages retain existing duration/distance/energy coverage and report contributing lap counts.
Other sports retain their average
semantics. Active length distance uses recorded pool length when its distance is missing, consistently in length
rows, interval analytics, set totals, splits, pace and normalized SWOLF. Rest rows retain only their recorded distance.
Set pace and normalized SWOLF require complete active timing and distance; available individual rows and recorded
timing remain visible when a performance input is missing. Set summaries also exclude rest from stroke totals,
cadence and efficiency. Importers, persisted numeric metrics, chart timing, Training metrics and MCP read/write
contracts are unchanged; these are event-view calculations.

## Shared workspace presentation

Workspace page headers use the shared content and action slots, with wrapping context and subtitles at narrow widths.
The Training scope picker keeps its accessible viewing announcement and saved shortcuts. Visually, the current
sport and timeframe carry the scope. Activity tables, Dashboard charts, Health, Routes and Saved comparisons use
one compact control family, with 40px visible filter buttons and 48px touch targets. Standalone date navigation
groups use a single outer outline. Dashboard chart and map tiles use `filters.range-shell($outlined: false)`
to match adjacent icon actions. Chart controls have a dedicated row at narrow widths so chart titles remain readable.
My Tracks offers its existing calendar-week, calendar-month, rolling, year, all-date and custom-date choices in the shared date menu.
Searchable sport, device and tag choices retain their full labels and searchable dialogs.
Connections, Assistant, the Training plan library and saved-route detail use the shared page header.
Material table headings use the secondary text colour and sentence case. Numeric activity, lap, swim-length, jump,
dive, comparison, route and recorded Health readings are end-aligned with tabular figures. Identifier, source,
text and control columns retain their own alignment. Sortable metric headings align with their readings and keep the
sort indicator before the label. Wide tables retain their bounded native scroll areas and
sticky identifier cells. Health table captions wrap inside their scroll viewport.

Training summary, Health highlights and Dashboard Today use shared numeric typography, quieter container surfaces
and visible labels, values, evidence and source context. At narrow widths, metric qualifiers wrap below the reading
when necessary. Three Health highlights use two columns at tablet widths, and source evidence can wrap in all
layouts. Activity-table empty states and deferred detail failures use compact status rows. The status icon stays
with its message, and Retry moves beneath the message on phones. Pending detail loading retains the allocated plot
space until content arrives. Pass-through errors retain their existing interaction semantics. Shared status notices
use quiet outlined surfaces with semantic accents, and deferred load failures keep the explanation and explicit
reload action together. Material dialogs use a shared title and content spacing scale. Bottom-sheet titles wrap
beside their actions, including long generated titles, and coarse-pointer actions retain 48px targets.

Dashboard and Activity Details use the same neutral ECharts chrome palette for axes, gridlines, tooltips, zoom and
selection. Cartesian summary labels and metadata use the secondary text colour and primary readings retain their
numeric hierarchy. Dashboard local range controls group visually within their existing reserved header space.
Saved chart types, order, dimensions, data sources, filters, legends, notes and chart settings remain compatible.
Existing sport, metric, device, zone and grade colours continue to identify plotted series.

## Activity details spacing

Activity details use the workspace shell's inline gutters once. The primary summary, Training impact, metadata,
activity selector, statistics, map, charts, and lap/jump/swim sections align to the same content edges without extra
section-wide side insets. Section headings omit redundant top padding and retain an 8px gap below. Material controls,
table cells, chart axes, overlays, and fullscreen/export frames keep their internal spacing.
Summary metric tabs use `--header-stats-padding: var(--space-2) 0 0` so the tab header's 8px offset and the summary's 16px
section gap or bottom padding leave equal space above and below the metric cards, including on phones.
Desktop tab height follows the selected category's intrinsic content, retaining resize/font measurements and the
small rounding tolerance without reserving blank space for a taller hidden category. Phones retain natural sizing.
The Jumps divider reuses the performance-chart divider's 16px top and 8px bottom margins in addition to the section
stack's existing gap, so the heading is separated from the preceding lap table or chart. No divider is rendered when
no selected activity has jumps. A single jump-bearing activity renders its table directly, matching Laps and Swim
Lengths; mixed selections with only one jump-bearing activity retain its source label as compact secondary text.
Multiple jump-bearing activities retain the existing Material tabs. Table sorting, units and horizontal
scrolling are unchanged, without adding a card or extra inline padding.
The shared summary's `--summary-primary-info-padding-inline` and section header's `--event-section-header-padding`
hooks are set only by activity details; saved-route summaries and headers retain their default spacing.
The Event Details summary uses a single outlined, padded hero-metric surface via the inherited
`--qs-hero-metrics-*` variables, neutral metadata, and the same readable numeric typography in summary cards. Summary-card
labels and composite readings wrap when needed so the values remain visible within the phone grid.
Map and chart section headings retain their icons and have visible titles. Layers, Visible charts and Options
are labeled menu actions on wider screens and square, surface-free icon actions with the same accessible names on phones.
The header keeps action groups aligned to the inline end, wrapping together when necessary. Map fullscreen is available
from the header even in embedded browsers that deny native fullscreen. The fallback moves the live map into a full-window
CDK overlay, preserving its camera and track controls, and restores the map on exit or Escape. Performance chart headers
use readable Material title and body typography in Event Details while dashboard cards retain their compact treatment.
Multi-metric intensity plots use compact bars and percentage badges, with a 280px plot for three recorded metrics across seven zones on phones. The plot retains enough height for every recorded badge when some metrics are hidden.
Summary tabs preserve scrolling, category selection and touch targets.
At tablet widths, activity details set `--summary-primary-info-metrics-order` to keep summary actions beside the
identity and place the hero metrics below them, rather than creating a third header row.
Saved benchmark comparisons with multiple recordings use device rows in the existing summary tabs. Each row
reads the selected metric from its source activity. The reference menu lists selected recordings in event order.
A chosen reference follows its recording ID across refreshes. Deselecting it or opening a different benchmark
selects the first available recording. One picker above the tabs controls all metric tables. Each metric starts as a
collapsed accordion row on desktop and mobile. The header shows the range of available readings in the selected units. Opening a row reveals
the device table and closes the previous row. References and units refresh the open table in place.
Metrics with a defined Min, Avg, and Max group the available ranges within their existing categories in
one row per selected unit. The expanded table shows a column for each reading, with device colors and
differences below each reading. The app displays a dash for missing values. If the reference is missing a
reading, the other devices' readings remain visible. Differences use device minus reference in the user's preferred units.
Time and pace differences under one second use Sports Lib's fractional stopwatch display. Smaller-than-display
differences retain direction, while exact equality reads **Same**.
A single selected recording shows its readings alone. Ordinary activities, single-source events and explicit
sequential (`multi`) merges use the standard summary.
Activity maps with multiple renderable GPS tracks put the **Tracks** menu beside **Layers** in the toolbar above
the map. The toolbar remains available in fullscreen. The menu shows the rendered track colors and filters the
prepared tracks, markers, and chart-driven map cursors without refitting the viewport or changing the page-level selection.
At least one track stays visible. Temporarily narrowing the page-level selection preserves the map's hidden-track
choices. A new event starts with all of its selected tracks visible.
The activity chart shell uses a `minmax(0, 1fr)` column so a previously rendered canvas cannot force its grid back to
desktop width when the viewport narrows. The shared chart host then resizes to the available content width.

## Sidebar navigation

Training remains a direct link to `/training`. Plans links to `/training/plans` as a full-level row immediately after
it in **Training & health**, without an expansion control. Plans is available to every signed-in user; Calendar entry
points retain their owner-scoped planning access. Training matches only its exact path (ignoring query parameters and
fragments), so Plans has an independent active state. Both links keep their existing close/haptic action.

## Material and accessibility

Use Angular Material controls for header actions: `mat-icon-button` for icon-only navigation, `mat-button` for secondary
route actions, `mat-stroked-button` for bounded retry or configuration actions, and `mat-button-toggle-group` for view
modes. The primitive uses Material system color and typography tokens; consumers should not override its internal
elements.

Give each primary route title a stable `titleId` and reference it from the route `main` or workspace region with
`aria-labelledby`. Keep a title status concise and expose failures with the supplied warning status or an equivalent
projected `role="alert"` state.

### Benchmark device appearance

The Device colors dialog opens with the Standard palette selected. Choosing Use Okabe–Ito preset stages the
published palette before the existing account-settings transaction.
The first four swatches are vermillion, blue, black, and reddish purple; the remaining four retain the published values.
Named Standard swatches also include dark gray and tan. The preset supports at most eight listed devices and never
silently repeats colors. Individual colors and Automatic reset remain available; Cancel discards every staged change.
Swatches expose color names, hex values, and pressed state. Accepted actions and completed writes use shared haptics.

`device-chart-appearance.helper.ts` applies device colors to merged/benchmark panels after either worker or synchronous
numeric builds. The account chart setting `useDistinctComparisonLinePatterns` defaults to false. A **Distinct line
patterns** toggle lives below **Line Width** in Settings → Charts & summaries and uses Save Changes. Settings writes this preference
only when the toggle is edited; untouched toggles follow account refreshes even while other form fields are dirty.
The same toggle appears in **Chart options** on merged and benchmark event details and saves immediately. The event
chart owns optimistic presentation, pending feedback, rollback and mutation haptics; the actions component owns menu
opening feedback. Writes verify the signed-in account UID, independently of the event's display user. Sign-out or an
account switch invalidates pending feedback, including a new session for the same UID; destroyed charts ignore
completions. Guests cannot change this account preference. The observed settings refresh cached chart presentation.
Compare’s header keeps the **Device colors** action and does not own chart-setting mutations. The device-color
button uses its intrinsic width there rather than the full-width mobile table-action treatment. Color
preferences and line patterns are independent: either can change without resetting the other.
With patterns off, charts retain solid lines, normal widths/overlay opacity, and dot
legends. ECharts merge updates explicitly reset line types to solid when patterns are removed. With it on,
full event order assigns solid, dashed, dotted, and dash-dot patterns, repeating after four activities;
filtering activities or missing metrics does not shift a remaining activity's pattern. The same patterns appear in
primary/overlay lines and accessible legend samples. Enabling patterns leaves primary and overlay stroke widths
unchanged, including configured widths below 2px; legend samples match the rendered widths. Patterned overlays and
legends keep full opacity. The overlay metric is identified by its legend and tooltip labels. Comparison charts suppress zone and altitude-grade coloring to
retain device identity. Normal activity charts retain metric and zone coloring. Saved preferences are observed by
the chart; theme changes also refresh presentation when only timeline markers need rebuilding. Rendered series and
timeline-marker colors blend toward theme foreground when necessary to meet 3.5:1 contrast against conservative
light/dark surface colors before marker opacity is applied, leaving stored hex values unchanged. Dark-map
brightening preserves achromatic black/gray rather than adding red saturation. Palette provenance:
https://jfly.uni-koeln.de/color/index.html#pallet. Simulation and contrast checks do not replace user testing on actual
benchmark charts, particularly overlapping lines and map backgrounds.

### Saved comparison R–R statistics

The Compare Files / Saved comparisons table places one **R–R & HRV** column after HR. Per-recording lines follow the
same activity order as Devices, distance and elevation, displaying canonical saved RMSSD, **Stats available** when only
other valid R–R metrics exist, or a dash when loaded stats are unavailable. One Material button opens the full set of
saved catalog metrics grouped by eligible recording, preserving device identity and colors without grading HRV magnitude.
The dialog links to Event Details; charts are opened there with **Show charts**. Table cells use a minimum 44px target
and retain the existing horizontal scroll owner; the dialog wraps labels and keeps its standard scrollable content/actions.

This display reuses the existing page-limited, cache-first activity hydration (`preferCache: true`, `warmServer: false`).
It adds no reads, writes, stream inspection, parsing, workers, backend fields or indexes. Metadata-only drafts retain
their existing skipped hydration and show **Not loaded**, including after an unsuccessful/empty activity load. This state
is deliberately distinct from a loaded recording with no saved HRV. Additional metric formatting happens only when the
dialog opens. Help describes the data boundary; there is no MCP contract or consent change.

### Event R–R summaries and plots

All Event Details pages with valid saved R–R metrics expose a separate **R–R & HRV** summary category (`rr`),
immediately before Device, preserving category IDs for remembered selections. It is not part of Device or Physiological. The existing metric-card renderer
shows up to seven primary statistics with short contextual labels, matching the other summary tabs without extra
headings, recording captions or explanatory paragraphs. The shared plain disclosure passes its existing **Show/Hide details**
control to an overview template, placing it in the metric renderer's grid/chip suffix beside the readings, with no footer row.
Expanded details remain below that overview. The same control keeps its state, ARIA target and single haptic owner.
If only secondary statistics exist, they appear immediately. Missing/invalid values are omitted
and recorded zero remains zero. `rr-metrics.ts` owns the common catalog; values and units remain Sports Lib's.
Each selected activity is inspected separately; parent-event and multisport aggregates are never used for R–R.
Multisport activities offer a local Recording selector. Merged benchmarks use the same reference picker and signed
device rows as the other categories, with secondary R–R metrics inside the disclosure. Initialization and unchanged selections stay silent; accepted source
and category changes and the shared disclosure own one selection haptic. This summary does not inspect streams,
start a worker, fetch originals, reparse, persist statistics or add backend reads. MCP metric projections, consent,
catalog discovery and query/index contracts are unchanged; this is presentation of already-adopted saved metrics.

`BenchmarkReportComponent` includes the seven primary R–R metrics as a
reference/test table, using the exact report participant IDs and the common canonical formatter. It omits all-missing
rows, preserves one-sided and zero values, and includes available artifact counts, pair rates and DFA ranges. Neutral
absolute/percentage differences require valid values in both recordings. Symmetric percentages use the mean absolute
magnitudes, so opposite-signed DFA values cannot cancel the denominator. These whole-recording summaries are not
trimmed to the aligned benchmark overlap. R–R metrics are excluded from stat-difference chips and the hardware
agreement grade. Stale reports, unresolved or ambiguous participant links and missing activities do not show current
R–R values. The section is inside the existing share/image export frame and supports native scrolling on phones.
Image exports hide the screen-only horizontal-scrolling hint, including when generated from a phone viewport.
It reads no streams, starts no worker and changes no saved report schema, Firestore query/index or MCP contract.

The shared public reviewer showcase also includes an R–R/HRV row on Home and the comparison feature page. A fixed,
approved excerpt contains only the first 90 seconds of relative beat times, intervals and version-one classification flags
from one recorded source. Its three verified full-recording summaries remain separate from excerpt data. There are no account,
event, device, calendar-time or location fields. The sample is independent of the existing multi-device HR/altitude examples.
Use the shared R–R option builder and viewport-deferred ECharts host; the public preview does not parse originals, run analysis
workers, query accounts or add input listeners. Keep its numeric example under `data-nosnippet`, with capability copy in ordinary
prerendered HTML outside that boundary. The phone layout stacks the plot and a wrapping two-column metric table without horizontal
scrolling. Chart initialization/drawing failures retain the summary table and show a short fallback over the chart's
reserved space. Keep its host measurable and observable (visibility/ARIA hiding, never `display: none`) so a later theme
refresh can recover. Pass the same concise description to the HTML host and ECharts ARIA option; do not replace the
excerpt/full-recording context with an automatically generated list of coordinates.

`EventPerformanceChartsComponent` keeps its available **Intensity**, **Power Curve**, **Durability** and
**Cadence vs Power** choices visible in a native Material tab navigation bar beside an expand/collapse icon button
with **Show charts/Hide charts** tooltips and a complete accessible name. Hiding unmounts only the plot children;
the navigation stays mounted and retains its active chart. Selecting
a collapsed tab opens that chart and saves Show with one accepted-action haptic. Selecting another already visible
chart produces one selection haptic without a preference write; selecting the current visible tab is silent.
Phones retain full tab names and Material's pagination, keyboard focus and associated tab panel instead of replacing
names with icons or joining them into a long heading. At widths below 360px, decorative tab icons yield space to the
full names. A single available chart keeps its own title beside the expand/collapse button.
`chartSettings.showPerformanceCharts` is an optional account preference: only explicit `false`
collapses the section, preserving the visible default for existing accounts. The signed-in viewer owns this preference,
including while viewing another owner's shared activity; anonymous viewers use transient local state and never write
owner settings. The existing chart-settings writer saves only this field and checks the expected viewer ID. Accepted
changes own one selection haptic, pending saves disable repeat clicks and show progress, failures restore the saved
state with an error notice, and stale completions after account changes are ignored. Hydration stays silent.
Collapsed content retains its `aria-controls` target but unmounts the chart children and missing-output notice. Showing
charts restores the active performance tab. Dive Profile, R–R & HRV, ordinary charts, the map and Training impact keep
their independent behavior. This changes presentation only, without metric calculations, activity writes or MCP impact.

`BenchmarkRRComponent` is shared by ordinary workouts, explicit multisport merges and benchmarks. Event Details
mounts it after the performance/dive charts only when a selected activity has valid saved R–R statistics or an original
IBI stream with usable timing metadata. The panel independently filters to those same eligible recordings; no-data
selections leave no empty section or host in the summary stack. It follows selected activities and full-event device
color assignments, preserving each multisport leg's original timing without combining its statistics with other legs.
It does not change Training impact, benchmark reports, alignment or accuracy grades, persistence, or MCP contracts.
The panel starts collapsed as a compact section-header row. The surface-free **Show/Hide charts** Material button
owns one selection haptic and a stable `aria-controls` target; collapsed content neither materializes beats nor starts a worker.
Expanding opens charts directly. A compact top legend uses the ordinary chart typography and shows each plotted source's
seven available primary saved statistics, with quality details in tooltips. At phone widths the source names and metric
pairs wrap inside the panel, keeping all available values visible without a sideways gesture. The artifact/pair key takes
its own row below the chart heading. Wider layouts retain a bounded horizontal legend with native scrolling and
keyboard access. Values and units use Sports Lib classes through
the shared unit-aware resolver. Missing saved values remain unavailable, never zero, combined totals or worker-generated replacements.
**Show/Hide statistics** reveals the full table and its 20-metric selector. The table follows the local recording selection,
keeps metric labels sticky, and provides a phone scrolling hint.
The multi-select **Recordings** picker includes only selected event recordings with original R–R intervals or valid saved
R–R/HRV statistics, defaulting to all eligible sources and preserving IDs (or full-event positions
for unsaved/duplicate IDs), colours and distinct full-event-order line patterns. It overlays two or more original R–R and DFA
series on shared axes. Beat and window times retain each recording's start offset relative to the earliest plotted source;
no resampling, concatenation or per-device zero alignment is introduced. Markers and tooltip series names retain source identity.
If the parent event selection removes every locally chosen source, the remaining event sources become selected. A deliberate
local clear stays empty, with the picker still available even for one remaining source. Chart legends omit sources without
usable analyzed intervals, including saved-summary-only recordings and failed/empty analyses. Their valid saved values remain
available in the statistics table, and failed analyses keep their named retry message. Filtering never renumbers full-event
line styles, alters the parent activity selection or hides devices from other event charts.
Same-event metadata refreshes preserve disclosure and local recording choices. A different event ID resets both;
unsaved events use object identity. Analysis caches are still invalidated when event/activity inputs refresh.

Charts are lazy: expansion analyzes already-loaded original `IBIStream` sources sequentially in a component-scoped module worker.
The collapsed panel inspects eligibility only; it does not expand or copy beat arrays. Each activity is analyzed independently;
completed analyses are cached only in component memory and reused across local source changes and collapse/reopen. Input changes
invalidate that cache. A source failure leaves successful plots and all saved summaries available; Retry reruns only failed sources.
Collapsing cancels pending work, disconnects/disposes both hosts and fences late results. Unreadable timing is handled inside
its source request, leaving other recordings usable.
Eligibility and analysis ignore any stream display filter and preserve the original unsmoothed intervals.
Regular one-second `Stream` data is ineligible. Original elapsed beat times and invalid-observation barriers are preserved.
The worker calls Sports Lib's `analyzeRRIntervals`; QS does not implement another artifact or DFA algorithm.
Sports Lib 23.5.0 has no analysis-only public entry, and its root barrel emits unused parser chunks in a separate
worker build. The worker therefore imports the pinned pure ESM implementation directly. The compiled-worker test
checks parity with the public API, a single small output and absence of parser/Angular/Firebase runtime. Review this
path on library upgrades and replace it with a public analysis-only entry when available; do not copy the algorithm.
Analysis stays in memory, with cancellation on source/input changes and teardown, a 30-second timeout, and stale-result
fences for both calculation and chart initialization. Worker failures keep saved summaries available and offer Retry.
Chart rendering failures dispose both hosts, including a partially initialized partner, before offering Retry.
This panel introduces no Firestore query, write, index, reparse, original-file fetch or server endpoint.

The local **Time series / Poincaré** Material toggle defaults to Time series. Poincaré lazily replaces the two time hosts
with one unconnected scatter host using the same cached source analyses, source selection, unit preferences, theme and
shared mobile tooltip/haptic handling. Switching views preserves timeline zoom; changing source/event or closing the
panel retains the existing disposal/cancellation policy. Failed or stale scatter initialization is fenced and disposed,
and the existing Retry path reuses successful analyses. Saved-only sources stay in statistics, outside the plots.

The scatter host fills phone width and centres on desktop at up to 816 CSS pixels (720 pixels of plotting area).
Its square geometry and identical axis bounds preserve interval-pair shape. The plot-only native fullscreen control
is offered through `BrowserCompatibilityService` only when both entry and exit APIs are available and policy permits
them, including the WebKit-prefixed API. Fullscreen keeps source identities, the flagged filter and point inspector
accessible, sizes the same shared chart host to available height, and retains the cached analysis. Native exit events
restore layout silently; pending requests are deduplicated, failures leave the chart usable, and a late entry for a
removed plot is exited. Short viewports use native scrolling to keep controls reachable.

`benchmark-rr-poincare.helper.ts` pairs original adjacent analyzed observations within a source segment before applying
quality filters. Invalid/nonpositive intervals, invalid time and non-increasing time break pairing. A point is artifact-flagged
when either member has an artifact classification; otherwise either suspected-ectopic classification gives a ring.
Removing flagged points never creates a new neighbouring pair. Each source preserves its full-event symbol assignment
(circle, square, triangle, diamond) and device color. A two-pass scan bounds allocations/rendering to 4,000 points per
category per recording, sampling ranks across the complete domain with first/last retention. Counts include all eligible
pairs; axis extents include all pairs before filtering/sampling so rare extremes remain within the plot. Axes use equal
canonical interval bounds and a square plot region. This is interval-pair geometry, not another classifier, an SD1/SD2
implementation or a new persisted metric. Native ECharts point tooltips escape source labels. The keyboard/touch **Next
flagged pair** action inspects displayed flagged points; its interval/time values use the shared canonical formatter.
The adjacent-pair count is deliberately distinct from Sports Lib's suspected ectopic-pair count.

MCP impact: this browser-only plot exposes no new MCP field, numeric class, parser/persistence change, grant or query.
Raw beats/classifications remain outside the existing MCP surface. No original-file fetch, Firestore read/write/index,
backend computation, reparse or Training change is introduced.

The two time-series ECharts hosts share native zoom/hover with matching zoom IDs (including the DFA host's hidden slider).
Reset uses the shared sync-source suppression so the button owns its single haptic response. Chart gestures use the
shared ECharts feedback helper. Shared host lifecycle, theme/contrast, tooltip and resize helpers remain authoritative.
Flag exclusion masks plot values only; null windows and recording segment boundaries stay gaps. Native LTTB is disabled
because it can join unrelated points around null barriers. Dense artifact/pair markers are capped at 4,000 per kind per recording by
sampling the complete time domain, with a visible notice; recorded summary counts remain complete. Zoom and exclusion
never recalculate persisted statistics. DFA guides at 0.75 and 0.50 carry no automatic intensity or medical conclusion.
Axis ticks stay compact; hover timing retains canonical seconds. Tooltip metric values use
strict numeric validation, preserving a missing value instead of coercing it to zero.

MCP impact review: browser-only benchmark presentation, with no version/parser/persistence or wire-contract change.
The existing canonical numeric metric catalog and consent stay unchanged; benchmark events remain excluded from that
catalog's activity history. Raw beats, classifications, detailed windows and device labels are not added to MCP.
The existing R–R numeric adoption boundary is documented in `docs/mcp-server.md`.

## Native scrollbars

Web browsers and Android WebView draw the scrollbars for pages, tables, dialogs, bottom sheets, menus and other
scrolling surfaces. The platform controls indicator appearance and visibility, including user and high-contrast settings.
The app keeps the intended content regions bounded and its existing scrollbar-free navigation rails scrollable.

For changes, run `src/styles/scrollbars.spec.ts` and the affected component suites, then a production build. Check
scrolling and reachable actions in light and dark themes at phone and desktop widths. Include vertical page and
panel scrolling, horizontal tables, keyboard access, and touch on Android. Use an overflowing surface to measure
the gutter and verify the indicator behavior.

Shared `qs-menu-panel` menus keep the Material panel itself as their single scroll owner, bounded by the dynamic
viewport minus 16px; CDK owns placement relative to the trigger. The inner menu content keeps its natural height; it must not inherit a
height limit or become another scroller. Form and tile menu minimum widths stay inside narrow viewports too.
This covers action, configuration, map-layer, chart-overlay, source and range menus without per-menu observers or
touch handlers. Event chart options use submenus for Line continuity and X axis, retaining their current choices
in the main menu. Visible charts uses the same panel scrolling instead of adding a nested list scroller.
Dashboard tile menus no longer inject a temporary global `overflow: visible` style on opening. Material owns
overlay layout throughout; the menu-open event owns one selection feedback and restores normal focus return.
Submenu choices must be `mat-menu-item` controls in the same view as their `mat-menu`. Wrapping them in a child
component hides them from Material's content query, breaking initial focus and arrow-key navigation.

## Dashboard activity query sharing

`SummariesComponent` owns a shared activity-query stream for each event owner and tile date window. Duration
windows use one clock anchor during synchronization; a latest-window stream retains its first anchor while it
has consumers. Matching charts and event maps share the listener, event hydration and merge exclusion. Sport
filters remain per tile in the view-model builder. Historical windows remain separate from the latest window.

Streams use reference-counted replay: removing the final consumer stops the SDK listener, and unused query
entries are removed. Synchronization releases all departing consumers before starting replacements, so a
window without remaining consumers gets a fresh clock anchor regardless of tile order. Dashboard destruction
and event-owner changes clear the streams, values and transient navigation anchors. Tile reorder remaps
consumers with their existing source keys without restarting reads. The next synchronization can then detect
calendar windows that changed across a date boundary and replace the old shared listener. A startup failure is
shared across matching tiles within one synchronization;
failed streams may reconnect on the next synchronization. The activity table, route previews and derived-metric
readers retain their independent query lifecycles.

## Firestore Angular boundary

`app/firebase/firestore.ts` runs the provider factory, live-listener registration/teardown and the exported
one-shot document/query/count reads outside Angular's zone. Firestore transport and IndexedDB callbacks otherwise
inherit Angular task tracking, which becomes expensive for large cached histories. The SDK offers no Angular
scheduling integration, so this boundary lives in the existing adapter rather than individual consumers.

Snapshot, error and observer-completion callbacks enter Angular at the application boundary; `collectionData`
and `docData` still filter cache/pending snapshots before entering when `waitForServer` is requested. One-shot
reads preserve the original promises and error objects, and caller continuations retain their own zone context.
The provider's zone registry covers reads started outside an injection context; without a zone, reads execute
directly. Access rules, persistence settings and write APIs are unchanged. Regression coverage belongs in
`firestore.spec.ts` and the dashboard subscription tests. These scheduling changes add no product settings or
MCP/Training planning contracts and require no app-help changes.

## Firestore HTTP error responses

The Firebase adapter installs `firestore-http-response-guard.ts` before browser RPCs run. The full SDK's XHR
callback calls `getResponseJson()` on HTTP error responses without catching JSON parse failures. An empty or
HTML gateway response can therefore escape the callback and leave the request promise pending, bypassing
application error handling. This is separate from activity-file parsing and persisted-profile recovery.

The temporary guard uses the SDK's exported `XhrIo` parser and only intercepts `SyntaxError` for HTTP errors
with a status from 400 through 599. It returns an absent backend error object so the SDK takes its existing
`unknown` / `Server responded with status ...` rejection path. Valid successful responses and structured
backend errors, including permission errors, retain their original parsing and codes. Invalid successful
responses and other exceptions remain visible. The guard adds no requests, retries, response-body logging,
or Firestore writes; a later user/application retry can make a fresh request after a failure settles.

Keep the direct `@firebase/webchannel-wrapper` dependency aligned with the full SDK's transport version.
The frontend baseline is Firebase 12.19.0 (`@firebase/firestore` 4.17.2) with WebChannel 1.0.7, Angular framework
20.3.35 and CLI/build/SSR tooling 20.3.42 on Node 22. Keep the root Firebase override aligned with the direct
dependency and verify that the installed tree has a single WebChannel instance before running the browser transport
regression. Retain the HTTP guard and account/cache recovery paths when upgrading; passing the guarded tests alone
does not establish that upstream handles malformed HTTP responses without it. Material/CDK remain on 20.2.14.
After integrating develop's Sports Lib 23.12.0 and dated Training calibration changes, the upgraded production output
measured 15.05 MB of total scripts, above develop's 14.88 MB cap. That integration established a matching 15.10 MB
beta/production total-script error cap; the 1474 kB startup cap and 13000 kB warning stayed unchanged.
The optimized browser graph contains the browser Firestore entry, with no Firestore Node or gRPC implementation.
That build's production Home plus its deferred signal preview measured 3104.5 KiB, setting its combined static-graph
cap to 3120 KiB (previously 3050 KiB). The preview itself added 181.4 KiB and retained its separate 192 KiB limit. All public dependency
exclusions remain in force; these are dependency-update size allowances, not runtime performance measurements.

Later feature merges exceeded the 15.10 MB total-script cap. At develop `37eee959b`, fresh beta and production builds
measure 15.13 MB, so both release configurations now use a 15.20 MB total-script error cap. The initial bundle measures
1.42 MB; its 1474 kB cap and all warning thresholds remain unchanged. Production Home plus its deferred signal preview
measures 3118.9 KiB within the existing 3120 KiB combined limit; the preview adds 177.7 KiB within its existing 192 KiB
limit. Both builds verify 601 service-worker assets, and production verifies all 41 prerendered pages and public
dependency exclusions. These are compiled-output measurements, not runtime performance claims.

After structured Web Push removal diagnostics enabled Sentry browser logs, production output at develop
`3fb1f155e` measures 3123.3 KiB for Home plus its signal preview, exceeding the 3120 KiB combined cap. The
combined cap is now 3150 KiB. The preview's separate 192 KiB limit, 1474 kB initial-bundle limit, 15.20 MB
total-script limit and public dependency exclusions remain unchanged. This allowance covers measured startup
code growth; it does not change what the browser loads or claim a runtime speed improvement.

The DOM regression spec exercises the actual browser SDK through synthetic XHR responses, including empty
and HTML 504s, truncated error JSON, successful filtered counts, permission failures, and subsequent recovery.
Run it when upgrading Firebase; remove the guard once upstream rejects malformed HTTP responses itself.
Backend queue and Cloud Monitoring coverage are unchanged because no provider, worker, queue, schedule,
or server-side lifecycle changes. Existing application error handlers now receive the rejected promise.

Calendar activity, planned-workout and workout-completion subscription failures emit `Calendar data read failed`
through `LoggerService` to the console and Sentry. Sentry groups reports by read source and allowlisted error name/code;
filter with `calendarReadSource`, `calendarView`, `calendarRouteMode`, `calendarErrorName` or `calendarErrorCode`.
The diagnostic fields include whether the reader is bounded, elapsed milliseconds since starting the read and
`navigator.onLine` (a browser connectivity hint, not proof that Firestore is reachable). Error names and Firestore
codes use fixed allowlists; the added fields exclude raw errors/messages/stacks, query dates, owner identifiers,
record identifiers and activity/workout contents. Sentry retains the application's existing session context.
Each failed subscription reports once; successful reads, cancelled reads and a restore-in-progress state are silent.
Error displays and user-triggered retries retain their existing behavior. This is app diagnostics only, with no
change to Training planning semantics or MCP read/write contracts, scopes, projections or bundled workflows.

## Callable freshness-check recovery

Daily-workout suggestion failures reuse the existing report with a fixed local failure-stage label supplied by
`AppFunctionsService`. The diagnostic callback is never serialized to the callable and cannot change its result,
retry budget or cancellation checks. SDK transport and server errors can share a code; use the existing request
breadcrumbs for that distinction rather than claiming a missing HTTP status proves a backend error.

Activity-comparison quota rejection (`EventMergeError.LIMIT_REACHED`) is an INFO outcome with fixed labels.
Other merge failures retain exception reporting. Both preserve the existing selection, message and haptic feedback,
even if diagnostic reporting fails.

`AppFunctionsService` retries only `ensureDerivedMetrics` after SDK `internal`, `unavailable` or
`deadline-exceeded` failures, accepting both prefixed and unprefixed codes. A lost browser response does not prove
the server failed; the existing freshness probe/coordinator coalesces already queued work, so replaying this check
is safe. Other callable actions retain their existing retry behavior.

There are at most two transport retries, delayed by one and two seconds. That budget is shared across the existing
single App Check verification retry, rather than restarting after a token refresh. Authentication, permission,
validation, quota and unclassified errors do not trigger transport retries. Capture the Firebase Auth user object
before asynchronous work and recheck it before each dispatch, alongside the caller's existing cancellation guard.
Sign-out, an account switch or a new sign-in to the same account stops an older request; tokens and user identifiers
are not added to requests or telemetry. A recovered check is silent; exhausted recovery preserves the final rejection
for existing retry notifications and redacted diagnostics. Background retries produce no haptic feedback.

This is frontend callable transport recovery only. It changes no metric calculations, stored values, Firestore
listener policies, Training planning/provider actions, backend queue lifecycle or MCP contracts. Verification covers
backoff timing, bounded attempts, combined App Check recovery, account/view cancellation, permanent failures,
non-replay of other actions and existing diagnostics, plus derived-metric/dashboard consumer tests.

## Account profile recovery

Private startup loading has a 15-second UI deadline independent of Firebase Auth's first callback and account
profile loading. If the merged user stream has not emitted, the shell replaces the rolling metrics with a
Material **Reload page** recovery action. An early stream error/completion uses the same recovery screen.
Public startup content remains visible and is not replaced by this private loading deadline. A late user result
clears recovery and opens the normal shell; no synthetic signed-out identity or authenticated content is produced
to unblock a pending read. Destruction and successful startup cancel the deadline.

Credential and profile deadlines are independent: Auth token retrieval has ten seconds, browser verification retains
its own fifteen seconds, and only then does the ten-second initial profile-listener window begin. Concurrent browser
verification consumers share one pending request; a forced refresh never borrows an older ordinary request. Resolved
tokens are not cached by this sharing layer. Verification expiry is `appCheck/token-timeout`, not a generic Firestore
timeout, and requires explicit reload rather than repeating a stalled verification automatically.

If the initial listener does not deliver a complete profile while a server document is still pending, one independent
Firestore Lite verification uses the existing Auth, App Check, merge and account-generation fences. It adds at most
four document reads for that exceptional attempt. A successful fallback can open the shell while the original live
listener remains subscribed for updates. A listener result supersedes an in-flight fallback, even if both are missing;
the old independent request is invalidated before any newer missing snapshot is verified. The fallback's already
verified result is not verified a second time. Explicit listener errors retain normal error handling instead of
triggering this timeout fallback. If all documents already arrived, a stalled settings merge is diagnosed separately
and does not cause redundant server reads. If both readers time out, `account/profile-read-timeout` stops automatic
retries and exposes the existing **Retry** action without signing out, clearing persistence or changing account data.

`Account startup stage failed` records the fixed Auth-token, browser-verification, profile-listener, settings-merge,
independent-verification or claim-merge stage. It includes bounded stage/overall timings and pending document kinds
(`user`, `legal`, `system`, `settings`), never their paths, contents or credentials. Unknown error codes are normalized.
The existing shell-stall report includes the same snapshot, and `Account startup recovered` records later successful
account loading. Failures are deduplicated per stage/Auth generation, with at most eight new stage/recovery reports
per page; telemetry failure cannot change the account outcome. Existing Sentry account association is unchanged.
Service destruction cancels profile streams, fallback deadlines and claim retries; late independent results cannot
publish or restart this work after teardown.

The shell reports **App startup stalled** once per blocked startup through the existing Sentry logger, using
fixed reason/profile/stage tags and the bounded startup snapshot above, without account identifiers, tokens, URLs
or profile contents in the added context. Reporting failure cannot block recovery. Reload requires an explicit click and one selection haptic;
the action displays **Reloading…** and is disabled while navigation is pending. A five-second UI fallback allows
another click if navigation was cancelled. Teardown and late startup success cancel that fallback. Recovery never
signs out, clears browser persistence or writes account data.

Each claim-merge attempt, including any token refresh inside it, has the existing ten-second profile deadline
and bounded transient retry budget. Timed-out promises cannot publish late results. Exhaustion enters the existing
profile-error state, allowing the login recovery panel to offer **Retry** with the current session. Generation and
account-change fences remain authoritative, including intentionally suspended stale reads. This closes an observed
infinite-loading path; the exact cached-state trigger of the original mobile incident was not captured in Sentry.

Firebase Auth identity and account-profile availability are separate states. Authenticated profile reads wait for
server snapshots; permission and transient App Check network/server failures refresh both credentials with bounded
retry/backoff. For App Check `initial-throttle`/`throttled` with HTTP 408/429/5xx, a validated remaining SDK wait of
at most ten seconds may use that same retry budget. The delay is at least the SDK duration plus one second to cover
its rounding, as well as the normal retry backoff. Recovering states retain the safe failure details for correct UI
guidance. Rejected HTTP 403/404 checks, unknown/long SDK waits, other direct exchange 4xx rejections,
reCAPTCHA failures and configuration failures stop automatic profile retries immediately. A forced refresh cannot
clear the SDK's cooldown. The recovery panel explains browser verification separately and offers **Reload page**
for these failures, with regular-window, trusted-network and script-blocking checks. Reloading starts a new check
but does not guarantee acceptance. It never signs out, clears storage or writes account data; transient network
failures and ordinary profile errors retain **Retry**. A requested page reload shows **Reloading…** and prevents
repeated clicks/duplicate haptics. A five-second UI-only fallback re-enables the action if navigation was cancelled;
it never requests a token or reloads automatically, and component destruction cancels it.
The recovery panel on `/login` explains that the user is still signed in. Its Retry action restarts the profile stream
and refreshes credentials without signing out, clearing persistence, or writing account data. Actual Auth sign-out or
an account switch cancels the old profile load and ends its recovery attempt.

The full Firestore SDK can return an incorrect persisted `NoDocument` result even through `getDocFromServer()`.
Before publishing a profile with missing required agreements or onboarding history (including a wholly missing profile),
`UserProfileVerificationService` checks the four profile documents through a lazily loaded Firestore Lite client.
The completeness check covers the onboarding guard's required policies plus completed onboarding, subscription
history, or existing paid/admin/grace-period access. This also protects free accounts when only the root document
appears missing and the legal document still exists. Server-confirmed unfinished setup continues to onboarding.
That client uses the same Firebase app's Auth and App Check providers, but does not use the watch/persistence cache.
Both readers share the same profile merge function. Failures remain recovery states; only verified missing data may
produce a new onboarding profile. Generation checks prevent an older asynchronous claim merge from reopening the
profile gate or continuing token retries during verification or a profile retry.

Complete profile snapshots add no Firestore reads. Incomplete snapshots require at most four additional document
reads per verification attempt; concurrent checks for the same snapshot and Auth session share one bounded request,
and identical listener snapshots do not repeat verification. Changed snapshots, a complete listener result, or a
restarted profile load invalidate the old shared result. Transient failures use the existing bounded retry budget.
Firestore Lite's fetch-rejection signatures (`FirebaseError`, code `unknown`, exact message
`Request failed with error: undefined`, or the same prefix with `Failed to fetch`, `Load failed`, or
`NetworkError when attempting to fetch resource.`) are normalized to `unavailable` only where `getDoc` rejects.
Firebase 12.19 preserves those browser messages instead of losing them as `undefined`; the real SDK regression
checks every listed browser message with a rejecting fetch stub and no network requests. The original
error remains its cause. This uses the existing four retries with backoff and the same account/session fences;
it adds no nested retry budget. Other unknown errors, settings imports/merges and permanent read failures retain
their original classification. Exhaustion exposes the existing manual **Retry** without publishing missing data.
The fallback does not clear or repair the broader SDK cache. An already completed account that recovers while on `/onboarding` leaves that route
without rewriting its completion flag or repeating completion analytics. The recovery behaviour applies to local,
beta, and production builds; only the App Check debug provider is development-specific.

Sentry's existing `beforeBreadcrumb` hook inspects already emitted console warnings. App Check initialization
subscribes to sanitized initial rejections before starting verification, and registers the public `onTokenChanged`
error observer before downstream Auth/Firestore consumers. The hook accepts only the SDK console prefix and the
warning's exact initial-throttle grammar; unrelated logs and arbitrary arguments are ignored without formatting.
This also captures initial refresh rejections when the SDK retains a still-valid cached token and its public token
observer omits the error. No global Firebase user log handler is installed: that API formats even disabled debug
payloads before filtering, which can add work to unrelated Firestore/Auth operations. Console logging and SDK log
levels stay unchanged. `AppCheckReadinessService` also reports explicit token-request failures and invalidates memoized readiness
after a background failure. The single `App Check verification failed` Sentry message uses fixed phase/code labels,
a bounded HTTP status, a validated SDK retry duration (up to one day), source, online hint and document visibility.
Its custom diagnostic fields never copy raw error messages/stacks, SDK custom data, response bodies, URLs,
identifiers or tokens. Useful existing Sentry identity and navigation context is retained through the targeted
sanitizer described below. An initial rejection and its subsequent cooldown share one report until a usable
fresh token arrives; repeated notifications of the same cached token do not reset deduplication. Token comparison
is memory-only. An already active cooldown is labelled honestly when the original rejection was unavailable. These
diagnostics do not expose a reCAPTCHA score or prove why a particular user was rejected. If Firebase changes its
warning grammar, the strict log parser ignores it; observer/request diagnostics still report the available failure.

For an ordinary token request that fails specifically with `appCheck/recaptcha-error`, readiness can wait for the
SDK's next valid `onTokenChanged` result within the remainder of its original 15-second deadline. This avoids
turning a transient challenge failure into a permanent profile-loading failure when the existing SDK refresh
recovers shortly afterwards. The fallback makes no additional token request. It never applies to forced refresh,
and a subsequent rejection or cooldown fails immediately. The observer is removed on success, failure or timeout;
an original request rejecting after its deadline cannot attach a late observer. Other failure classifications,
App Check enforcement and the SDK's attestation/cooldown policy remain unchanged.

A shell startup warning with `profile_state=initializing`, no active profile stage and `startup_stage=auth-state`
means Auth has not finished restoring; it does not prove that App Check caused the stall. A 403 attestation
rejection and a script-level reCAPTCHA error are different diagnoses. Check the existing build tags, Auth/profile
stage and token/operation outcomes before attributing a login failure or changing provider configuration.

Private startup uses the same branded screen before and after Angular bootstraps. The wordmark appears immediately.
The web screen reserves space for the mountain mark and requests the shared Android artwork as a CSS background
only when a startup screen is rendered. Image loading is independent of the existing account and route deadlines.
After 400 ms on a pending screen, a decorative four-metric grid appears. Its CSS animation respects reduced motion.
The grid lives outside the Angular root so replacing one pending screen with another preserves visibility and timing.
The shell reveals the destination after the first account result and successful navigation. New routes appear in
normal layout flow at their final position. During in-app navigation, a progress bar appears after 200 ms while the
outgoing page stays visible and interactive. The bar is suppressed during the branded startup screen. Dashboard loads
its live activity summaries after activation. Signed-in activity and route detail pages show the available Firestore
summary before hydrating the source file for the map and charts. Retry source failures inside the detail page. Public
activity and comparison links use their existing resolver and error handling.

Public routes render their content while the browser restores the session. Use `SessionPresentationService`
for account controls. The static document and first render start in `checking`. Show guest actions only after
`AppUserService.profileReadState()` reports `signed-out`. A missing profile value alone can mean a read is
pending or failed. Account controls require a ready profile with a matching UID. Compare keeps its public
instructions and sample available during startup and opens the saved tab directly without an auth resolver.
An actionable profile failure or 15 seconds of waiting exposes a manual retry for the current page. A late
result still updates the UI. The service does not grant access or replace route guards.

On the web, the shell stores `qsReturningUser=1` in local storage after a confirmed profile and clears it
only when Firebase Auth confirms sign-out. A profile or claims read failure reveals the page and preserves
the hint for the next visit. This flag controls presentation only. On a direct visit to `/` without a query or fragment,
`theme-init.js` can show the same branded screen outside the prerendered Angular root before first paint.
The screen stays through the existing homepage redirect until navigation finishes. A missing profile, startup
error or independent three-second timeout reveals the page. A late successful profile still redirects normally.
First visits and browsers without the flag keep the immediate public homepage. When the browser denies access
to local storage, the app uses in-memory storage for that page and follows the system theme until a user
preference is available. Startup must also tolerate a storage object that rejects individual reads or writes.

The Material drawer content is the workspace scroll owner. Capture its offset before navigation and restore it by
browser history entry on Back and Forward. Activities, Dashboard and Routes restore their transient list controls
before applying the saved offset. These snapshots are memory-only and cleared on account change. Angular continues
to manage window scroll. Calendar day-sheet history uses its existing dedicated restoration.
Startup route failures report the `route-navigation` stage and offer **Try again**, which retries the original destination.
The browser's performance timeline records local `qs-startup:account-ready` and `qs-startup:ready` marks.
The Android beta adds device-check and session-ready marks to distinguish native verification from account and route work.

An inline-page `Dk`/`Fk` stack-overflow pattern can originate in Chrome's injected Google translation library.
The `TE_20261118` library served through Google's [Translate Element loader](https://translate.googleapis.com/translate_a/element.js)
contains both mutually calling functions at line 236. Attribute against the actual library and stack coordinates;
an inline page filename alone does not identify an application recursion. Ordinary Chromium/mobile emulation does
not exercise native iPhone Chrome translation. Keep such errors visible until attribution and the trigger are established.

App Check failure events also record `appCheckAuthState`: `restoring` until the existing Auth subscription first
resolves, then `signed-in` or `signed-out`. This includes startup before that subscription has initialized; it is
not a claim that an unidentified visitor is signed out or automated. No additional Auth subscription or credential
request is introduced. Each resolved Auth notification advances an in-memory generation. Operation completions
from an earlier generation are ignored, and pending operation recovery state is cleared when Auth changes.

`App Check verification outcome` distinguishes three observations: `token-available` when the existing token
observer reports a different nonempty token after a failure; `operation-blocked` when profile loading or a callable
finally fails with explicit App Check evidence; and `operation-succeeded` when a previously blocked profile loads
authoritatively or the same callable subsequently succeeds in the same Auth generation. Recovery requires an
operation started after the latest tracked blocked failure; older or already in-flight requests cannot clear it.
Operation ordering is local and never enters telemetry or request data. Token availability alone
does not prove application recovery or that the server minted a fresh token. `tokenChanged` is null if there was
no earlier token to compare. Repeated notifications of the same cached token do not report recovery.

Outcome fields use fixed operation/auth/code labels, elapsed time capped at one day, and notification counts capped
at 1000. Notifications can duplicate a single failed verification across observer, console and request sources;
they are not unique users or exact verification-attempt counts. Repeated final failures of the tracked operation
are deduplicated and included in its eventual success count. At most one blocked profile and one blocked callable
are tracked in memory. Each outcome/category is reported once per Auth generation, with at most **five additional
outcome messages per page**, including across account changes. The budget does not reset on Auth changes and does
not suppress the existing deduplicated failure reports. Local recovery tracking continues when telemetry is suppressed.
Callable names are used only for local matching and never copied into the custom diagnostic fields. Generic permission, internal and index errors are
not attributed to App Check. Diagnostic failures cannot replace application results or modify the retry budget.

The `appCheckBeforeSend` callback sanitizes the complete outgoing event for the two fixed App Check diagnostic
messages. It deliberately keeps the existing UID/email, release/environment, trace IDs, browser user agent and page
paths, including path identifiers useful for investigation. It strips URL query strings, fragments and userinfo;
request bodies, cookies and credential headers; arbitrary tags, contexts, extras and raw errors; and event attachments.
Navigation/request breadcrumbs retain paths, methods, statuses, timestamps and levels. Console/click breadcrumbs
retain their category, timestamp and level without arbitrary text, arguments or selectors; other categories are omitted.
The shared Sentry scope is not changed. Other Sentry events keep their existing behavior and are not covered by this
App Check-specific sanitizer. SDK tests inspect the final envelope with an in-memory transport, including inherited
scope data and attachments, while verifying that a subsequent unrelated event still retains its original context.
The scrubber is lazy-loaded only for these diagnostics, keeping it out of the initial public bundle. If that asset
cannot load, the affected diagnostic is dropped rather than sent without scrubbing; unrelated errors remain synchronous.

These diagnostics observe existing callbacks and completions only: they add no Firestore reads/writes, token
requests, probes or timers. They do not identify bots or expose failures inside Google's cross-origin reCAPTCHA
iframe. For a 403 investigation, compare Firebase's existing App Check request metrics and the reCAPTCHA Admin
console score distribution before proposing any change to thresholds, TTLs, enforcement or allowed domains.

Monitoring impact: **unchanged** for Cloud Monitoring queues, dashboards and alert policies. This is browser-only
App Check recovery; no workers, schedules, backlog/lease/dead-letter semantics, provider connections or monitoring
bundle definitions change. Existing import monitoring remains authoritative for server queues; browser verification
uses the scoped Sentry diagnostic above. No production App Check enforcement, risk threshold, token TTL, provider,
Firebase settings or alert configuration changes are part of this fix.

## Surface elevation

### Shared compact rows

`CompactRowComponent` (`app-compact-row`) in `src/app/components/shared/compact-row/` is the flat content-row
primitive shared by Home, public feature pages, benchmark previews, Health, and Training Plans. It replaces the feature-specific
`CompactFeatureRowComponent` name; existing callers use the same component rather than a compatibility wrapper.

The default `layout="columns"` and `density="comfortable"` preserve the public feature presentation: optional icon,
heading, content, and action. `layout="stacked"` keeps an optional action beside the heading and gives content the
full row width at every breakpoint. `density="compact"` uses smaller icon/header spacing and Material text roles;
Health uses this combination for Highlights and source-separated charts. The primitive adds no card background,
rounded container, shadow, or nested content padding. `showDivider` controls the bottom divider.
Training Plans uses the same compact stacked rows for workouts, editable step/repeat blocks, and its history section;
workflow state and unit-aware workout summaries remain owned by Plans.

Optional `[compactRowTitlePrefix]` content appears beside the title inside its semantic heading, separately from
the body and action slot. Training sync uses this for the shared provider logo with its visible provider name;
decorative logos are hidden from assistive technology and do not become controls. The title can wrap while the
prefix retains its compact size. Existing rows without a prefix retain their layout and heading levels.
Headings center prefixes by default. Provider sync rows opt into
`--compact-row-title-align-items: baseline` so wordmarks and provider names share a text baseline, including logos
with raised brand symbols. Keep this local to provider rows; do not add per-logo offsets or change other row titles.

Compact **column** lists (currently Garmin permission grants) center icon, heading, description, and trailing status,
with 24px icons and tighter row padding. At narrow widths, the status stays beside the heading and the description
wraps underneath; grant labels reserve an equal width so changing status cannot shift the description column.
This density-specific layout does not change comfortable public rows or stacked Health/Training content.

For stacked chart rows, `[fillHeight]="true"` opts into stretching the row body within its allocated height; it is
ignored for column layouts and defaults to false. The Health metric explorer uses this on desktop to fill the space
beside the metric list, with a minimum plot height for multi-row grids. Mobile, Highlights, and public previews
retain their existing chart heights. The existing ECharts host observes the resized plot; no manual resize loop or
extra padding is needed.

### Event Details chart export

Event Details opts its interactive chart panels into the export toolbar. The chart builder captures its range, unit
formatters, series visibility, legend and selection at the user action. The export service redraws the plot at a
fixed size and composes the heading and legend from the same captured data for PNG and SVG. Reuse the chart builders
and unit formatters when adding chart types. The toolbar also handles the existing right-click action on activity
charts.

The PNG is rendered on demand at 2× and reused by the preview, clipboard fallback, download and native file share.
Start the clipboard write from the gesture using a promised PNG. Load the ECharts SVG renderer on request and use
vector text and paths for the exported plot and labels. Keep ECharts instances, raster buffers and object URLs
scoped to the operation or preview lifecycle. Chart exports run in the browser against the data already loaded.

The beta and production total-script caps are 15.44 MB to account for the on-demand SVG renderer and export UI.
The initial script cap is 1,474 kB and the total-script warning threshold is 13,000 kB.

### Event chart gaps and zoom

Event Details **Chart options → Line continuity** and **Settings → Charts & summaries → Event chart line continuity**
share the account preference `settings.chartSettings.eventLineContinuity` (`mode`, `maxGapSeconds`).
Settings uses **Save Changes**; Event Details saves immediately for the signed-in viewer, including while viewing
someone else's shared activity. Missing or invalid preferences resolve to **Continuous**, without a migration.

- **Continuous** (default) connects available readings within each activity, including across missing data.
  A connecting line does not establish that intermediate measurements exist.
- **Detect gaps** uses the full metric's recorded timing, independently for each activity. Intervals up to two seconds
  connect. Longer intervals connect only when exactly equal to the dominant interval in either neighboring window
  of 16 intervals (excluding the interval being tested), with at least eight valid neighbors and 75% agreement.
  Otherwise the line breaks. This conservative heuristic handles regular slower sampling, but cannot distinguish
  lost readings from an identical genuine sampling pattern. It is an optional display choice, not validated missing-data attribution.
- **Custom gap limit** connects readings at most the configured number of seconds apart. The input accepts whole
  seconds from 1 to 86400, defaulting to 10 when first enabled. The limit measures time **between readings**.

The shared `event-chart-line-continuity.helper` prepares display segment IDs once from the full metric before coordinate
filtering. Worker snapshots carry the preference and return transferable segment buffers; synchronous builds use the
same code. The panel cache key includes the preference. Zoom does not rerun cadence detection. Invalid or non-increasing
sample timestamps break recorded-time connections. Distance coordinates omitted during projection cannot hide a
pre-existing segment break. The segment buffer costs four bytes per chart-grid position and is never persisted.

`buildEventRecordedLineValues` uses the prepared IDs for packed worker buffers; legacy point arrays cache equivalent
IDs against immutable input references and the preference. It uses absolute sample timestamps on Duration, Time and
Distance axes. Display buffers contain only original finite coordinates plus null separators. Grade-colored elevation,
intensity-zone styling, overlays, and comparison activities retain the same connection decisions and original values.
Each activity has its own series; preferences never connect separate activities.

Distance-axis hover-to-map synchronization selects the nearest finite distance/time pair at its original stream
index. Missing readings, invalid values and unpaired timestamps do not become zero or shift later samples; genuine
zeros and repeated distances remain valid, with the first recorded pair winning a tie. No usable pair means no map
cursor update. This read-only lookup preserves the source streams and works with both dense and sparse Distance
streams, including the existing Stryd fallback. Chart availability, x coordinates, lap markers and the map cursor
use Stryd only when the primary Distance stream has no finite readings (including empty/all-null streams).
A recorded zero keeps the primary source eligible. Individual holes in a usable primary stream are never filled
from Stryd; the source streams and their summaries remain unchanged.

The app and Functions both install Sports Lib 23.4.0. Original-file chart hydration retains missing Distance
readings as null instead of carrying the last distance through unrelated sensor timestamps. Real zero and repeated
recorded distances remain valid. Distance-axis charts omit rows without an observed x coordinate; time-axis charts can
still show their other sensor readings. The map cursor uses the aligned finite pairs above. Opening a chart does not
rewrite recorded summaries; historical saved statistics change only through the existing original-file reparse action.
Distance-axis lines apply the selected continuity mode to both the metric and distance recording intervals before
coordinate filtering. Normal sparse coordinates can connect; Detect/Custom preserve breaks in either source stream.
Continuous can span missing data without inventing a distance, tooltip reading or statistic at those missing rows.

The Distance metric itself keeps those sparse values on Time/Duration axes and uses the same continuity setting.
Chart unit selection covers every registered Sports Lib conversion family, including pace, effort/grade-adjusted pace,
swim pace, speed, vertical speed, depth and sustainable distance. It removes unselected base-unit duplicates while
retaining each deliberately selected unit panel. Recorded metrics can convert units even when their sport does not
calculate that metric. Headers, ticks, tooltips and range statistics use the same Sports Lib display and user settings;
Weight, for example, displays pounds consistently while its source values remain kilograms.

Canonical distance subclasses use Sports Lib's value-dependent m/Km tick labels without a fixed metre heading.
Distinct sources such as Stryd Distance, Step Length and Jump Distance retain their own panel identity and canonical
values, with conversion at display time: Sports Lib's shared generic miles/feet identifiers cannot merge them into
recorded Distance or one another. Unique unit variants, including GNSS Distance, retain their selected unit panel.
Duplicate raw stream selection happens before unit conversion, so each unit uses the same selected source. Empty
stream placeholders cannot block conversion from valid recorded samples. Recorded pace, swim pace and grade-adjusted
pace are converted before deriving missing metrics from speed; changing units must not replace recorded pace values
or fill their gaps. Existing converted streams with finite readings, including zero, retain their own gaps. Conversion
preserves nulls and real zero; range statistics use only recorded points, and zoom/overlays do not manufacture
intermediate measurements.

Saved overlay keys and targets resolve to the current unit variant without writing settings on read. Exact saved
choices take precedence, even when their target is unavailable. Alias migration requires a single available variant
and agreement among inherited choices; multiple units or conflicting older preferences cannot silently choose an
overlay. Reading an event never deletes or rewrites these preferences. Explicit edits remove obsolete aliases but
preserve settings for other currently available unit panels. GNSS Distance, recorded Distance, Stryd and sustainable
distance remain distinct sources. Exact self-overlays are rejected, while two deliberately displayed unit variants
can overlay each other on their own axes.

The shared panel renderer retains line endpoints for native viewport clipping instead of filtering away offscreen
endpoints. This keeps a connected segment visible when zoomed between its samples, while a broken segment stays blank
even when neither boundary is in view. Tooltip headers and individual rows outside the visible range are suppressed.
Nearby-row matching uses the current native viewport, including before shared zoom state catches up. The vertical scale
includes recorded endpoints of segments crossing a viewport edge, following each series' connection policy. Context
readings remain outside tooltip and selection-statistic results. A Continuous line crossing missing data adds no tooltip
reading or range statistic there.

Battery retains its sparse-reading display in Continuous and follows explicit Detect/Custom choices. Untimed route
series keep adjacent-row connections: distance/point-index coordinates are not elapsed time, and missing elevations
still break route lines. Power's 3s display retains its complete-window requirement and adjacent-row gaps; its recorded
whiskers do not add line context from offscreen raw readings. These policies also govern viewport scaling.

Both preference surfaces validate custom limits, disable pending edits, and provide semantic haptic feedback. Event
Details rolls back failed saves to the latest saved preference and ignores late completions after account changes or
destruction. The custom-limit input keeps its entered draft until the parent supplies a new value; a rejection before
that update leaves the draft available for retry without changing the active chart preference. Settings refreshes
an untouched preference pair without discarding unrelated edits, preserves edited pairs, and omits untouched continuity
fields from unrelated saves. Existing settings writes and authentication safeguards apply; no new backend endpoint,
index, rules, migration, or reparse is required.

Original streams, raw chart-series buffers, range statistics, Training load and MCP responses are unchanged. This is a
frontend display preference with no MCP/Training contract impact. The chart never manufactures intermediate measurements.

### Dashboard Efficiency single-week display

When the selected Efficiency Trend range contains one finite weekly observation, ECharts displays that observation as
a small circle in the line's theme color. Two or more observations keep the existing line presentation. Changing the
range updates this choice, and a valid zero remains visible. This affects only rendering of the existing weekly values;
calculation, filtering, stored/derived data, Training and MCP contracts are unchanged.

### Event Power display views

Event Details Power panels open in Raw. The Material Raw / 3s control is local to the panel and emits one selection
haptic only on an accepted change. It resets silently for a different activity set, stays selected across axis/theme/zoom
changes, and is omitted from inert previews and streams without a complete three-second window.

`event-power-display.helper.ts` builds a separate packed display buffer from the existing raw/worker series. A trailing
average needs three finite consecutive one-second samples according to their absolute recorded times; zeros count,
missing readings and timestamp interruptions do not. The same computation therefore applies on Duration, Time and Distance
axes, including repeated distance positions. The input series is never mutated. Each comparison activity has its own buffer.

The 3s view keeps recorded peaks and dips as thin, silent ECharts whiskers alongside the average line. Both raw extrema
are retained in each approximately seven-pixel visible interval, at their original x positions and separately within each
uninterrupted recording run. Each whisker extends from the local 3s average to the actual raw value; a recorded-value cap
remains visible when a complete average is unavailable. Zoom, container resize and fullscreen changes rebucket these
extrema. The 3s line omits area fill so the whiskers stay visible; Raw keeps its original fill. Device patterns and zone coloring
remain attached to the average line, including each independent comparison series. Tooltips show canonical Sports Lib-formatted
3s and recorded values separately; the y-axis includes both raw and averaged values in the current view so zooming cannot
clip an average whose window starts before the visible range. Original streams still own minimum/maximum, selection
statistics, overlays, marker positions, power curves, benchmark calculations and recorded metrics. Existing shared tooltip,
scrolling and chart haptic controllers retain interaction ownership.

MCP/Training impact review: this is an in-memory frontend display projection. No stored activity or Training metric,
benchmark calculation, chart/sample read response, catalog, plan/workout contract, consent, provider action or mutation changes.
The three-second buffer is neither persisted nor exposed as another numeric metric or MCP stream.

### Lazy chart code and release bundle budgets

`EChartsLoaderService` loads the core and `echarts-registrations.helper.ts` only in the browser, on chart demand.
The helper uses ECharts' public named imports for the existing six chart types, twelve components and Canvas renderer.
Do not dynamically import the whole `echarts/charts`, `echarts/components` or `echarts/renderers` namespaces:
those imports retain unused installers and their code even when `core.use()` registers a smaller subset. New chart
features must deliberately extend the named registration list and its exact-registration test. Core loading, shared
promise caching, failed-load retry, SSR guards, theme, resize and haptic behavior remain owned by the existing loader.

This is a bundling-only change, not a chart/Training metric, data contract, provider integration or MCP feature change.
No readings, units, chart options, user preferences, scopes or consent change, and no Help changes are needed.
Release verification must run the normal beta and production builds with the existing initial/total-script budgets
unchanged, plus service-worker and public startup checks. An optimized local `--stats-json` build can attribute code
when a release-budget failure prevents output emission; it is diagnostic only, not a substitute for release gates.

Verification: beta and production release builds pass without changing `angular.json` budgets. Production's
generated browser JavaScript totals 13,166,565 bytes against the 13,500,000-byte cap; the emitted graph contains
only the registered chart families, not unused treemap/sunburst/sankey/gauge/graph installers. All 511 targeted
chart/loader/host/public-preview tests, frontend environment/workflow/policy checks, service-worker asset checks
and the public startup/prerender checks pass. A synthetic browser smoke test imports the production chunks and
renders all six chart types on Canvas, including resize and connect/disconnect. No account or provider data is used.

#### Worker metrics imports

The event chart worker and its transitive metric helpers use the public
`@sports-alliance/sports-lib/metrics` entry introduced in Sports Lib 23.3. Root imports stay available for file
import/export consumers. A root import anywhere in the worker graph can make a splitting bundler emit unused FIT/GPX
parser chunks even when the worker never imports those chunks at runtime. Inspect every emitted script when measuring
the `allScript` budget. The app has no local adapter, internal package-file imports or custom resolution aliases.

The new entry shares the root API's exact data classes, `DataStore`, `DynamicDataLoader`, units and stream utilities.
The two shared metric helpers use the same public entry on frontend and Functions, so both consumers must adopt the
compatible package release. No calculations, serialized tokens, data catalog, persistence, Training/MCP contracts,
user preferences, consent or Help behavior change.

`event-chart-worker-bundle.spec.ts` compiles the actual worker with Angular's esbuild version and checks all output
files for parser/adapter code. It executes the bundled worker against the synchronous builder for running/swimming,
metric/imperial preferences and all three x-axis modes, including zero readings, gaps, transferable buffers and
error recovery. The worker service's existing fallback coverage remains in place. Production and beta retain the
`13600kb` total-script error limit and `13000kb` warning limit; the hosting configuration spec guards both values.

Verification with the Sports Lib 23.3.0 release artifact: production on Node 22 emits 13,307,265 script bytes
against the 13,600,000-byte cap, leaving 292,735 bytes of headroom. Beta also passes with the same artifact.
Production service-worker and public
startup/prerender checks pass, as does beta's service-worker check. All 722 targeted app assertions pass, including
the existing App Check recovery tests. Functions compilation and the MCP compatibility check also pass. Package
verification covers ESM/CommonJS identity, TypeScript resolution and every emitted metrics-worker chunk. Both the
app and Functions pinned 23.3.0 for that verification. Their current 23.4.0 pins retain registry URLs and matching
release integrity in both lockfiles.

Dashboard plots, Health metric/Sleep-stage plots, and Training's readiness, power-systems,
swimming-performance, and durability plots opt into `EChartsHostController.deferUntilNearViewport`.
`ChartViewportQueue` observes the nearest scroll container (including the app shell and bottom sheets) with a 600px
preload margin and admits one plot per animation frame after the shared ECharts library is ready, so a cold
import cannot release multiple queued plots into the same render frame. Non-scrolling tab bodies and horizontal-only
wrappers are skipped when choosing that root, so their offscreen charts still wait for the page viewport.
The owner dashboard marks its chart surface for background preloading: all saved plots join the same one-per-frame queue
after the dashboard mounts, and Health tile reads use the existing three-request limit. This prepares lower tiles
before scrolling without turning chart creation or Health reads into one main-thread/network burst. Other workspaces
remain viewport-aware. The shared observer options also gate Health tile evidence, avoiding a second, shorter preload
threshold before ECharts can start.
Scope and scroll-root detection must run after view attachment: Health tiles use `afterNextRender`, and the shared
plot queue defers registration of detached hosts until the current render completes. Checking ancestry in a child
constructor or static view query can otherwise leave dashboard charts waiting for scrolling. Cancellation before
attachment must remove the queued request without registering an observer or loading ECharts.
Only plot initialization is deferred: Angular titles,
values, accessible descriptions, and controls remain present. Initialized plots stay mounted when scrolled away.
Dashboard map tiles similarly defer their renderer with Angular's viewport trigger. Their fixed-height body keeps
a placeholder until visible; titles, filters, drag handles and menus remain available. Once created, the map stays
mounted during scrolling and receives the latest inputs, avoiding WebGL/map-worker startup on the first screen.
Destroyed or replaced plot hosts cancel their pending work, including waits for a previous theme. A chart that
leaves the preload area while the library loads stays deferred until it returns. When data changes before first visibility, only the latest waiting
refresh may apply its data. Browsers without viewport observation use ordinary immediate initialization.
The shared host resizes only when its container dimensions or pixel ratio change, while preserving the first
resize that releases fixed preview dimensions. Charts with size-dependent options can use its `onContainerResize`
callback; Recovery and generic pies rebuild their legend and center typography after real size changes, retaining
the ECharts instance. The host remains reusable and resizable without `ResizeObserver` through the shared viewport
fallback. Dashboard section layout is recalculated only when its column count
or row-height mode changes, so browser toolbar height changes do not rebuild an unchanged layout.

Background dashboard evidence (derived metrics, Sleep/readiness, legacy HRV, activities and routes) updates its
current state immediately and requests one `CoalescedFrameTask` tile rebuild before the next paint. The callback
reads the latest state, so a burst across sources is combined without dropping values. Initial rendering and explicit
layout/range changes still rebuild immediately and cancel a queued background rebuild. Destroying the dashboard
cancels the frame and subscriptions. Owner Health metric tiles retain their existing independent shared adapter;
this scheduling neither adds reads nor changes metric calculations.

Notes-only input changes use `EChartsHostController.updateTimelineNotes`. Its shared binding retains the last base
option and axis hints, projects marker/shading series, then merges only those stable IDs. Removed overlays receive
empty markLine/markArea data; metric series, zoom and legend state are not resent. Before applying an overlay patch,
the host dismisses the active tooltip through ECharts: mobile click-triggered tooltips otherwise retain outdated
private text after an edit, hide/remove or owner change. No chart recreation or resize is required. Full data/theme/range changes
continue through ordinary rendering. Range registrations remain deduplicated, and disposal releases the retained
option and registration. Explicit time bounds avoid traversing samples during overlay projection. Health, Sleep,
Form, Forecast and the four Training trend adapters share this path, without chart-local fetches or haptics.

Timeline note titles face into the available chart space, including each Form grid and Sleep/weekly category bands.
Titles stay inside the bottom of the plot on normal and reversed value axes, including swim pace charts.
Their width is bounded and truncated with an ellipsis; the native marker tooltip retains the full title. After
ECharts finishes layout, the shared host refines placement using `convertToPixel`, which accounts for automatic axis
label margins. A geometry key prevents repeated patches; only marker series are merged, preserving readings, zoom,
legend state and chart height. Real container resizes also refresh these overlays. The shared host removes its native
layout listener on disposal and rejects queued work for a disposed or replaced chart. Help's existing shortened-title
and full-tooltip guidance still applies; there are no changes to notes access, Training calculations or MCP contracts.

`date-time-format.helper.ts` reuses at most 64 Intl date formatters for explicit timezone/locale/option combinations,
with least-recently-used eviction. Health chart labels and workspace dates, Training readiness dates,
and dashboard calendar grouping use it. Formatted readings are never cached. Calls that omit a timezone remain
uncached so a device timezone change does not retain an old local-time formatter. Recorded offsets, locale options,
canonical metric value/unit formatting and range semantics are unchanged.

The shared Material `DayjsDateAdapter` validates typed calendar dates strictly in the active regional format.
Impossible dates and trailing text remain invalid rather than moving the selection to another month. Numeric `L`
formats accept single-digit days/months and surrounding whitespace. This changes only input validation; local-day
request boundaries and Timeline notes' independent fixed-date carrier remain unchanged.

An open chart picker keeps its original Material shell when the viewport crosses a breakpoint. Its mobile sheet
can widen to accommodate the desktop list and preview, while a desktop dialog retains content insets when narrowed.

`title`, optional `titleId`, and `headingLevel` (2, 3, or 4) own heading semantics; `summary`, `icon`, and `iconTone`
provide optional context. Default projected content can contain existing charts, tables, or metric displays.
`compactRowAction` projects a Material control into the action slot. The row is presentational: consumers retain
their existing Sports Lib formatting, data loading, accessible chart descriptions, and single haptic action owner.

Health's explorer, Sleep chart, and loading/empty states are not wrapped in additional card surfaces. Sleep-stage
legend columns wrap to the available card width, including the narrow columns in tablet Highlights.
The shared Health ECharts option renders Stress state as colored horizontal time blocks on named category lanes.
The Health explorer, dashboard tiles, chart-library previews and thumbnails all use that same projection, while
other categorical Health metrics retain their stepped series. Unknown provider states stay neutral and readable.
Health overview **View history** and Highlight **Open** actions focus the metric heading without scrolling it into
view, then reset the actual page scroll owner (`mat-sidenav-content`, or the document for standalone rendering) to
the top after rendering. Switching to a different metric, including browser Back/Forward, also starts at the top.
Returning to overview restores its saved scroll position and originating control focus; changing metrics while in
history does not overwrite that overview position. Date/source changes, refreshes, saved-preference hydration and
unchanged picker selections do not reset scroll. Pending render callbacks are guarded against newer navigation,
account changes and teardown. These are local navigation-only changes: no metric, measurement or MCP contract changes.
They preserve the selected date range and source filters; reopening the remembered metric does not save preferences again.

### Bounded surfaces

Use `.qs-glass-card-panel` for shared content surfaces that are not already represented by an ordinary Material card.
Both that primitive and default Material cards are intentionally flat through `--qs-card-shadow: none`; their border is
the primary separation from the workspace background. Floating menus, dialogs, datepickers, configuration submenus,
and bottom sheets use `--qs-overlay-shadow` so their temporary layer remains visually distinct. Do not reuse the overlay
shadow for in-flow cards or add route-local card shadows.

## Dashboard calendar popup

Calendar route and Dashboard grids share the same dotted rest-day marker, including compact cells. A rest-only day
keeps its visible label in dense and phone grids (shortened to **Rest** on phones), with the full rest-day context in
the accessible date name and selected-day preview. Rest markers remain alongside authored workouts without a second
overlapping preview label. This presentation fix changes no Training/MCP reads, writes, scopes, contracts or AI allowance.
Keep the rest label in normal cell flow and boundary-month labels in the date heading, below the date on narrow
grids so today's corner marker stays clear. Recorded dots, Timeline notes, month names and rest labels must remain
distinct even on the same date; do not anchor multiple text labels to the bottom of a cell.

Selected-day presentation is shared by the full day page, Dashboard day preview, Calendar day preview, and day
bottom sheet through `components/calendar/_calendar-day-presentation.scss`. Reuse its navigation, supporting-text,
section-heading, entry-row, entry-title, and entry-icon mixins instead of copying presentation rules. The full day retains
its timeline layout. Previews and the sheet share 14px/body-medium titles, body-small metadata, 20px sport/note icons,
24px icon slots; month/mobile styles must not shrink their row text independently. Day-sheet workout rows are single
navigation links with one scope/status metadata line and no step summary or duplicate/copy buttons, leaving more room for titles.
Open the workout for step details. Duplication remains in the full day,
selected-day previews, and Plans.
Compact recovery metrics in the sheet and previews share label-small labels/supporting copy and 19px Barlow values;
the full day retains its larger 22px values. The day sheet establishes body-medium typography and zero tracking on its
app-owned container so Material overlay body-large tracking cannot leak into nested metrics or Training-impact text.
The sheet uses content-sized app-owned rows inside Material list items, without decorative vertical rails beside the
sport icons. Long titles, notes, workout metadata, and activity metrics wrap without fixed multi-line heights or
clamping. Material retains navigation, focus and ripple behavior. Keep the
shared overlay surface, fixed header, and bounded content scroll; do not add an inset card or enlarge the rows.
Preview and sheet row titles use on-surface text for readability in both themes; full-day links keep their existing
primary color. Loading/error copy uses the same compact metadata typography, and numeric counts retain
Barlow Condensed without inheriting a metadata font reset.
The sheet reuses the previews' compact Training-impact variant: an outcome headline and CTL/ATL/Form contribution line,
with separate dated lines when activities span two UTC Training days. Sheet impact text wraps at narrow widths so
dated CTL results and unavailable reasons remain readable; the component's whitespace token keeps other previews unchanged.
Partial-coverage warnings remain visible beside
the total; updating/unavailable/error copy and accessible full metric labels stay explicit. The full day retains its
detailed impact summary and model disclaimer. Compact contribution values in the sheet use on-surface text via the
component's compact-value foreground token so small numeric text remains readable on both overlay themes; other
previews retain their existing color.
Where duplication is available, its icons and pending spinners share a centered 24px box inside a public-token-sized
48px Material button.
Ready days without recorded activities omit the sheet's completed totals, sport breakdown, and detail section entirely,
including the zero count/duration and empty-activity message. Loading/error states remain visible, and notes, recovery,
and planning are independent. Linked plans do not create completed activity totals. This calendar presentation-only
change has no MCP wire impact: reads, projections, scopes, consent, mutations, and provider behavior are unchanged;
no plugin rebuild or registered-client rescan is required.

The Today month popup uses the existing compact calendar with `fillHeight=false` on both its tile and grid.
The grid opts into `activity-calendar--picker`: readable 28px date badges, 64px rows, and a separate
indicator row for activity circles and Timeline notes. Note colors sit under the note icon; planned workouts use
a short bottom rail. Only wholly empty trailing weeks are omitted (4–6 weeks remain, with weekday alignment preserved).
The sheet's content scrolls when the viewport cannot accommodate the month. The header stays outside that scroll area,
and the content respects the bottom safe-area inset. Do not constrain this popup to the dashboard tile's fixed height.
The default `fillHeight=true` makes dashboard tiles and chart-library previews distribute their visible weeks evenly
across the available height at all viewport widths. Compact month grids with hidden outside dates omit wholly empty
trailing weeks in both layouts, while retaining leading blanks and the original 42-day source/query model. Preview
wrappers pass their fixed height through to the grid. Full Month, Week, and Year grids retain their existing rows and
do not opt into the compact height-filling class.

## Dashboard chart picker

Owners use a compact **Add to dashboard +** action in the dashboard header (an accessible **+** button on phones).
One dashboard-scoped `DashboardChartLibraryComponent` with `allSections=true` owns the overlay and handles section
add actions and existing-tile editing. Its Material section selector exposes every lane, including hidden ones. Opening
from the top prioritizes unseen additions, then an available section; it avoids landing on a completed preset list.
Empty KPI/chart/map sections are omitted from the dashboard. Each populated section has an owner-only options menu
to the left of its add action; Calendar keeps its menu beside Open, including when no Calendar tile is configured.
Show/Hide stores normalized lane keys in `dashboardSettings.hiddenSections` through the existing owner-scoped
configuration transaction. Hidden sections retain their headers, saved tiles, ranges and layout; only their renderers
unmount. Existing data acquisition remains keyed to configured tiles and Today. Visibility Undo owns only this field
and cannot replace newer tiles or unrelated preferences. Adding, saving or moving a chart reveals its destination section;
Health's View on dashboard awaits an existing chart's visibility save before navigating, without an addition toast.
That navigation is fenced by the current account and metric, and a failed save leaves the Health page open.
Reset, Add all presets and Remove all clear the hidden lanes. Calendar's Show action can still add a missing tile.
Shared/read-only dashboards expose no section controls and ignore the owner's private visibility choices.
At phone widths the section add label shortens to Add; its full accessible label and hint remain available, keeping
long section titles clear of both actions at 320px.
Populated sections retain right-aligned Add KPI, Add chart,
Add map, or mixed Add tile actions, delegated to the same picker. A section action is hidden when no presets remain;
Activity Overview retains custom creation and its direct action opens properties when complete. Adding a first tile
reveals its section, removing the last hides it, and restoring the tile restores the section. The global picker remains
mounted through those changes, so overlay state and editing do not depend on section visibility. An entirely empty
owner dashboard offers Add tiles and Use starter dashboard through the existing confirmation/persistence flow.
Shared/read-only dashboards do not instantiate the picker or its actions. `DashboardChartLibraryState` still permits one
open section and one local draft. All custom activity metric charts and presets belong in Activity Overview, which is the only
section offering Create custom chart. This grouping is computed for existing tiles too, including shared dashboards;
there is no separate Custom Charts section or persisted section migration. Curated charts, KPIs, and maps retain their
existing destinations. The browser shows all available entries in a scrollable Material action list with section search, KPI group filters, and Health categories. Health search spans categories; KPI search retains its group filter.
KPI filters use one horizontally scrollable row with Material's single-selection indicator hidden, retaining the selected
color and accessible state. Their height stays stable during opening and selection; the rail reserves touch/focus space
and permits narrow-screen overflow without overriding Material internals.
Rows show the title, format, availability label, and a small chart beside the chevron; only the selected chart mounts a full preview renderer.
Desktop opens with the first available chart selected, without extra haptic feedback or any save. Mobile starts with
the list and opens details on selection. Back from a mobile preview restores focus to the selected row, scrolling it
into view if needed. Selecting the same entry again is a silent no-op that preserves preview scroll
and focus. Search/group changes release an unchanged preview if it no longer matches, so Add cannot target a hidden
choice. Filtering never discards a configured or modified draft, and filter controls are locked during saves.
The entry component opens its picker template in a wide Material dialog on desktop and a 92dvh Material bottom sheet
below 960 px, using the shared overlay theme. The documented `qs-chart-picker-sheet` sizing exception lets the
Material container fill the configured pane instead of applying its default 80vh cap. The gallery never expands the dashboard.
Desktop gives the selected chart most of the width beside a compact list; each pane scrolls independently. Mobile
selection opens details with Back. Full chart previews render at native text size without CSS scaling, and KPI details
use a shorter preview suited to their headline and sparkline. The shared ECharts host explicitly
returns to automatic dimensions on resize so initialization fallback sizes cannot pin a chart to a tiny canvas.
Creating a custom chart, editing a configurable tile, or choosing its settings replaces the gallery with a dedicated properties
workspace. Properties and the live preview scroll independently on desktop; mobile puts properties before the preview
in a single scrolling column. New custom charts omit the redundant category selector and use an explicit Create custom
chart title. The type-specific settings action sits above the preview so it is immediately discoverable, and stays
right-aligned when longer labels wrap onto a second row on narrow screens. Settings are offered only for generic metric
charts and maps, using `hasDashboardTileSettings`. Curated charts, KPIs and the calendar have fixed configuration:
their menu opens details without properties or a Save button. Their existing inline range/source controls remain
available on the dashboard, and library previews retain Add. Recovery uses smaller centre text and a wrapped total
inside a larger donut opening at narrow chart widths; metric values still use canonical formatting.
`dashboard-tile-presentation.helper.ts` owns the presentation kinds and terminology for chart, KPI, map, calendar,
and generic tile. It resolves the existing stored renderer types; KPIs and Activity Calendar are stored as Chart but
have their own UI kinds. Section terminology uses the full catalog, so adding presets or filtering the list cannot
rename the section action. Draft terminology is recomputed after editor changes. Future renderer kinds belong in this
resolver and label registry, with generic tile as the safe fallback. This does not change persistence or section routing.
Chart and map action components use the same `tile-actions-menu.html` and base edit handler; catalog dismissal is synchronized in the common action persistence path, with legacy
chart dismissal retained in the chart component. Keep every `mat-menu-item`, including Remove, in the menu template itself:
Material cannot include items inside a child component’s view in its keyboard navigation. All menu mutations and
editing are disabled during a pending save, with a spinner in the original action button. Rows and Columns use
standard Material submenus with checked choices so arrow-key navigation can reach every layout setting.
The header and Add/Save footer stay outside the scrolling content. The editor stays in the picker and reuses `DashboardTileConfiguration` for existing validation, defaults, uniqueness,
suggestion dismissal, and preset identity rules. Close, Back, backdrop taps, Escape, section switches, and bulk actions protect dirty drafts. Pending saves prevent
dismissal. Owner/context destruction closes overlays and releases their preview subscriptions. On successful save,
the dashboard waits for the overlay to close and the chart layout to refresh before focusing and revealing the saved
chart; cancellation restores the original trigger focus. Existing-tile editing restores the tile's persistent action
button instead of the dismissed menu item, including sections with no add action. Latest-add Undo stays on the dashboard.

`dashboard-chart-catalog.helper.ts` adapts the shared preset registry and uses the same preset-equivalence rules for
availability and bulk additions. Special chart identity includes power discipline; map identity includes its source.
Custom equivalence uses metric, chart style, aggregation, axis, and time bucket rather than order, size, or activity filters.
New catalog entries need an example and catalog coverage. Homepage signal fixtures are re-exported from the shared
`dashboard-chart-example-signals.helper.ts`; homepage renderers and dashboard previews remain the existing app charts.

New accounts start with Today, Weekly Training Time (90-day weekly columns grouped by sport), and Calendar. The
same fixed layout is available through **Reset to starter dashboard**, with a confirmation dialog. Reset requires no
eligibility reads. Existing layouts, deliberate empty arrays, and saved ranges are preserved; there is no Calendar or
Routes auto-add subscription. New Intensity/Efficiency tiles use 12 weeks; legacy missing-range normalization stays at
one year. Sleep/HRV windows and personal-range calculations are unchanged.

`dashboard-chart-discovery.helper.ts` ranks up to two ready, unadded, undismissed choices per section: Form → Sleep →
HRV → Intensity; cycling → running Power Curve; Weekly Training Time → Calendar → Time by sport; Saved Routes →
Activity Map; ACWR → Training Balance. Search and KPI groups apply before ranking. Suggestions appear once, followed
by unseen releases and remaining entries. Availability updates never replace a selected draft. `autoTiles` now also
stores `preset:<catalog-id>` states for every preset, falling back to legacy dismissal records. Tile-menu removal,
Remove all, Add, and Undo share this state; dismissing suggestions never hides the manual catalog. Setup/provider
prompts remain independent.

`dashboard-chart-availability.helper.ts` supplies one status/reason to suggestions, thumbnails, and preview details.
Readiness requires actual plotted values: usable TSS results, sleep points, individual or overnight HRV, sport-specific
power-curve points, qualifying intensity/efficiency samples, valid GPS coordinates, or renderable route previews.
Average power alone cannot qualify a curve; an HRV personal range is optional. Explicit insufficient-comparison history
uses **Needs more history**. Completed empty sources use **No data in this period**, while loading, pending/stale metric
snapshots, and errors remain distinct. Last available values may render during updates/errors but are not suggested.
Synthetic examples are labelled and cannot qualify a suggestion.

Catalog release notifications use each preset's explicit `introducedIn` revision and
`appSettings.dashboardChartLibrarySeen[section]`. Keep `DASHBOARD_CHART_LIBRARY_BASELINE_REVISION` at 1 and stamp all
original entries at 1. For an actual new chart type, increment `DASHBOARD_CHART_LIBRARY_CURRENT_REVISION` and stamp
only the new entries; renames, styling, and description changes retain their revision. New accounts initialize all
sections to the current revision; existing profiles without metadata use the rollout baseline. The Material **New**
badge considers unseen, unadded catalog entries regardless of data eligibility. It is absent from shared/public views
and included in the add action's accessible label.

The top action aggregates unseen additions across all lanes without reading chart data. Opening a section's browse list snapshots its unseen IDs for that session and acknowledges that section only. Switching sections keeps the same overlay, resets section search/filters, and loads only that section's evidence; session New labels survive revisiting a section. Editing
an existing tile does not acknowledge. `DashboardChartDiscoveryService` derives badges from bundled metadata and the
already-loaded owner settings: no polling or chart reads. It writes only advancing acknowledgements using a Firestore
transaction that keeps the maximum revision. Full profile settings saves preserve those maxima transactionally too,
so an older device cannot replay stale acknowledgement state. Dashboard resets patch dashboard settings only.
Acknowledgement failure never blocks navigation/Add and retries on a later opening, without a background retry loop.
Successful local acknowledgements are cached by owner; profile-only refreshes do not restart preview subscriptions.

`DashboardChartPreviewService` reads only. Row thumbnails use the shared ECharts host and a bounded, decorative shape
from the existing preview view model, with no axes, values, tooltips, focus targets, or haptic handlers. The row's
accessible description includes its format and data source. Preview models are cached across search/group filtering;
closing the picker disposes its thumbnail charts. Opening any section subscribes to its missing sources, scoped to the
current owner: one combined prepared-metric subscription, one activity read per date range, 14 days of sleep, the shared
HRV adapter, and up to 50 recent routes as needed. Reused dashboard contexts remain live rather than being copied into
the library's fetched state, so later imports or removals update previews without another read. Pending or failed metric
snapshots retain last available values; a completed empty result clears them. Per-metric read failures are reported
explicitly rather than appearing as an indefinitely missing snapshot. List and detail previews share
these results and per-source loading/error states; selecting an empty or failed result does not repeat the read.
Filtering does not resubscribe, one failed source does not block other rows, and closing or changing owners releases
all reads. Activity windows stay separate, with activity-type filters applied after the shared read; changing custom
settings to another range loads that range for its detail preview.

KPI trends and semantic colors come from `dashboard-kpi-sparkline.helper.ts`. Other thumbnails reuse the full charts’
activity-group colors, category palette, pie grouping, date/activity segmentation, sleep stage definitions, Power colors,
and HRV range/status renderer. Form retains its two panels, weekly derived charts respect their configured range, and
Sleep includes available stages, naps and vitals. The render is sampled to at most 48 points per series, without labels
or interactive overlays. A real headline without history stays real, with no invented sparkline. Shared series definitions
live in `dashboard-chart-series.helper.ts`; public homepage examples remain synthetic.

A historically navigated event/sleep window cannot supply a current preview. Preview event reads exclude merged events.
Preview data paths never call metric ensure/rebuild APIs or persist settings. Catalog acknowledgement is a separate settings-only action. Synthetic examples remain labelled during loading
and on failure. Calendar previews use the stateless calendar grid, so browsing cannot read or edit planned workouts.
All canonical values continue through existing chart renderers and Sports Lib with the signed-in user's unit settings.

The shared Form/TSS chart uses `dashboard-form-y-axis.helper.ts` to derive both value axes from the displayed date
window, not the entire loaded history. The full render series and tooltip indices remain intact. At window edges,
interpolated values preserve the visible portion of crossing weekly/monthly line segments without importing their
offscreen extremes. Form always includes its neutral zero baseline; the load axis retains its existing baseline policy.
This presentation-only range applies to every consumer of `ChartsFormComponent`, without changing stored values,
load calculations, headline stats, timeline-note overlays, or saved W/M/Y choices.

Dashboard tooltip metric rows use the shared `dashboard-echarts-style.helper.ts` renderer. Labels and values can wrap
within the card's bounded width, with wrapped values remaining aligned to the end. Column-chart sport breakdowns keep
the canonical metric on the main row and put the percentage of the total and activity count on a separate detail line,
so long durations do not overlap sport names in compact tiles. Percentages appear only for total aggregation.

The optional HRV preset (`HrvTrend`) belongs in Training State beside Sleep. `DashboardHrvService` supplies both the
saved tile and picker with the same normalized Health/Sleep sources as the Health workspace. It reads one bounded,
live Health HRV history alongside native Sleep history. The same Health records supply Sleep enrichment and separate
visible-window/60-day-baseline projections through `projectLoadedHealthRange`; each projection preserves the Health
query window limit even for a one-year view. Rare provider dates outside that history request only the additional
non-overlapping days needed for Sleep enrichment. `HrvHistoryService` shares matching owner/date reads with Sleep
consumers, and `DashboardHrvService` shares complete matching tile/preview contexts. Both release their cached result
and listeners when the last subscriber leaves. Every Health page stays live, with 32-record pages and a combined
2,048-record/16 MiB budget; incomplete or oversized history fails rather than producing a partial personal range.
`dashboard-hrv-context.helper.ts` reuses Health's series models, personal-range calculation, status colors and canonical
Sports Lib display. `ChartsHrvComponent` renders `HealthMetricSeriesChartComponent`; thumbnails use the same ECharts
option builder, including its historical band. No competing HRV renderer or baseline algorithm exists. Sources remain
separate, and the full chart initially honors the user's Health highlight source preference. Source changes within
the dashboard are local display choices, with selection haptics; the shared chart host owns tooltip feedback. HRV uses
the same 8px vertical and 10px header inset as Sleep, dashboard title/value typography, and a title info action.
Only its title row reserves room for range/menu controls; date and source context can use the full content width.
For supported nightly HRV series in multi-day views, the time axis ends at the latest reading when it falls on the
selected final day, removing unused hours after the morning measurement. Missing final nights keep the full selected
window. The personal-range band uses the same plotted bounds; reading timestamps, tooltips and query bounds stay intact.

HRV and Sleep have independent saved date ranges and navigation; HRV uses Health's calendar-day windows. Loading, empty and
failed reads remain explicit; incomplete Health loads do not produce a misleading personal range. While paging, the
last complete chart keeps its original dates and an update notice identifies the requested period. A failed refresh
retains that chart with an error notice. Changing owner or units clears the previous display. Preview fallbacks
remain labelled examples, and historical dashboard windows cannot masquerade as the current 14-day preview. HRV and
Sleep remain independently addable/removable; HRV has no automatic tile or derived-metric identity.

`DashboardConfigurationService` persists owner-scoped dashboard patches through Firestore transactions. It compares the
fields being changed against the draft baseline and refuses stale saves. Both sides use the profile hydration
normalizer, so defaults and legacy tile migrations do not look like concurrent edits. Explicit field masks replace each
validated dashboard field as a whole, preserving other dashboard fields and server-managed Training settings. Recursive
map merging would retain old auto-tile dismissal timestamps after an addition and falsely reject the next editor save.
Existing tile resize/reorder/removal and filter/display changes use the same transaction
path. No backend callable or schema migration is introduced. Latest-add Undo retains before/after values only for the
fields in the chart write, checks those fields locally and transactionally, and preserves auto-tile dismissal when
removing the addition. Event-table filters and dates remain untouched and cannot cause an unrelated Undo conflict.
Another change to the affected chart fields disables that Undo. Undo asks before discarding an open draft and closes
its stale editor after success.
Preview construction also covers duplicate selections that cannot be saved, so details and discard protection always
follow the current form. Edits retain the original tile as the source of saved display settings; settings are inert while
a save is pending. Failed saves retain drafts and report the error; tile menu mutations roll back only their own
unchanged optimistic fields. Removing the final chart is supported.

Visual verification uses synthetic data with the real Angular components and Material theme. Review captures:
[desktop](images/dashboard-chart-library/desktop.png), [mobile list](images/dashboard-chart-library/mobile.png),
and [mobile preview](images/dashboard-chart-library/mobile-preview.png).
These captures contain no account data; the “Your data” label reflects synthetic input injected as loaded dashboard state.
Physical haptics require a supported device; browser emulation only verifies interaction wiring and layout.

### Dashboard Health tiles

`DashboardLibraryModule` owns the reusable picker and tile UI without dashboard routing; Dashboard and Health import it. Health provides its own scoped `DashboardChartLibraryState`. Its pin shortcut opens a selected preview, copies range length (latest period), seeds the provider filter, and does not acknowledge the section. Back enters the browse list and acknowledges normally. Already-added metrics route to `/dashboard?healthMetric=…`; Summaries focuses that metric's tile and removes the query parameter.

The Health lane follows Training State and uses Health's existing catalog groups and hidden-metric exclusions. Generic `HealthMetric` presets identify one `healthMetric.metric`; source and range are independent tile settings. Duplicate matching uses metric identity across all sections. Sleep/HRV keep their old renderer IDs and introduction revision; the 33 new presets use revision 2. Legacy tiles without `healthSection` stay in Training State; new Sleep/HRV presets set Health. Move changes only placement, preserves configuration, uses the transaction boundary, and supports guarded Undo. Starter and empty layouts are unchanged.

`DashboardHealthChartComponent` adapts the shared Health projection to one chosen source/reading. List thumbnails, selected previews, and owner tiles use the same model and colors. Full-series opaque IDs preserve provider accounts, aggregation, semantic variants and reading methods; an explicit missing ID remains selected. Source defaults are deterministic, with the HRV Highlight preference used only as an initial account hint. Date length persists independently, while older/newer anchors are local. A thumbnail is inert; its row owns activation feedback. Preview initialization and hydration are silent.

Health tile reads depend on owner, metric and window, independently of source selection and unit formatting.
Changing those display choices reprojects retained evidence without resubscribing or resetting loading state.
Persisting an automatically selected source preserves the existing chart model instead of building it twice.

`health-source-selection.helper.ts` owns automatic source choice for every Health metric, Sleep overview and Health
highlights. It ranks drawable readings in the inspected period by useful evidence, main-Sleep/canonical semantics,
latest recorded calendar date and time, then distinct days of coverage. Activity totals and positive measurements
with only zeros rank behind sources with non-zero readings; trailing zeros do not manufacture newer useful evidence.
Zero stress, temperature deviations, altitude, resources, recovery and Sleep scores remain meaningful. Boolean and
categorical states remain eligible. Zeros are never removed or rewritten, raw sample frequency and value magnitude
never win a comparison, and exact ties retain the existing deterministic order. Provider filters bound the candidates;
explicit sources and an eligible HRV account preference take precedence. Overview defaults remain automatic across
refreshes until the user chooses a source; saved dashboard tile source persistence stays unchanged. These decisions
reuse loaded evidence and do not change provider ingestion, metric calculations, stored values or MCP contracts.

Health's All overview uses an explicit ordered selection: Sleep, HRV, resting heart rate, VO₂ max, weight, and steps.
Missing metrics reduce the selection; catalog order never supplies replacement cards. Completed shared chart contexts
also hide default cards with no sources and confirmed `no-data` availability. Their readers remain mounted so refreshes
can reveal new readings; explicit categories retain the cards. If category navigation recreates a confirmed-empty reader,
its shared background-preload marker bypasses viewport waiting while hidden. A fatal read failure also reveals the card
and its retry action, even after an empty result. Failure, partial-load, sample-only and missing-selected-source
states remain visible. Empty results are scoped to owner, overview date and provider filter. The overview has no global
date-period label for owner data: the 30-day cards, 14-day HRV highlight and today's heart rate identify their own periods.
Available Sleep/HRV highlights
own those two presentations on All. Today's eligible heart-rate highlight belongs to Vitals, where it replaces the
general Heart rate card while keeping its full-history action. Without today's readings, the category retains that
general card. Other categories retain their full available catalogs. Both projected highlight slots remain mounted
while hidden so category and history navigation preserve source choices and loaded chart state. Their heading IDs
are distinct. Successfully loaded eligible heart-rate samples augment a stale metric inventory so Vitals and full
history remain accessible. Provider reads, calculations and account settings stay with the existing Health workspace
and chart projections.

Public Home and Health feature previews reuse `HealthCategoryOverviewComponent`, its category controls, and the shared
Health/Sleep chart renderers through `HealthOverviewPreviewComponent`. The explicit `exampleOnly` input bypasses
account subscriptions and refreshes even when the supplied identity matches an owner; switching into that mode clears
retained private evidence. Examples use fixed fictional dates and canonical values from the shared example projection.
Opening sample history preserves the overview's category and returns keyboard focus to its originating action.
These controls never save settings or measurements. Existing detailed Sleep, HRV, and manual-measurement previews remain.
`health-example-days.helper.ts` owns the invented month shared by overview cards and detailed public examples.
Keep observations sparse for weigh-ins and fitness estimates, preserve stage/asleep/in-bed duration totals and morning
wake times, and use the same nightly HRV values in both renderers. Daily movement and energy totals remain coherent.
Older baseline variation is deterministic and independent by metric; never repeat one waveform across metrics or
commit account records, identities, or exports as sample fixtures.

The loading bar sits at the date toolbar's lower edge without reserving an extra flex row. The latest-value/source row follows its content height, retaining Material button touch targets when a selector is present. Embedded Sleep (`hideTitle`) removes its own top padding because the dashboard wrapper already supplies that spacing; standalone Sleep keeps its existing layout.

All saved dashboard chart tiles opt into `styles/_dashboard-charts.scss` through `dashboard-chart-frame`.
The single-panel data area has a 220px floor, with a 252px base canvas reserving 8px above and 24px below
for axes. Actual legends and built-in generic headings add their own slots; charts with no legend
reserve none. Summaries, notices and controls retain their natural height and stay visible. All board rows use
saved row heights as minimums rather than clipping or shrinking their plots. At the one-column phone breakpoint
(below 860px), canvas heights stay consistent and extra copy grows the card. The visual row span collapses to one on phones; the saved desktop span is retained. Larger desktop tiles allocate their
remaining space to the plot without rewriting saved rows or columns.
Plot/canvas markers share one sizing rule and one responsive growth value; the double-panel marker only changes
the base canvas height. Compact KPI rows live outside this frame. Axis defaults reuse `trainingStateChartGrid`.

`DashboardTileBoardComponent` observes layout only. The DOM helper groups neighbouring plots by their physical
row and saved row span, subtracts previous offsets, and aligns their content starts and legend baselines. Updates
coalesce before paint and observers/listeners are disposed with the board. A changed summary, source, theme,
viewport or tile arrangement can reflow without accumulating blank space. Existing ECharts host controllers
retain resize, tooltip, note and interaction ownership; there are no new data reads, settings writes or background haptics.
Canvas and plot subtrees are size-contained: their tooltip/rendering DOM changes do not schedule board alignment.
Header text, tile mounting/removal, plot participation (including a KPI trend disappearing/returning) and explicit heading/legend slot changes still invalidate layout. Each alignment
pass batches one rectangle read per visible cell/plot before writing offsets. A half-pixel tolerance prevents fractional
flex-layout rounding from feeding an idle ResizeObserver loop; real header changes still realign. Observers and queued frames are torn down with the board.
Window resize listening is a fallback only when `ResizeObserver` is unavailable.
The shared ECharts host passes its measured content-box width and height to `resize`, preserving padding and
replacing initialization dimensions. It does not ask ECharts to measure `auto`: ECharts temporarily hides its
canvas during that measurement, which can reflow a flexible tile and leave a stale, oversized canvas after a range
change adds or removes source controls. After a real resize it rechecks once in the following frame, covering board
alignment that happens later in the current frame and returns the host to the observer's previously reported size.
Unchanged dimensions end that work without resizing or redrawing again; no extra observers are needed.
Generic XY/column charts retain their ECharts heading and aggregate. Form/TSS deliberately keeps two panels with
a 440px canvas floor. Its panels share the remaining height equally with a fixed 16px gap, rather than leaving a
percentage of taller tiles empty. The existing chart-host resize callback merges grid geometry only when the canvas
height changes; it does not rebuild series, axes or source data. Standalone Form charts keep their existing layout.
Compact KPI rows keep their small sparklines, and Calendar and maps keep their own layouts.
Pie/donut charts use the common minimum without Cartesian header alignment. Their saved-tile legend stays in a bounded footer row with ECharts paging when needed; all categories remain available. The shared `legendScrollFeedback` option owns selection feedback for accepted paging events and ignores synchronized changes; setup and layout remain silent. Size containment prevents old canvas
dimensions from determining the next flex layout. Embedded Sleep removes its duplicate inner vertical padding.

The frame class is applied only to saved board tiles. Chart-library previews, 42px thumbnails, Health overview,
Training and Event Details retain their own sizes and axis defaults. Metric values, benchmarks, source/range
choices, read scopes, persisted settings and MCP contracts are unchanged.

Sleep retains ECharts label-collision protection even when a wide 14-day view initially offers every date. A later
resize can hide colliding labels without waiting for a data/theme update; recorded bars and values remain unchanged.

Health category chips retain the existing single-row overflow rail. `ChartSourcePickerComponent` keeps source attribution beside the latest value in owner Health/HRV tiles and their previews. Sleep overview places the picker in its date-control row when there are alternatives; its renderer already includes provider attribution. A sole selected source is plain text. Alternatives open a shared `qs-menu-panel` Material menu with wrapped full provider/account and reading details, checked state, keyboard navigation and focus restoration. This nested menu keeps the mobile add-chart sheet open. `chart-source.helper.ts` shortens only the visible label; identities and full provenance remain unchanged. Opening owns one selection haptic and makes no data request; the chart owns feedback for an accepted source change. Both renderers receive the workspace's shared Timeline notes context. New metric tiles are removed from public view models before rendering; private Health loading additionally requires a matching signed-in owner. Existing Sleep/HRV public renderers and deterministic homepage examples remain separate from these owner reads.

Dashboard Health range controls use a compact Material button and the shared `qs-menu-panel` menu, matching the source and measurement menus. Menu options spell out the duration and mark the selected range; their width follows the app menu styling rather than the trigger width. Opening owns one selection haptic and makes no data request. A changed range retains the chart handler as its sole feedback/settings owner. Current, unavailable sample-only year and disabled choices remain inert; Material owns keyboard navigation and focus return. This changes presentation only, without Health/MCP reads, metric contracts, consent or stored settings changes on opening.

Health thumbnails reuse completed browser evidence for the same owner, metric, range and source while their visible subscription hydrates. Their latest value uses the existing canonical display string. The inert ECharts sparkline fits the span of recorded points, preserving values, gaps and colors; single readings and zero-valued bars remain visible. Full charts retain their selected date axis. Source options require drawable points in the selected window (or renderable Sleep sessions). A saved missing source retains its identity and displays `Source unavailable` with an explanation. The menu offers available replacements without silently substituting one; with no replacements it remains plain attribution.

The shared Health projection includes recorded Sleep duration/score, average/minimum sleep heart rate, resting heart rate, maximum sleep oxygen and average sleep respiration even without separate Health reference records. Compact labels retain distinctions such as Sleep minimum, Sleep maximum and Nap average; the menu retains the full reading description. Health's provider filters count these readings too. A failed or pending companion source does not hide available readings, and an empty state waits for the relevant bounded reads. See `docs/unified-health-data.md` for the projection and source-separation contract.


## Activity table date navigation

Activities and Dashboard share bounded date navigation: current presets show their names, while shifted and custom
ranges show their dates. The current preset's tooltip and accessible name retain its covered dates. Presets retain
their identity while browsing history; Next period stops at the current window and is disabled there or beyond it.
Off-cycle historical ranges land on the current window without overshooting it. Current period restores the live window. All dates retains the existing
confirmation and disables
period navigation. Custom dates use inclusive calendar days, including across DST. Activities stores history anchors
in the URL; Dashboard stores validated navigation metadata alongside its compatible numeric date-range preference.
See [event summary reads](event-summary-reads.md) for query boundaries, rollover and save-failure recovery.

The additional controls and shared date resolution measure 14.81 MB of total production scripts. Beta and production
therefore share a 14.82 MB `allScript` error cap. Initial and warning budgets remain unchanged; this is bundle accounting,
not a runtime performance claim.

## Activities page table layout

The dedicated Activities route opts into `pageLayout` on the shared `app-event-table`, which applies the `page-table`
host class. This removes the embedded panel and vertical height limit, aligns its toolbar with the workspace, and fills
the available page width.
The shell owns vertical scrolling, and the table wrapper retains native horizontal overflow for wide column selections.
The column header scrolls with the activity rows in this layout. An accepted paginator change brings the heading back
into view and focuses the table region. Programmatic resets and restored list state keep their existing scroll/focus
behavior. Dashboard, Calendar and other callers retain the bounded embedded table with its sticky header. Filtering,
sorting, totals, row actions, pagination and saved preferences use the same component and code paths in both layouts.

Period totals are a full-width inline disclosure below the activity table's scroll region, with time, distance and ascent
visible while collapsed. Expanding displays the sport breakdown in the page flow with the same metrics and coverage.
The disclosure uses all matching activities across paginator pages. Its width and vertical scrolling are independent
of the activity columns, including when the embedded Dashboard table owns its own row scrolling.

Saved comparisons and Routes follow the same vertical scrolling model. Their table shells grow with the rows,
keep native horizontal overflow and let vertical wheel and touch gestures reach the page. Saved comparisons
hides the upload panel while keeping the New comparison draft mounted for a return to that section.

## Empty activity tables

The Dashboard table's projected date/sport toolbar uses a content-sized flex basis at the same small-screen breakpoint
where the table stacks its filters. Its desktop width hint must not reserve vertical space above the column headings.
The shared table defaults to Start Date descending using numeric timestamps, including across month/year boundaries
and live arrivals; an explicitly saved sort remains respected.

The shared event table retains its filter controls, icon headings, data rows and saved table preferences in both layouts.
A completed query with no displayed activities renders a compact, surface-free notice below the table's scroll owner;
it does not use the loading shade's error card. Empty date ranges suggest a wider range; sport, text and tag no-matches
suggest changing dates or clearing a filter. All dates without filters uses a neutral message with no wider-range hint.
Connection/upload guidance stays in Dashboard's confirmed first-activity state; connection setup is offered only when
no service is connected. Calendar retains its period-specific empty message and uses the shared filter hint for local
no-matches. Loading, absent
inputs and failed activity reads do not render the notice. Empty pagination is hidden without destroying the shared
paginator or sort instances, so populated results retain their subscriptions and preferences.

Dashboard and Activities project a Material **Change dates** button into the notice. It opens the existing preset
selector or custom-date calendar without applying a range, changing filters, saving settings or fetching activities.
Preset opening owns one selection haptic; custom calendars reuse their existing opened-event feedback. Disabled,
loading and already-open controls are silent. Both controls receive focus before opening, keeping keyboard navigation
and calendar focus return on the stable date field. The notice wraps its action below the copy at phone widths.

MCP impact review: completed-activity presentation only; readers, canonical metrics, stored data, Training plan/workout
contracts, consent and provider actions are unchanged.

### Performance & Power history tiles

The chart library offers Critical power, W′ capacity, Maximum power and Durability as curated presets, plus the
existing `health:vo2_max` preset in Performance & Power. Catalog revision 3 announces these choices without
automatically adding tiles. VO₂ max keeps its Health source/reading identity, privacy and independent date navigation;
there is no duplicate renderer or preset. Existing saved VO₂ max tiles resolve to the performance section.

`dashboard-performance-trend.helper.ts` adapts the existing Training view models. Three capacity tiles share one
`training_power_systems` subscription; Durability shares `training_durability`. The manager uses the same read-only
preview dependencies and deterministic Training examples, with user/example and refresh/error status kept explicit.
`displaySettings.performanceContext` saves an exact capacity activity type or durability context key, independently
per tile. Missing saved contexts stay unavailable instead of silently changing sport. Library edits stage that setting
until Save; card selectors use the existing dashboard configuration persistence and rollback path.
Account context controls stay available when a selected metric has no ready values, so users can choose another
sport without being replaced by an example preview. Example data is used only when no account context is available.
Save-button and theme changes do not restart preview reads; data inputs and owner changes still release subscriptions.
Card saves distinguish a failed write from a completed write whose chart refresh failed, and late completion feedback
is suppressed after the owner or save request changes or the dashboard is destroyed.

The dashboard wrapper owns titles, accessible Material context menus and accepted-action haptics. Existing Training
renderers opt into the shared dashboard plot sizing/alignment contract; their normal Training and public-preview
layouts retain their defaults. Durability fits the tile width, with compact weekly labels on narrow plots. Full manager
previews grow with evidence text rather than clipping it. No raw streams, new calculations or per-tile snapshot
listeners are introduced.

### Independent elevation units

`unitSettings.elevationUnits` selects `ElevationUnits.Meters` or `ElevationUnits.Feet` independently of distance and
vertical-speed preferences. Shared normalization and legacy profile hydration retain metres when absent or invalid.
Settings exposes Elevation under Units & formatting → Customize units; the kilometre/mile presets set metres/feet.
An elevation override makes the preset Custom. Onboarding uses the same preset builder.

All metric surfaces use the existing Sports Lib display boundary through `shared/unit-aware-display.ts`, including
event/route chart axes, headers, tooltips, range stats, calendar period totals, tables, exports and canonical Health
altitude. Raw chart samples, altitude-grade calculation inputs, canonical metric identities and stored JSON stay in
metres. The elevation correction editor uses Sports Lib's unrounded display conversion and converts accepted feet
input back to metres; an unchanged loaded value cannot become a correction merely from changing display units.
Benchmark altitude-error cards and copied summaries convert presentation through the same library conversion, retaining
their decimal precision. Grades, correlations, GNSS errors and stored benchmark results are unchanged. Their small
display map refreshes only when the report or unit settings change.
No activity rewrite, provider send, reparse, derived rebuild or data migration is required.

Both root and Functions pin the published Sports Lib 23.11.0 package with matching lockfile integrity. The shared
display boundary uses its public APIs; no local adapters or node_modules patches are used.

## Shared first-use preferences

`PreferencesSetupComponent` replaces the Dashboard's old Default units action. It uses the same
`settings.appSettings.unitSetupCompleted` marker through `PreferencesSetupService` and the existing
shared `AppUserService.user$` stream. There is no additional backend endpoint, subscription, or polling.
Only explicit `false` after completed onboarding and required policies invites setup; legacy accounts
without the marker and completed accounts remain quiet. Starting intent never chooses a preset.

Only the owner's Dashboard renders the invitation, after its first-activity actions. The component requires
the Dashboard owner's UID and checks it against the current account. Keep it out of the app shell so that
plan selection, provider authorization and the wait for the first workout stay focused on setup.

Review opens a Material dialog, bottom-aligned on phones, with current saved preferences. Presets preserve
independent weight units and week start; custom multi-unit choices remain intact until explicitly changed.
Only changed unit/appearance fields and the completion marker are merged. Keep defaults and the invitation's
close action write only completion; canceling the dialog does not complete setup. A failed save retains the
invitation and draft for retry. A shared busy state blocks duplicate actions; account revisions fence late writes
and dialog loads. Completion elsewhere closes an idle review through the existing user stream; an in-flight local
save finishes its feedback and regional-format handling before closing, even if its completion snapshot arrives first.

The optional Training thresholds shortcut opens the existing editor over the unsaved preferences draft, using
the saved account units. It changes no Training calculations, planning rules, provider action, or MCP contract.
A late-loaded editor is not opened if the parent has started closing, even before its exit animation finishes.
Regional formatting uses the existing cache/reload flow after a successful save. UI controls use Material and
CompactSelect with the shared overlay theme and one haptic owner per accepted interaction.

### Admin introductory trial controls (2026-11-16)

The isolated `37eee959b` develop baseline, built with the same dependencies, measured 15.13 MB of total scripts,
32.97 kB above the existing 15.10 MB cap. The billing-policy feature measures 15.15 MB, 46.24 kB above that cap:
a 13.27 kB addition for the lazy Admin controls and shared offer validation/rendering. Beta and production
shared a narrow 15.16 MB total-script cap on the feature branch. Integration retains develop's existing
15.20 MB allowance documented above. Initial-load and warning caps are unchanged; the feature's initial bundle stays
1.42 MB (337.78 kB estimated transfer, versus 337.80 kB for the baseline). These are compiled bundle measurements,
not claims about runtime latency. Public trial policy uses one-time reads, without polling or a new listener.
