# Frontend Agent Instructions

Read the [root instructions](../AGENTS.md) first.

Frontend-only rules:
- Give every new/changed `@defer` an eager `@error` using `DeferredLoadErrorComponent` and an allowlisted area.
  Keep these views in external HTML templates, preserve lazy dependencies/SSR placeholders, and verify the rendered
  error state. Recovery must require an explicit user action; never add reload loops or storage clearing.
  `npm run test:workflows` checks template coverage. Use the npm build entry points for deployable artifacts so
  Sentry receives the verified build identity; see `docs/frontend-ui.md#frontend-build-identification`.
- Prefer `CompactSelectComponent` (`app-compact-select`) for short single-choice option sets, following the compact
  Connection History menu style. Keep the visible label, current value, checkmarked `menuitemradio` choices and one
  accepted-change haptic owner. Use the searchable picker below for sport/tag catalogs, and `mat-select` when a real
  Material form-field control/error state is required. See `docs/frontend-ui.md#compact-choice-menus`.
- Read the [Angular conventions](../.agent/rules/rules.md) and [Material rules](../.agent/rules/material-design-strict.md) for affected frontend code.
- When editing CSS or SCSS, use the matching shared spacing, radius, color, and motion tokens from the
  [design system](../docs/design-system.md) wherever they exist. After each round of stylesheet edits, run
  `npx vitest run --project helpers-node src/styles/design-token-guardrail.spec.ts`. Fix regressions before
  committing and include the result in the PR verification notes.
- Use the [test environment rules](../.agent/rules/frontend-test-environments.md) for changed specs and helper runtime imports, and the [date formatting rules](../.agent/rules/date-formatting.md) for date displays or inputs.
- Reuse `ActivityFilterPickerComponent` for searchable sport/tag choices. Use its single-selection mode for one sport,
  and `ActivityTypesMultiSelectComponent` / `ActivityTypesFilterMenuComponent` when sport-family filtering is needed.
  Keep each caller’s supported catalog and validation; do not create another sport-search dialog. See
  `docs/frontend-ui.md#searchable-sport-and-tag-selection` for applicability, selection, accessibility and haptic rules.
- When changing lazy ECharts module registration, update the loader spec's explicit module mocks and registration
  expectations together. Run both `echarts-registrations.helper.spec.ts` and `echarts-loader.service.spec.ts`.
- Non-interactive chart tests must distinguish render lifecycle listeners such as `finished` from input handlers.
  Assert the exact allowed listener set while retaining checks against user interactions, ZRender handlers and editing.
- Use native scrollbars on web and Android, including dialogs, sheets, menus, nested panels, tables and textareas.
  Keep the actual scroll owner bounded and preserve intentional scrollbar-free navigation rails. Verify overflow
  in light and dark themes at phone and desktop widths. Fix overflow at its source so controls remain reachable.
  See `docs/frontend-ui.md#native-scrollbars`.
- When adding a new indexable public page, add it to `sitemap.xml` in the same change. Also verify its `robots.txt`
  policy, SSR/prerender registration, route SEO metadata, public-route handling, internal links, and tests. Deliberately
  exclude non-indexable pages from the sitemap and set their `noindex` policy where applicable.
- When changing public content or sitemap `lastmod` values, update and run `src/firebase-hosting.config.spec.ts` in
  the same change. Retain specific expected dates for each updated page.
  For public SEO title, description or heading changes, update route, content, template, SeoService and production
  prerender expectations together. Keep `tools/public-prerender-metadata.mjs` aligned with the public route content;
  its contract spec runs in Node before release builds. Run `src/app/app.routing.module.spec.ts` plus affected
  content/component and metadata contract specs, then `npm run build-production` to verify actual prerendered output.
- Authenticated product workspace routes, except Settings, must apply the shared `qs-workspace-page` class to their route
  root. Do not add route-local outer width, margin, or padding rules. Settings intentionally uses a centered 800px
  overview layout with one column on desktop and phones. See `docs/frontend-ui.md` for the shell contract.
- Always include the app's haptic feedback in new or changed interactive UI. Reuse `AppHapticsService` and
  `appHapticTap` (exported by `AppChartSharedModule`); never call vibration APIs directly. Audit the whole interaction,
  including mobile selectors, range/source changes, disclosure controls, dialogs, retries, and completed mutations.
- Use selection feedback for accepted user actions and success/error feedback only after the operation actually
  succeeds/fails. Do not vibrate for hydration, background refreshes, typing, disabled actions, or unchanged selections.
  Prefer Material semantic events for selects/toggles so touch and keyboard work. Give each action one feedback owner;
  do not duplicate the directive, handler, router-navigation, or shared ECharts haptics. Reuse the shared chart feedback
  options rather than adding chart listeners. Preserve unsupported-device, reduced-motion, pointer, and rate-limit guards.
- Test feedback with a mocked `AppHapticsService`, including silent initialization/no-op paths and async outcomes.
  Browser emulation can check wiring and layout but cannot prove physical vibration; report device verification honestly.
