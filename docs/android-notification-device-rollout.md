# Android notification device limit

An account can enable notifications on up to 20 Android devices. Each device follows the account's category settings.
The updated APK completes enrollment for older registrations when the app opens with permission and the original
account signed in. If the account is full, go to **Settings → Notifications** and disable a phone marked
**Uses a device slot**, then retry. Select **Show more devices** if needed. Only registrations with
`activitySync: true` count toward the limit.
A reinstall with the same FCM token takes over that token's most recent installation slot. Older APKs can still
rotate tokens and remove existing registrations. The current enrollment callable handles new and older installations.

## Data and access

- The registration leaves at `users/{uid}/androidPushRegistrations/{installationId}` retain the current schema. The callable requires the signed-in owner, an approved Android App Check identity and the native origin. It checks account existence and the deletion fence in the enrollment transaction. The new APK requests permission and creates channels before calling it.
- The private `users/{uid}/pushState/androidDevices` leaf records schema version 1 and distinct installation IDs. Clients cannot write the list, create an Android registration directly, or add an older installation directly. Owner rotation changes generation and token without changing enrollment. Deletion or FCM expiry removes the registration leaf. Enrollment skips missing registrations and reclaims their slots in the same transaction. Account cleanup removes the list and migration marker recursively with the user.
- A Firestore Rules-only migration cannot discover all current registrations or prove an empty account from a list write. Checking all 20 proposed members also exceeds the per-operation Rules document access limit. The callable's initialization uses an equality query with a Firestore limit of 21 to distinguish a complete list from overflow. Subsequent enrollments validate at most 20 installation paths from the saved list. This needs the existing single-field `activitySync` index, with no new composite or collection-group index. [Firestore Rules limits](https://firebase.google.com/docs/firestore/security/rules-structure#security_rule_limits)
- Selection reads one list and at most 20 registration documents. It resolves duplicate tokens against Firestore commit times and filters history eligibility strictly before the import cutoff, then applies the existing combined delivery cap. Explicit browser choices still get an independent document read. A missing list yields no Android category targets during selection, as expected for accounts that never enrolled. An unsupported or unreadable list, or a missing list when revalidating an already selected Android target, retains the rate-limited diagnostic without account or device details. Browser selection stays available when its reads succeed. Send-time checks require the current list membership, generation and category consent.

## Prepare and dry-run

Use the pinned Firebase CLI and a loopback demo project to rehearse concurrent enrollment and the backfill. Build the Functions package so the script under `functions/lib/functions/src/scripts/` is current.

```sh
npm --prefix functions run build
node functions/lib/functions/src/scripts/backfill-android-notification-devices.js --project demo-functions-ci
```

Run the demo command inside the Firestore emulator environment. A production dry-run is read-only and requires separate maintainer authorization for the exact project and approved external authentication. It prints only aggregate counts for ready, over-limit, invalid, skipped and failed accounts. Apply mode adds versioned lists or a private `pushState/androidDeviceMigration` marker with `needs_device_choice` for overflow. It never removes or rewrites registration documents. Operator access to the marker can identify affected accounts within an approved private support process. Keep account identifiers and tokens out of reports.

The script exits nonzero on overflow, invalid data, or a failed account. After owners explicitly choose devices to remove, rerun the dry-run and then apply. Repeated apply preserves already correct lists and writes no registration data or timestamps. A successfully migrated account's overflow marker is cleared. Unsupported list versions require investigation rather than an automatic overwrite.

## Activation and rollback

1. Rehearse on demo Firestore and signed test hardware. Review an authorized dry-run before scheduling the enrollment transition so affected account owners can choose which devices to keep.
2. Deploy the Rules that close legacy creates and category promotions. Leave existing notification senders running. This step keeps existing registrations and closes those write paths before any backfill attempt.
3. Deploy the isolated `enrollAndroidNotificationDevice` callable and make the compatible APK available through the approved distribution workflow. Any account without a list can enroll through the callable, which builds its list in the same transaction if the existing registrations fit. Publish the compatible Settings UI through its own approved rollout.
4. With separate approval for data writes, run the compiled backfill with the exact approved project and `--apply`. Resolve every overflow through explicit device choice. Do not roll out bounded senders while any overflow, invalid or failed accounts remain. Recheck that Rules still block legacy enrollment and the latest apply reports readiness before changing the senders.
5. Deploy the approved notification senders and their admission Functions together using the selective backend release workflow. Verify a signed Android fresh opt-in, automatic enrollment of an older registration, device 21 recovery, permission/channel denial, token rotation, expiry and settings removal. Check browser delivery and Android tap routing in the same account, and measure production read latency and the sanitized list diagnostic during rollout.

Rollback the bounded senders to the prior approved backend revision before undoing Rules that protect the list. Keep the new callable and Rules in place if compatible APKs are already installed. Any rollback that reopens direct enrollment makes the list incomplete until backfill runs again. Keep the existing registration data and timestamps throughout rollback. A new backfill and readiness check are required before reactivating bounded selection.
