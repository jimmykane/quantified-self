---
name: security-review
description: Verify Quantified Self Firebase Rules and application authorization when access control or sensitive data handling changes.
---

# Firebase access review

Use the [backend CRUD boundary](../../rules/backend-crud-boundary.md) for ownership and privileged server operations. Compare the changed Firestore or Storage paths with the existing rules and their matching specs in `src/`. A positive access case should have a corresponding denial case for a different owner or missing permission. Check private fields, existing public exceptions and write constraints where affected.

From the repository root, run `npm run test:rules` against the isolated demo project. The [Firebase tooling guide](../../../docs/firebase-tooling.md) covers the pinned CLI. For Functions authorization, exercise the affected callable or transport guard and test scope denial. Check the relevant input boundary, App Check, replay or rate limits when the change affects them. Keep credentials and unrelated private data out of errors and logs. Angular guards and directives control UI visibility. Verify enforcement through the actual Rules or Functions boundary.

Report the checked path and permission, expected denial behavior, tests run and any unverified access paths.
