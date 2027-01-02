# Design system and design tokens

The goal: a redesign mostly means changing token values, not editing hundreds of component stylesheets. This page
records where the styles stand today, the token layer we are moving to, and the order of the migration.

The visual reference is the **Quantified Self design system** artifact on claude.ai
(`https://claude.ai/artifact/4qKJuB7qMswTVrkD3ZYt2v`, private to the owner until shared). It is built from this
repository at `develop@857962558`. Its token names match the CSS custom properties in the code, so designs made from
it use the same variables as the app. Code stays the source of truth: when a token changes here, refresh the artifact.

## Current state (audit, 2026-12-12)

| Area | Status | Evidence |
| --- | --- | --- |
| Colour | Mostly tokenized | ~2,600 `var(--mat-sys-*)` uses. M3 palettes in `src/styles/_theme-colors-{light,dark}.scss`; app overrides in the `:root` and `.dark-theme` blocks of `src/styles.scss`; `--mat-sys-primary` aliases `--qs-theme-primary`. |
| Colour leaks | Small | ~80 hex and ~110 `rgba()` literals in `src/app/**/*.scss` (18 files contain hex). |
| Typography | Partly tokenized | ~600 uses of `--mat-sys-{body,title,label,headline}-*`, but there are still many raw sizes (`18px` ×54, `20px` ×45, `0.78rem`, `0.82rem`, …) and off-scale weights (650, 750, 550). |
| Spacing | Not tokenized | ~5,600 `px` literals. The most common gaps are 8, 12, 16, 4, 10, 6 and 2px, mixed with rem equivalents. |
| Radius | Not tokenized | 8px ×52, 12px ×48, 999px ×36, 16px ×22, plus 10/14/6px outliers. Only the glass panel (`--qs-glass-panel-radius`) and overlay sections have tokens. |
| Elevation | Mostly flat | `--qs-card-shadow: none` and `--qs-overlay-shadow`, plus a few literal shadows (`.app-header-card` and others). |
| Motion | Not tokenized | `0.2s ease` ×19, plus 120/140/160/180ms variants. |
| Feature-local token sets | Drifting | `--training-inter-*`, `--training-card-*`, `--plan-calendar-*`, `--calendar-*`, `--hero-*` and `--summary-*` are defined in their own components. |

## Target token layer

Add `src/styles/_tokens.scss`, loaded once from `src/styles.scss` before any component styles. It emits plain CSS
custom properties on `:root` and `.dark-theme` only: no mixins, no utility classes. These are the names (all
values in the artifact):

- **Colour:** keep `--mat-sys-*` as the UI colour API. App semantics stay in `--qs-theme-*`, `--qs-status-*`,
  `--qs-overlay-*` and `--qs-glass-panel-*`.
- **Sport colours:** these are owned by TypeScript in `src/app/services/color/app.activity-type-group.colors.ts`,
  because ECharts and maps consume them as strings. The unused CSS `--gradient-*` variables were removed during the consistency audit. Generate any future sport
  gradients from the TypeScript map to keep a single palette.
- **Spacing:** `--space-0-5` (2px), `--space-1` (4), `--space-2` (8), `--space-3` (12), `--space-4` (16), `--space-5`
  (20), `--space-6` (24), `--space-8` (32), `--space-12` (48). The 6px and 10px steps are off-scale: fold them into
  neighbours as each area migrates.
- **Radius:** `--radius-xs` (4), `--radius-sm` (8), `--radius-md` (12), `--radius-lg` (16), `--qs-glass-panel-radius`
  (20), `--radius-pill` (999px), `--radius-circle` (50%).
- **Controls:** shared filter and labeled menu actions use `--qs-control-height` (40px). Coarse-pointer filter and menu actions use `--qs-tap-min` (48px). Chart tile controls keep their reserved compact dimensions.
- **Elevation:** `--qs-card-shadow`, `--qs-overlay-shadow`, `--qs-header-card-shadow`.
- **Motion:** `--motion-duration-short` (120ms), `--motion-duration-medium` (200ms), `--motion-easing-standard`
  (`cubic-bezier(0.4, 0, 0.2, 1)`). The design-system artifact has no motion family, so these are documented in its
  README only.
- **Type:** keep the `--mat-sys-*` type roles. Promote the Training ladder to shared `--qs-text-{base,body,caption,micro,fine}`
  sizes (15/14/13/12/11px, one step smaller on phones). Set numerals through `--qs-font-numeric` (Barlow Condensed).

Dashboard and Event Details charts share the neutral chrome palette in `src/app/helpers/echarts-theme.helper.ts`.
Use the palette for axes, gridlines, tooltip surfaces and text, and zoom/brush controls. Tooltip labels use Inter,
while numeric data labels and values retain Barlow Condensed. Series colours remain owned by the sport, metric,
device, zone and grade colour services.

Feature-local variables may remain for layout values that belong to one component (chart canvas heights, calendar
column gaps), but they must reference the shared tokens rather than literals.

## Migration order

Each step is a separate, reviewable change that must not shift visible pixels unless the step says so. Verify each in
light and dark, at 320px, phone and desktop widths (see the [verification matrix](../.agent/rules/verify-changes-with-tests.md)).

1. **Add `_tokens.scss`** with the values above and wire it into `src/styles.scss`. No consumers yet, no visual change.
   *Done.* `src/styles/_tokens.scss` is loaded before the shared partials, and the compiled global CSS gained only the
   new `:root` block. `src/styles/tokens.spec.ts` (Node project) pins the names, values, the phone text step at
   `$bp-max-640` and the load order. When a token is added or changed, update that spec and this page together.
2. **Shared styles first:** convert `src/styles.scss` and `src/styles/*.scss` (panels, forms, segmented buttons, table
   controls, search, dashboard charts) to the tokens.
   *Done for exact matches.* Spacing properties (`gap`, `padding*`, `margin*`), `border-radius` and `transition` now use
   tokens wherever the literal px, percentage or duration equals a token. After substituting token values, the compiled
   global CSS and the CSS of every component that uses `_table-controls` or `_table-filters` are identical to before
   (the only textual difference is `0.2s` → `200ms`). Left as literals on purpose: rem values (they scale with the
   user's font size, unlike px tokens), off-scale px (6, 10, 14, 40px), the 20px segmented-group radius, negative
   margins and values inside Sass math. Fold those only in a change that accepts a visual difference.
3. **Colour leaks:** replace the remaining hex and `rgba()` literals in `src/app` with `--mat-sys-*` or `--qs-*`.
   This includes the dark-theme `rgba(255, 255, 255, 0.1)` borders, which equal `--mat-sys-outline-variant`.
   *Done for neutrals and broken references* (11 component stylesheets):
   - **No visual change:** unused fallbacks in `var(--mat-sys-*, <literal>)` were dropped, because every
     `--mat-sys-*` colour is always defined. Light/dark literal pairs that equal one token now use that token.
   - **Dark-mode fixes:** `--qs-secondary-text-color`, `--qs-border-color`, `--warn-color` and `--mat-sys-state-hover`
     were never defined, so their black-alpha fallbacks rendered in both themes (dark Routes text and borders were
     near-invisible). They now use `--mat-sys-on-surface-variant`, `--mat-sys-outline-variant`, `--mat-sys-error` and
     `--mat-sys-surface-container-low`.
   - **Bug fix:** `rgba(var(--mat-sys-*-rgb), a)` tints in admin queue stats and the changelog never rendered (no `-rgb`
     variables exist). They are now `color-mix(in srgb, var(--mat-sys-*) a%, transparent)`, so those badges and
     header tints appear for the first time.
   - **Small shifts:** admin text greys (#333, #666, #6b7280 and white at .6–.9) use `--mat-sys-on-surface` or
     `-variant`; hairlines at .05–.12 use `--mat-sys-outline-variant`; tints at .02–.1 use the surface-container steps.
     A computed-style A/B of the public Policies and Pricing pages showed only the dark Policies avatar moving from
     .10 to .08 alpha.

   The follow-up consistency audit moved pricing tier accents, grace-period warning colors, statistic status
   colors, loading surfaces, sticky route headers and shared neutral shadows and borders onto theme roles. The
   benchmark grade scale remains a fixed domain palette, centralized in its report component. Partner brand
   colours, Pro and Basic badge gradients, image masks, vendor map controls, and white glyphs on fixed-colour
   route markers and dark scrims retain their intentional presentation.
4. **Feature areas, one per change:** Training, Calendar, Dashboard and event views, Settings, then public pages.
   Fold the local token sets into the shared ones.
   *Training done* (`src/app/components/training/` and `shared/training-summary/`, 15 stylesheets).
   - Inside the workspace `:host`, `--training-inter-*-font-size` and `--training-numeric-font-family` are now aliases
     of `--qs-text-*` and `--qs-font-numeric`. The workspace's own 640px phone override was removed, because the
     shared tokens step down at the same breakpoint.
   - 198 exact-match spacing, radius and transition literals use tokens. After substituting token values, the compiled
     CSS is identical, apart from one simplification: `var(--mat-sys-corner-full, 999px)` → `var(--radius-pill)`.
     `--mat-sys-corner-full` is never defined, so the 999px fallback was always what rendered.
   - Not changed: `--training-card-*` sizes (rem, Training-specific), the public explorer preview's fixed
     `--training-*` values (it has no phone step), and the literal fallbacks in `var(--training-inter-*, <px>)` used by
     shared summary components outside Training. Switching those fallbacks to `--qs-text-*` would add the phone step
     on other pages, which is a visual change.
   - MCP impact: none. This is a style-only change with no stored data, user actions, routes, MCP tools or public
     contracts involved.

   *Calendar done* (`src/app/components/calendar/**` and `plans/plan-schedule-calendar`, 14 stylesheets).
   - 158 exact-match spacing, radius and transition literals use tokens.
   - `--calendar-volume-stats-column-gap` now points at `--space-2` (day details) and `--space-3` (volume list).
   - After substituting token values, all 13 compiled stylesheets are byte-identical to before.
   - `--plan-calendar-weekend-tint` stays: it's a mix percentage, not a token.
   - MCP impact: none. This is style-only, with no planning data, actions or contracts involved.

   *Dashboard and event views done.*
   - Scope: 25 stylesheets under `dashboard/`, `summaries/`, `charts/`, `header-stats/`, `event/`, `event-table/`,
     `event-search/`, `event-summary/`, `event-actions/` and `event-tags/`.
   - 200 exact-match spacing, radius and transition literals use tokens, some inside fallbacks of local variables such
     as `--event-section-header-padding`.
   - After substituting token values, the compiled CSS is identical. The only textual differences are `0.2s` →
     `200ms`.
   - The public homepage dashboard preview waits for the public-pages step.

   *Settings done.*
   - Scope: the `user`, `user-settings`, `push-notification-settings` and `notification-device-controls` stylesheets,
     plus the Training load and workout power settings panels.
   - 59 exact-match literals use tokens. After substituting token values, the compiled CSS is byte-identical.
   - MCP impact: none. This is style-only, with no settings data, actions or contracts involved.

   *Public pages done* (plus the benchmark report).
   - Scope: 38 stylesheets under `home/`, `public-seo/`, `public-footer/`, `public-pricing/`, `pricing/`, `policies/`,
     `features/`, `help/`, `whats-new/`, `not-found/`, `maintenance/`, `login/`, `tools/` and `benchmark/`.
   - 266 exact-match literals use tokens. After substituting token values, the compiled CSS is identical. The only
     textual differences are `0.2s` → `200ms`.
   - No public copy, routes, metadata or sitemap entries changed, so the SEO and prerender contracts are unaffected.
   - Component styles grow slightly, because `var(--space-3)` is longer than `12px`. They are only under the 6kb
     `anyComponentStyle` warning budget, which many files already exceed, and there is no error budget for component
     styles.

   Remaining literals after step 4 included rem values, off-scale px, Sass math, design-decision colours and
   areas outside these folders. The follow-up consistency audit completed the exact-match migration across
   the remaining app stylesheets. Find them with
   `grep -rnE "\b(2|4|8|12|16|20|24|32|48)px\b" src/app --include='*.scss'`.
5. **Guardrail:** once an area is migrated, add a stylelint rule (or a spec like `src/styles/panels.spec.ts`) that
   rejects new hex, `rgba()` and raw spacing or radius literals in its SCSS.
   *Done* as a ratchet, without a new dependency. `src/styles/design-token-guardrail.spec.ts` (Node project, runs with
   the ordinary frontend unit tests in CI) counts two things per stylesheet under `src/app`, `src/styles` and
   `src/styles.scss`:
   - **Literals a token already covers:** spacing values of 2/4/8/12/16/20/24/32/48px, radii of 4/8/12/16/999px and
     50%, and transition durations of 0.2s/200ms/120ms.
   - **Hardcoded colours:** hex values and `rgb()`/`rgba()` with numbers.

   It ignores comments, custom-property declarations, negative values and Sass math or interpolation. The counts are
   compared with `src/styles/design-token-baseline.json`:
   - A file that goes above its baseline fails, so new code must use tokens.
   - A file that goes below fails until the baseline is lowered, so improvements are locked in.
   - Migrated files are at 0 literals, so in practice they can't regress.

   After deliberately removing literals, or adding an approved exception, regenerate the baseline with
   `UPDATE_DESIGN_TOKEN_BASELINE=1 npx vitest run --project=helpers-node src/styles/design-token-guardrail.spec.ts`,
   and review the JSON diff in the PR.

   Historical starting baseline (2026-12-13): 172 files, 1,447 token-covered literals and 439 colours. Most remaining literals are
   in areas not yet migrated (Plans, Assistant, Services, Onboarding, admin and the plain `.css` component files),
   and many colours are the palette definitions in `src/styles/_theme-colors-*.scss` and `src/styles.scss`.
   **Bundle budget.** Angular compiles component styles into each component's JavaScript, so they count toward the
   `allScript` budget, not a style budget. A token reference is longer than the literal it replaces (for example
   `var(--space-3)` instead of `12px`), and minification keeps both, so step 4 added about 11 kB of unminified
   component CSS. The beta build measured 4.90 kB above the former 15.38 MB total-script cap, so the matching
   beta/production `allScript` error caps were raised to 15.39 MB at that stage. On 2026-12-14, the maintainer
   temporarily raised both total-script error caps to 20 MB. The 1474 kB initial cap and the warning caps are unchanged.
   Later migrations of other areas will add bytes in the same way. Measure them with a beta build before pushing.
6. **Redesign:** with consumers on tokens, a visual refresh is a change to `_tokens.scss` and the M3 seed palettes.
   Mock it up in the design-system artifact first.


### Consistency audit follow-up (2026-12-30)

- The existing shared page shells, heading labels, compact filters, menu and chip controls, disclosures, chart host,
  card surfaces and asynchronous action rows now cover the audited consumers.
- The ratchet has zero remaining exact token-covered values across its scanned stylesheets. Seventy matching Sass
  viewport width queries use the shared breakpoint variables, preserving their numerical thresholds and media conditions.
  Container queries, plain CSS media queries and feature-specific dimensions remain independent where appropriate.
- The only component `::ng-deep` rules allowed by the guardrail are the two scoped rendered-markdown rules, one
  toggle-label inset, two sticky tab-header rules and two statistics tab-body scroll restoration rules. The two
  shared global stylesheets' ineffective deep-selector rules were removed.
- Palette definitions, partner brand colours, the benchmark grading scale, masks and fixed-colour map or scrim glyphs
  account for the remaining guarded colour literals. The baseline prevents new literal debt.
- Training and Calendar presentation changes preserve stored data, actions and public contracts, including the MCP surface.


### Expanded consistency pass (2026-12-30)

- Ordinary app content spacing and radius declarations now use the shared scale, including fixed `rem` equivalents,
  off-scale 6/10/14px values, panel-recipe arguments and feature-local spacing aliases. Off-scale values use the
  nearest appropriate step. One-pixel optical adjustments, negative offsets, computed layout constraints,
  feature-specific dimensions beyond the regular 2–48px scale, and content-relative `em` units retain their role.
- Static Angular templates, including inline component templates, have zero inline `style` attributes. Bound
  presentation values remain for data-driven colours, chart dimensions, map positions and user choices. Generated
  export/clipboard HTML requires self-contained styling; ECharts HTML tooltip helpers and map marker factories
  use their existing shared data-visualization presentation and data-specific colours.
- All component stylesheets and inline Angular styles have zero `!important` declarations. Shared Material theme
  tokens, correctly scoped selectors, the glass-panel shape/outline API and one shared native `[hidden]` rule own the
  applicable behavior. The Material tab scroll-restoration selectors retain their documented scoped integration.
- The Queue Monitor and Financial Overview use the shared statistic palette, metadata typography and layout;
  warning/failure/success values use semantic theme roles. The header uses its shared primary icon action and
  correctly scoped responsive action visibility. Matching activity, data and lap glyph dimensions reference the
  shared icon tokens, while the larger activity identity glyph keeps its intentional size.
- The guardrail now inspects external and inline Angular presentation, regular px/rem spacing and radii, Material
  shape aliases, panel recipes, static style attributes, template colour literals, icon-size inputs, direct property
  self-references and component-level forced overrides. This expanded audit addresses the gaps in the original
  stylesheet-only ratchet. The original colour ratchet continues to cover intentional domain and theme palettes.

## Shared presentation recipes

Component styles use the shared Sass modules in `src/styles/` for presentation that belongs to multiple features. The recipes emit styles within each component's existing Angular style scope. They preserve the current light and dark skins, spacing and responsive behavior.

| Presentation | Shared entry point |
| --- | --- |
| Content panels, card outlines and Material card colors | `_surface-primitives.scss`, `_panels.scss` |
| Dashboard chart layouts, headings and info controls | `_chart-chrome.scss`, `_dashboard-charts.scss` |
| Activity performance chart containers and titles | `src/app/components/event/performance-charts/performance-chart-header.css` |
| Table scrollers, comparison controls and selection bars | `_table-controls.scss` |
| Public page shells, hero copy, headings and provider chips | `_public-layout.scss` |
| Numeric type, supporting text and icon dimensions | `_tokens.scss`, `_typography.scss`, `_icon-primitives.scss` |
| Authenticated workspace shells and navigation | `_layout.scss` |
| Material menu, select, dialog and sheet presentation | `_overlays.scss` |
| Shared header and statistic cards | `_cards.scss` |

Use `panel-surface`, `panel-frame` or `panel-outline` for ordinary custom content panels according to the existing surface and radius. Material cards use the shared card styles automatically. A theme can set `--qs-panel-outline-color` to override ordinary panel outlines. It is intentionally undefined in the current theme so each panel resolves to its existing outline color. Interactive control borders, selection indicators, separators and overlay outlines have their own presentation roles.

Full-page Activities, Saved comparisons and Routes tables use the workspace surface, a 40px header and 1px theme-aware row dividers. Saved comparisons and Routes use the shared framed horizontal scroll shell; their rows can expand for multi-line content and route previews. Embedded Activities tables keep their bounded panel presentation. For panels with established content alignment, `panel-frame` supports an optional outline offset that draws the same theme-aware perimeter without changing the box dimensions.

Filter buttons use `--qs-control-height` for their visible 40px presentation and `--qs-filter-hit-size` for 48px targets at narrow widths or with coarse pointers. `_table-filters.scss` provides the shared text button, date-range shell, icon control and compact search-field styles. Use the date menu for short and custom period selections, searchable activity/facet pickers for larger catalogs, and segmented buttons for persistent view choices. Keep chart controls in their own row when viewport space is narrow.

For CSS typography, use `--qs-font-numeric` for the standard Barlow Condensed stack or `--qs-font-numeric-face` when a component has an explicit fallback. The `--qs-icon-size-{xs,sm,md,lg,xl}` tokens represent 14, 16, 18, 20 and 24px glyph boxes. Use the `size` mixin for equal width, height and font size. Keep accessible button hit areas independent of glyph dimensions.

Use the existing shared components for page headings, compact rows, loading overlays, deferred errors and status content. Component-specific geometry and semantic states stay close to the consuming feature. The global Sass entry point controls theme and stylesheet ordering, with shared modules defining presentation.

### Framed workspace sections

Add `data-section-page` to the existing workspace root to give the page and its surrounding gutters the same canvas. The shared `section-surface` mixin gives sections and adjacent summaries an opaque fill, a perimeter and a shadow. Use `--qs-section-rule` for internal dividers and keep `--qs-section-edge` for the perimeter.

Use the standalone `SectionComponent` (also exported by `SharedModule`) on an `app-section` region for a related heading, actions and content. Keep the route title in its existing `app-page-header`. Inside the frame, the shared page header uses its `section` variant with an `h2`. Supply a unique `headingId` for the label association.

```html
<app-section heading="Calendar" headingId="dashboard-calendar" emphasis="primary">
  <a sectionActions mat-button appHapticTap routerLink="/calendar">Open</a>
  <app-activity-calendar-tile [user]="user" />
</app-section>
```

- Pick one primary section by meaning. Other sections default to secondary. At the top level, both use a short 40 × 2 px colour strip at the start of a continuous divider. Nested secondary headings and card grids keep only the rule so the enclosing section carries the accent. Use `minimal` for an unaccented rule. The shared rules live in `src/styles/_sections.scss`. The active navigation link uses the same `--qs-section-spectrum` stops. Keep the accent decorative and independent of metric state.
- Use `icon`, `eyebrow`, `subtitle` and `note` for context. Project controls with `sectionActions` and optional footer content with `sectionFooter`. The caller owns disclosure, data and events. An empty body leaves the header accessible and hides the rule. A headerless view needs an accessible label on the section.
- Use `flush` for a board that supplies its own spacing. Its direct glass panel shares the frame. Tables keep their scroll owner. Avoid additional section borders, gradients or heading styles in route CSS.
- For a featured reading inside a section, use `app-featured-summary`. Pass a title and up to three preformatted metrics. Project context into `featuredLabel`, `featuredAction` and `featuredCaption`, with the existing chart or map as the body. The layout stacks within narrow containers. Use `layout="map"` with a flush section for a full-bleed map that stacks first. A null title keeps the same map mounted for the all-routes view.
- Prefer `app-section` for standard regions. When a screen needs its existing DOM for focus, scroll ownership or specialised controls, use `data-section-frame="inset"` on the container and `data-section-divider="primary"` or `"secondary"` on its visible heading. A bare `data-section-frame` keeps the container’s own padding. Avoid nesting frames around an already framed panel.
- On public pages, use `data-section-page="public"` to space the sections between the hero and closing actions. For groups of related Material cards, put `data-section-grid` on their parent and `qs-card-plain` on each card. They share the section perimeter and wrap with thin dividers.
- Sign-in, onboarding and the missing-page view can reuse the static Ridgeline illustration with `<app-today-horizon class="entry-panorama" background="ridgeline" [preview]="true" />`. Keep compact setup flows free of the illustration.
- Dashboard uses Calendar as the primary section and keeps the live landscape exclusive to Today. Routes uses the map section. Training follows the active destination. My Tracks keeps the full map viewport and frames its existing peek panels. Keep route guards, active links, drawers, dialogs and sheets in their existing owners.
- Activity and route details share the frame in `app-summary-primary-info`. A comparison without combined metrics skips the divider. Keep the map, charts and data tables in their own regions so fullscreen and scrolling still belong to the controls.
- Dialogs and bottom sheets inherit the shared surface and edge. The global dialog style draws the short accent under `mat-dialog-title`. When a header groups a title with actions, put `data-section-divider="secondary"` on the header instead. The title then skips its own rule. In a management drawer, accent the content title and leave the Back toolbar clear.

Use `appListBack` on list return links. It follows a known parent entry to restore filters and position, and replaces a direct link with its list otherwise. For temporary controls outside Material, bind `(appBackDismiss)` on the view while it is present. Persistent panels use `[appBackActive]` while expanded. Keep inline disclosures out of Back history. Use the shared section's `reveal()` on an explicit selection that updates a distant region, with `tabindex="-1"` on the target.

## Page layout: focused pages

Settings, Connections (`/services`) and Assistant use one centred column, `--qs-page-width-focused` (800px), with 24px (`--space-6`) top spacing and the shared page title style: `--mat-sys-headline-small`, weight 600, line height 1.2, matching `<app-page-header>`. Before this, the three pages used 800, 760 and 920px columns and 24, 32 and 28px titles, so the title jumped between them.

- Settings, Connections and Assistant use `<app-page-header>` directly. Connections projects its provider count into the title row, and Assistant projects its existing help and new-chat actions into the compact header.
- Settings uses Connections-style directory surfaces and an end-positioned Material management drawer, with inline quick preferences and scoped save actions.
- Training plan library and saved-route detail headers use the same component, including their existing back links.
- Workspace pages (Training, Activities, Calendar, Dashboard) share the `qs-workspace-page` shell. Public pages (Help, Integrations, Tools) retain their page-specific layouts.

New focused pages should use `max-width: var(--qs-page-width-focused); margin: 0 auto;` and `<app-page-header>`.

## Safe areas and tap size (mobile apps)

`src/styles/_tokens.scss` defines `--qs-safe-top`, `--qs-safe-right`, `--qs-safe-bottom` and `--qs-safe-left` from `env(safe-area-inset-*, 0px)`, plus `--qs-tap-min` (48px, the Material touch target).

- **Where the safe areas apply:** the shell header (top and sides; skipped below the grace-period banner, which takes the top inset itself), the banner, the page scroll area (sides and bottom), the main side menu (bottom and left), and the bottom sheets and sticky bars that already used `env(safe-area-inset-bottom)`.
- **Why nothing moves today:** `env()` reports 0 until the page sets `viewport-fit=cover` in its viewport meta, and the Android app shell already pads its WebView natively. The iOS app shell will add `viewport-fit=cover`; check the web build on iPhone Safari in landscape when it does, because side insets then apply there too.
- **New fixed or sticky UI** should pad with these tokens instead of raw `env()`.
- **Tap size:** custom tap targets use `min-height: var(--qs-tap-min)` (10 existing 48px targets moved over). Material buttons already provide a 48px touch area.

## Known contrast gaps (kept as-is for now)

- White on `--qs-theme-primary` in light (#2196f3) is 3.1:1. That passes only for large or bold text.
- `--mat-sys-on-primary` in dark (#163440 on #607d8b) is 3.0:1. Prefer `--qs-theme-on-primary` on dark primary fills.
- `--mat-sys-outline-variant` is about 1.3:1 and is decorative only. Use `--mat-sys-outline` for control boundaries.

Decide fixes for these as part of step 6, not during a token-only migration.
