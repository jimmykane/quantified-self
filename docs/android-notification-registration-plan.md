# Android notification device registration

## Desired behavior

When a signed-in user enables notifications in the Android beta APK, the app requests Android permission and registers that installation to the account. **Settings → Notifications** shows the Android device in the same list on web and Android. The user can disable it from either surface, and signing out or switching accounts revokes the old account's registration.

The APK proof of concept in [PR #1089](https://github.com/jimmykane/quantified-self/pull/1089) established that Firebase Cloud Messaging (FCM) can deliver a test to an installed build. That test used a device token directly. An account device record is a separate step. The current [browser notification system](web-push-notifications.md) manages Web Push subscriptions and explicitly clears registrations on sign-out.

## First PR

- Decide how to distinguish Android FCM registrations from browser subscriptions in the account device list. Preserve existing browser documents and scope each native record to the authenticated owner and installation. Prefer owner-scoped Firestore access where Rules can enforce the invariants. Use server-side code only for operations that need it.
- Require an explicit enable action and Android notification permission before registering. Reconcile token rotation for an opted-in installation, handle denied or revoked permission, and prevent an older refresh from recreating a disabled record or writing to a different account. Keep device tokens out of the list UI, logs, analytics, and test fixtures.
- Label the native entry **Quantified Self on Android** and route disable through the existing device management UI. Cover remote disable, sign-out, account switching, and stale records. Keep per-account opt-in and device opt-out decisions explicit.
- Reuse the existing notification test limit and category preferences when wiring delivery. For the first milestone, verify a single-device test and tap routing. Connecting activity, import, and training senders is a follow-up decision after registration and revocation work end to end.

## Approved design and rollout

- Use the existing account root and owner-scoped Firestore access for an Android registration. A new opt-in has a fresh installation ID, while a token rotation changes only its generation and token.
- Reuse the native Capacitor integration from the APK proof of concept on the registration branch. The existing callable takes the installation ID, verifies App Check and loads the active token from the owner's registration.
- See [Android notification registration](android-development.md#android-notification-registration) for the design and selective rollout. Deployments, permission changes in Firebase, and an additional test send each require separate approval.

## Verification to record

- Verify owner-scoped registration and removal, cross-account denial, stale-record rejection, expired-token handling, and safe retry or token rotation with synthetic fixtures.
- Confirm one Android row appears in web and APK Settings after opt-in. Confirm denied permission leaves no active registration. Verify disable, sign-out, and account switching remove access to the prior registration.
- Recheck browser opt-in, browser device management, and test notifications against the existing contract. Use an isolated emulator for Rules and Functions checks.
- After rollout approval, verify one Android test alert with the app backgrounded and confirm a tap opens **Settings → Notifications**. Report delivery and display separately from FCM acceptance.
