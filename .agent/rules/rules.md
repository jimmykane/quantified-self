---
trigger: always_on
description: Angular and TypeScript conventions for the Quantified Self frontend.
---

# Angular conventions

Match the owning NgModule or standalone component structure. Prefer current Angular control flow and APIs for new code. Keep OnPush behavior where the component already uses it. Prefer explicit types at API boundaries and narrow external values from `unknown`.

## Reactivity and Naming
- Prefer Angular Signals for local and service state.
- For Angular templates, do not call component methods for derived signal/input state; expose a `computed()` signal, field, or pure pipe instead.
- Use RxJS when stream semantics are required.
- Observables must use `$` suffix; Signals must not.

## Dependency Injection
- Prefer `inject()` for new code.
- Constructor injection is acceptable in existing code paths.

## Zone and External APIs
- Avoid Zone.js-driven behavior fixes (`NgZone.run`, manual change-detection nudges) as a first-line solution.
- Prefer official framework/library APIs for coordination (for example ECharts `connect`, `dispatchAction`, `takeGlobalCursor`, native event contracts).
- If Angular boundary handling is unavoidable, keep it isolated at integration edges and document why the official API path was insufficient.
- Do not introduce new Zone.js coupling in chart synchronization flows when an ECharts-native mechanism exists.
- Reuse shared external-integration controllers/helpers before adding component-local init, resize, or disposal logic.

## Firebase
- Use modular SDK imports (`@angular/fire/*`, `firebase/*`).
- Avoid compat APIs unless required by existing integration.

## UI and Styling
- Use external style files; avoid inline template styles and inline component style arrays.
- Follow Material theming and CSS variable patterns.
- Use `app-service-source-icon` for connected-service logos.
- Use Barlow Condensed for numeric/stat displays unless a component intentionally differs.

## General Coding Rules
- Prefer bailout-first control flow (early returns) over deep nesting.
- Handle nullable values defensively due to loose strictness.
- Avoid `any` casts, especially around Firestore/external payloads.
- Use `BrowserCompatibilityService` for modern API checks before use.
- Extract deterministic chart/data shaping into pure helpers and keep components/directives focused on orchestration and rendering.
- Split files when one unit starts owning multiple concerns such as data shaping, external-library lifecycle, and UI state.
- When the same behavior must work in frontend and functions, prefer shared library code with small environment adapters over duplicated implementations.

For Firestore event and activity persistence, apply the [shared write sanitization rules](firestore-write-sanitization.md).
