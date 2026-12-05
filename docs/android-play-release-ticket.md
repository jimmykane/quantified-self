# Draft ticket — Prepare the Quantified Self Android Play release

**Status** Deferred until Play Console access and maintainer review.

## Deliverable

Produce a signed Android App Bundle for manual upload to Google Play and a signed APK for sideload verification. Confirm the production package ID, target SDK requirement and monotonically increasing version code in Play Console before implementing the release build.

## Implementation and verification

- Add a production Capacitor build with the approved hosted Firebase project, production app identity and Mapbox configuration. Keep the beta signing identity separate.
- Configure Play App Signing and sign the AAB with the approved upload key. Keep private signing material outside all checkouts. Record the upload and Play app-signing certificate fingerprints in the release notes.
- Configure Firebase Google sign-in using the Play app-signing SHA-1 and production App Check with Play Integrity. Obtain approval for the specific registrations and any rollout changes.
- Verify the signed APK on a physical Android device. On a human-uploaded Play internal-track build, verify Google sign-in, session restore, sign-out, App Check and the agreed production smoke flows. Confirm the release uses the approved version, package and signing certificates.

The maintainer reviews this ticket again once Play Console access is available. Release signing and upload require separate approval.
