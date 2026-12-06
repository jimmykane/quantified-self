# Android notification device registration proposal

## Desired behavior

When a signed-in user enables notifications in the Android beta APK, the app requests Android permission and registers that installation to the account. **Settings → Notifications** shows the Android device in the same list on web and Android. The user can disable it from either surface, and signing out or switching accounts revokes the old account's registration.

The APK proof of concept in [PR #1089](https://github.com/jimmykane/quantified-self/pull/1089) established that Firebase Cloud Messaging (FCM) can deliver a test to an installed build. That test used a device token directly. An account device record is a separate step. The current [browser notification system](web-push-notifications.md) manages Web Push subscriptions and explicitly clears registrations on sign-out.

## Proposed first PR

- Decide how to distinguish Android FCM registrations from browser subscriptions in the account device list. Preserve existing browser documents and scope each native record to the authenticated owner and installation. Prefer owner-scoped Firestore access where Rules can enforce the invariants. Use server-side code only for operations that need it.
- Require an explicit enable action and Android notification permission before registering. Reconcile token rotation for an opted-in installation, handle denied or revoked permission, and prevent an older refresh from recreating a disabled record or writing to a different account. Keep device tokens out of the list UI, logs, analytics, and test fixtures.
- Label the native entry **Quantified Self on Android** and route disable through the existing device management UI. Cover remote disable, sign-out, account switching, and stale records. Keep per-account opt-in and device opt-out decisions explicit.
- Reuse the existing notification test limit and category preferences when wiring delivery. For the first milestone, verify a single-device test and tap routing. Connecting activity, import, and training senders is a follow-up decision after registration and revocation work end to end.

## Decisions for maintainer review

- Approve the registration storage and ownership design, including what happens when the same phone switches accounts and when a token expires.
- Confirm how the native self-test client from the APK proof of concept will reach this branch. This draft is stacked on the published APK branch. The handoff records the later local self-test commit for targeted reuse.
- Approve any additional dependency separately. The APK proof of concept already verified the Capacitor Push Notifications plugin for the direct FCM test.
- Review the exact Firestore Rules, Functions, or other hosted changes proposed for rollout and approve each deployment separately. The local plan and draft PR authorize review.

## Verification to record

- Verify owner-scoped registration and removal, cross-account denial, stale-record rejection, expired-token handling, and safe retry or token rotation with synthetic fixtures.
- Confirm one Android row appears in web and APK Settings after opt-in. Confirm denied permission leaves no active registration. Verify disable, sign-out, and account switching remove access to the prior registration.
- Recheck browser opt-in, browser device management, and test notifications against the existing contract. Use an isolated emulator for Rules and Functions checks.
- After rollout approval, verify one Android test alert with the app backgrounded and confirm a tap opens **Settings → Notifications**. Report delivery and display separately from FCM acceptance.
