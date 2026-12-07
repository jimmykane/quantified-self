# Draft ticket — Prepare the Quantified Self Android Play release

**Status** Deferred until Play Console access and maintainer review.

## Deliverable

Produce a signed Android App Bundle for manual upload to Google Play and a signed APK for sideload verification. Confirm the production package ID, target SDK requirement and monotonically increasing version code in Play Console before implementing the release build.

## Implementation and verification

- Review the [existing signed distribution build](android-development.md#build-a-signed-distribution-apk) and confirm the hosted Firebase project, application ID and Mapbox configuration for Play.
- If the Play release must update existing sideloaded installations, use their application ID and import the sideload app signing key into Play App Signing. Sign the AAB with the approved separate upload key. Keep private signing material outside all checkouts and record both certificate fingerprints in the release notes. [Play App Signing](https://developer.android.com/studio/publish/app-signing#app-signing-google-play).
- Verify Firebase Google sign-in with the Play app-signing SHA-1. Review the current Android reCAPTCHA Enterprise provider and Play Integrity for both distribution channels before choosing the Play App Check setup. Obtain approval for the specific registrations and any rollout changes.
- Verify the signed APK on a physical Android device. On a human-uploaded Play internal-track build, verify Google sign-in, session restore, sign-out, App Check and the agreed production smoke flows. Confirm the release uses the approved version, package and signing certificates.

The maintainer reviews this ticket again once Play Console access is available. Release signing and upload require separate approval.
