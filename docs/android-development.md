# Android development

The native project lives in `android/` and uses the root `capacitor.config.json`. Build, provisioning, and synthetic demo scripts live in `tools/android/` with their own Node dependencies.

The demo APK connects to `demo-qs-mobile` and uses the real local activity upload handler. The beta APK runs the full Angular app against the hosted `quantified-self-io` Firebase project. The demo and debug beta apps install side by side. The signed distribution build can update an existing release installation on a connected phone. Keep the Git worktree in a persistent project directory and the AVD in Android's normal AVD directory.

## Start the demo backend

Use Node 22 from the worktree root. The ports in `firebase.android-demo.json` let this demo run alongside the normal local web app and its Functions emulator.

```sh
npm ci
npm ci --prefix functions
npm run firebase:tools
npm --prefix functions run build

state_dir="$HOME/.local/share/quantified-self/android-poc"
umask 077
mkdir -p "$state_dir"
npm run firebase -- emulators:start --project demo-qs-mobile \
  --config firebase.android-demo.json --only auth,firestore,storage,functions \
  --export-on-exit="$state_dir/firebase"
```

In another Node 22 terminal, create a synthetic account and upload the sample GPX route. The optional
`--login-file` flag saves the sign-in details to a new private file outside any checkout. Choose a fresh
filename if you seed a second account.

```sh
state_dir="$HOME/.local/share/quantified-self/android-poc"
umask 077
node tools/android/seed.mjs --smoke --login-file "$state_dir/demo-login.txt"
npm run firebase -- emulators:export "$state_dir/firebase" --project demo-qs-mobile --config firebase.android-demo.json --force
```

After a reboot, add `--import="$state_dir/firebase"` to the emulator start command to restore the saved demo. Read `demo-login.txt` to sign in again if Android requests it.

## Build and run the demo APK

Use Node 24, Android SDK 37 (including build-tools 37.0.0), JDK 21 or compatible, and an Android emulator. Set `ANDROID_HOME` to the SDK if it is installed outside the standard macOS location. Create an AVD named `QS_Mobile_PoC_API_34` using an API 34 Google Play image. Start it with hardware GPU acceleration for Mapbox WebGL.

```sh
emulator -avd QS_Mobile_PoC_API_34 -gpu host
npm ci --prefix tools/android
npm --prefix tools/android run android -- --profile demo --install --device emulator-5554
```

The runner reads the public Mapbox token from `src/environments/mapbox-token.local.ts` in the primary checkout. Set `QS_MOBILE_MAPBOX_TOKEN_FILE` to load a different local public-token file. Demo builds with an empty token show a basemap status on Activity Details. The runner verifies the selected token and the Mapbox worker and CSS assets. Generated web assets, APKs and local provisioning files are excluded from Git. Android bundles and APKs use `android-build/` so rebuilding the web app leaves them available.

The checked-in wrapper pins Gradle 9.4.1 and verifies its distribution checksum. The build uses Android Gradle Plugin 9.2.1 with the same version applied to the Capacitor library. For a cached offline build on the Mac, set `QS_ANDROID_GRADLE_9_4` to the absolute path of the installed Gradle 9.4.1 executable.

Sign in to **Quantified Self Dev** with the demo credentials, open **Activities**, and select **Amsterdam Park Demo**. Confirm that the basemap and GPX trace both render in Activity Details. The demo ports are forwarded automatically on install.

The WebView sends requests from `https://localhost`. A Mapbox token must be allowed to load tiles from that origin. A successful style request or a visible GPX trace alone does not establish that the basemap loaded. If the background is blank, check the tile responses for HTTP 403 and verify the token's tile access.

### Android Back

The launcher starts with the guarded Dashboard route. After the existing App Check, session and account gates, a cold
launcher start can resume **Activities**, **Activity Details**, **Routes**, or **Route Details** for the same account.
It uses one versioned snapshot at the app's local WebView origin and expires it after 30 minutes. Only private detail
identifiers and allowlisted list controls and position are saved; signed-out/account-change cleanup removes the snapshot.
Search text and selected tag names are local list preferences. The snapshot drops recognizable pasted links and
credentials; it does not read other app data or send the saved preferences to a server.
An explicit Android link wins, and a live WebView resume keeps the current screen. A missing, old, invalid, or
inaccessible snapshot leaves the normal Dashboard destination. The existing App Check Retry flow is unchanged.

If the WebView is on Login while a session is resolving or returning to Dashboard, it keeps the branded loading screen
visible until navigation finishes. A confirmed signed-out session opens the sign-in form. Account recovery and
onboarding use their existing routes. Android and web use the same
branded startup screen while the account and route load. Resuming a running app keeps the current screen.

Both APK profiles use the same AndroidX Back callback. Android handles the visible keyboard first. Each committed Back dismisses one layer. Material handles Escape first, followed by the navigation drawer, then the most recently opened temporary panel or map popup. With no layers, the native callback checks the current and previous origins and uses `history.back()` to traverse one in-app entry, including a restored list before the first tap. A cancelled gesture leaves the app state alone. Completing sign-in starts a new WebView history at the first signed-in screen. With no overlay or previous in-app entry, Android handles the Back gesture and its preview.

During onboarding, Android Back follows the visible Back control for tour chapters and policy review. The first chapter and starting-point screen leave Back to the shell. A pending policy save consumes Back without leaving the form.

The Android WebView and mobile web share progressive loading and history restoration. With a saved activity open,
its summary can finish ahead of the map and charts. Back restores the list filters, page and scroll position after
the rows load. Test this with a filtered Activities list and with a saved route.
On workspace restoration, the first list read gives confirmed rows up to two seconds to replace a partial cached list.
If the network is unavailable, the list still opens and position is limited to the rows available in cache.

Optimized beta and production Hosting builds remove the Android workspace restore paths. The combined build
still measured 3.75 kB above the former 15.37 MB total-script cap for shared code. Both Hosting configurations
use a 15.38 MB cap and retain their existing initial-download limits.

#### Verify a recreated workspace on a signed phone

1. With an authorized test account, filter, page and scroll **Activities**, then open a workout. Use Home to background
   the app and record its PID. First reopen it with the same PID and confirm the screen stays live. Then background it,
   run `adb shell am kill <package>` and confirm with `adb shell pidof <package>` that the process is gone before tapping
   the launcher. Within 30 minutes, check the workout, then Back to the filtered list with its page and position after rows load.
   Repeat with **Routes** and a saved route, and repeat launcher recreation while each list itself is active.
2. With the same valid session, install a higher version code using the same package and signer. In the supported
   snapshot window, verify session and workspace restore without a sign-in flash. Repeat warm Back with an open overlay
   and a cancelled edge gesture. Verify an explicit app link wins over the snapshot.
3. Use authorized synthetic data to cover expired or malformed state, a removed/inaccessible detail, and a different
   account or revoked session. Check the normal Dashboard or existing sign-in flow, and check that slow App Check still offers Retry.
4. Compare the same device, connection and launch scenario before and after the change. Use existing local
   `qs-startup:device-check-start`, `qs-startup:device-check-ready`, `qs-startup:session-ready`, `qs-startup:account-ready`
   and `qs-startup:ready` marks; `qs-startup:workspace-ready` marks the first usable restored summary or list.
   For a non-debuggable APK, use local device timing or a screen recording if WebView marks are not inspectable.
   Record durations and outcomes only, without route identifiers or filter values.

Use the demo account to check both screen edges and the on-screen three-button Back control. Try Back with a focused input in a bottom sheet, an open drawer, on Activity Details after opening it from Activities, and at the first screen after launch. ADB Back key injection can check dispatch. Touch input starting at the system edge also exercises gesture recognition and cancellation. [Android predictive Back](https://developer.android.com/guide/navigation/custom-back/predictive-back-gesture)

### Window appearance

Capacitor applies the native system bar and display cutout insets to the packaged WebView. The native splash and startup window use the same light or dark surface based on Android's theme. The splash shows the mountain mark (`qs_splash_icon`, the launcher artwork with a 21% inset) on that surface and stays up until the web boot screen has painted the same mark, at most 3 seconds. `theme-init.js` adds `qs-android-app` and preloads `assets/logos/app/logo-mark.png` in the packaged WebView only. `WebBackActivity` sets `--qs-android-splash-shift`, half the difference between the gaps below and above the WebView in the window (measured, so it holds whether Capacitor pads for the bars or draws the WebView full screen), and waits until `theme-init.js` has created the preloaded image, so the web mark lands exactly where the native icon was. The native splash exit callback then releases the web startup composition into the center of the viewport, trims the logo's transparent vertical margins and keeps the wordmark, status and metric grid together. Short landscape windows use a smaller mark and spacing; reduced-motion users get the centered layout immediately after the handoff. Recovery content centers independently and remains scrollable. There are no legacy `splash.png` images; keep the two copies of the artwork identical. The app's theme setting (System, Light or Dark) is sent to `WindowAppearance.setNightMode` whenever it changes. On Android 12 and later that sets the per-app night mode, which Android keeps and uses for the splash on the next launch, so the splash matches the app even when its theme differs from the phone's. Before Android 12, `WebBackActivity` applies the saved mode before AppCompat attaches; the system's very first preview frame there still follows the phone. Android 12+ can report the forced mode to the WebView's `prefers-color-scheme`, so `setNightMode` returns the phone's own setting (`systemDark`) and the app uses it while following System. A signed-in user's saved theme arrives after launch, so the first launch on a new device can still switch once. Once the web app loads, its theme sets the native window background and the system bar icon style so the space around the WebView matches the app in portrait and landscape. Check both orientations with light and dark app themes. [Capacitor System Bars](https://capacitorjs.com/docs/apis/system-bars)

## Build and provision the beta APK

Use the persistent local debug keystore for APK updates. Connect your phone by authorized USB or wireless ADB, or start the API 34 Google Play AVD. Use `--device` or `ANDROID_SERIAL` when more than one device is connected.

```sh
npm --prefix tools/android run android -- --profile beta
```

The APK, checksum and build metadata are under `android-build/artifacts/beta`. The app uses the configured local public Mapbox token and connects to hosted Firebase Auth, Firestore, Storage, Remote Config, and deployed Functions over the internet, like `npm run start:functions:prod`. It reuses the web app's navigation, editing, upload, and subscription access rules. Firebase Auth and App Check provide credentials for protected requests. Changes made in the beta APK affect the signed-in account's hosted data.

The app's bundled content runs at `https://localhost`. Shared links and billing return URLs use `https://beta.quantified-self.io`. The packaged app receives updates through APK installs. See [connecting providers](#connecting-providers) for browser authorization and [Android notification registration](#android-notification-registration) for the beta push flow.

Use the debug APK on devices and ADB hosts you trust. Authorized ADB can inspect its app data, and some WebView versions expose DevTools for debug builds.

For first-time setup, switch to Node 22 for the pinned Firebase CLI. With the phone unlocked and authorized in ADB, run the setup command. It verifies the APK signer, installs the APK, writes the device's Firebase configuration, verifies App Check, and opens the sign-in screen. This setup applies to the installation and supports any Firebase account that can sign in to the beta web app.

```sh
node tools/android/android-provision.mjs --install --register-app-check
```

Use `--register-app-check` when you approve enrolling the selected device. The command checks for an existing registration first and makes at most one registration request. To enroll a device, use a gcloud account with permission to register App Check debug tokens. The script handles the token in memory. `--verify-only` checks the APK and Firebase configuration without touching a device.

For regular updates, run the Node 24 build with `--profile beta --install`. A same-signed update preserves the device setup and its App Check registration.

On launch, the beta obtains a native App Check token before Firebase Auth validates the saved WebView session.
Firebase Auth can then restore a valid session across same-signed APK updates at `https://localhost`.
A session that has been cleared or revoked requires sign-in again.

### Sign-in methods

Use the method already linked to your Quantified Self account. Google opens the Android account picker. GitHub opens Firebase's OAuth flow in a browser tab with the beta auth domain `beta.quantified-self.io`. Android exchanges the resulting provider credential with Firebase Auth in the WebView, which stores the app session across relaunches and same-signer updates.

For email sign-in, request a magic link in the APK and tap it on the Android device. The APK requests links on `beta.quantified-self.io` under `/__/auth/links` for its installed package. Register the signer in Firebase and verify that the beta Hosting domain's `/.well-known/assetlinks.json` lists the package and its SHA-256. On a device that did not request the link, enter the email address that received it. Sign out before using a link to switch accounts.

Check Android's domain verification state with `adb shell pm get-app-links io.quantifiedself.app` for the signed distribution or `adb shell pm get-app-links io.quantifiedself.mobilepoc.live` for the debug beta. Verify GitHub cancellation and return to the APK, a magic link with the app closed and open, an expired link, and session restoration after a same-signer update. Keep test messages and OAuth credentials out of build and device logs.

### Public Activity links

The signed `io.quantifiedself.app` distribution accepts `https://beta.quantified-self.io/share/event/<owner>/<activity>` from Android. The same link works on the web without the APK or when Android's **Open supported links** setting is off. Comparison shares, private paths, and production links are not included. Incoming links use the existing public resolver and App Check. Neither the launcher intent nor a saved workspace stores the link; on a cold launch, the public route is set before Angular's first navigation. Later deliveries use the same route through the live router.

On a physical Android device, use the [release APK verification](#pr-apks-and-play-release) to check the package and signer against beta's `/.well-known/assetlinks.json`. After installing that verified APK, check `adb shell pm get-app-links io.quantifiedself.app` for the beta host. Tap an approved synthetic share from a messaging app, both from a cold start and an open app, while signed out and as a signed-in non-owner. Test the same URL with supported links disabled, after revoking the share, and on a launcher return after consuming the link. Retest email sign-in and provider return independently.

### Connecting providers

Start a connection in the APK and authorize Suunto, Garmin, COROS, or Wahoo in the browser. The provider sends the browser to the existing beta `/services` callback with its existing redirect URI. Tap **Return to Quantified Self** there. The app uses its signed-in account to finish the connection and opens Connections. Chrome can be signed out of Quantified Self during this flow.

Beta Hosting serves the App Link at `https://quantified-self-io-beta.web.app/android/provider-return` and the matching association at `/.well-known/assetlinks.json`. The association lists the debug beta and signed distribution packages with their respective certificates. If a signer changes, update the beta association and verify the domain again with `adb shell pm get-app-links <package>`.

Roll out after approval. Deploy `stageAndroidProviderReturn`, the four provider authorization-start Functions, their four token-exchange Functions, and `retryPendingServiceDisconnects`. Then publish beta Hosting and distribute the APK. Check the deployed Suunto and Wahoo start and completion endpoints for the `https://localhost` CORS response. Verify that a real Suunto approval and cancellation return to the APK with Chrome signed out of Quantified Self. Exercise a closed app, a repeated ticket, a different QS account, and a web-started connection before expanding device verification to the other providers.

## Android notification registration

In the signed beta APK, turning on **This Android device** in **Settings → Notifications** requests Android
permission and registers that installation to the signed-in account. **Devices** lists **Quantified Self on Android**
on web and in the APK. Turn off the local switch or use **Disable** next to another device.
**Send test** checks the current device. Tapping the test opens Notifications.

Each enabled installation follows the account's category settings even when activity sync alerts are paused.
An account can enable notifications on up to 20 Android devices. If all slots are occupied, go to
**Settings → Notifications → Devices** and disable a phone marked **Uses a device slot**, then retry.
Use **Show more devices** if needed. Older registrations without the enrollment marker do not count toward the limit.
The activity sync switch controls the Dashboard invitation and new activity alerts.
The Dashboard offers the invitation to connected accounts with unasked Android permission after other setup prompts
are cleared. The Android permission request starts when the user selects **Enable on this device**. A single
activity alert opens that workout in the APK. A grouped alert opens Activities.

With **History imports** on in Settings, those same Android devices receive one result for a Suunto, COROS or
Wahoo activity history import, including history selected when connecting. The APK creates the notification channels
when enabling alerts and on the next registration check after an upgrade. Tapping the result opens the
provider’s import details after the existing account and installation checks. A browser selected for the same
import also receives its own alert. See [history delivery and rollout](web-push-notifications.md#android-history-results).
A checked manual activity send goes to the selected browser and enabled Android devices. Unchecked sends stay
silent. Automatic delivery failures, Morning check-in, Training sync, Training send results and Connection issues
use the [same category settings and limits](web-push-notifications.md#shared-delivery-to-registered-devices)
on all registered devices. The first enabled device initializes a missing Morning check-in time zone.

The APK uses the same provisioned Firebase Android app for FCM and App Check. FCM auto-initialization stays off.
The app requests its token after explicit opt-in and reconciles it when the APK resumes. A token refresh can only update an existing registration. Device opt-out, Android
permission loss, sign-out and account switching stop local consent. An offline sign-out can finish while cleanup
is pending. Another account must explicitly opt in after either the old Firestore registration is deleted or FCM
confirms invalidation. An old account's device row can remain until Firestore cleanup is acknowledged. The old
account can remove the row from the web device list.

The private leaf is `users/{uid}/androidPushRegistrations/{installationId}`. Each opt-in uses a fresh installation
ID. Token rotation changes the generation and preserves the installation ID and the existing enrollment marker
`activitySync: true`. On startup or resume, the app checks the signed-in installation, Android permission and
server registration. For an older registration missing the marker, the app refreshes the token if needed and
creates the notification channels. It then calls the enrollment function with the installation ID and current
generation only. This reserves a slot without recreating a remotely disabled registration or prompting again.
Owner-only Firestore Rules validate existing registration updates and bound device-list reads. Impersonated
sessions cannot access the registration. The existing recursive
account deletion removes it. Device tokens must stay out of logs, analytics, screenshots and UI.

The APK calls `sendTestPushNotification` with its installation ID and the Android transport selector. The callable
requires an approved Android beta or distribution App Check identity and `https://localhost`, loads the signed-in owner's active token,
and uses the shared one-per-minute and ten-per-UTC-day test limit. It rechecks the registration before sending
and removes only the attempted generation when FCM confirms that token has expired. The test is fixed text, has a
60-second lifetime, and uses the existing `web_push_enabled` configuration. FCM acceptance and phone display are
separate outcomes. Already accepted messages may still arrive after device disable.

A rollout requires approval for the Firestore Rules, callables and beta Hosting, then a signed APK update. Follow the
[20-device transition runbook](android-notification-device-rollout.md) before deploying bounded senders. Verify
that the callable's runtime service account can send through the project's FCM API before any IAM change or device
test. Apply the Rules first, then deploy the callables:

```sh
npm run firebase -- deploy --only firestore:rules --project quantified-self-io
npm run firebase -- deploy --only functions:enrollAndroidNotificationDevice,functions:sendTestPushNotification --project quantified-self-io
```

With a separately approved live test, verify a single backgrounded Android alert and tap through to Notifications.
Also verify permission denial, web disable, sign-out and switch behavior before using the Android transport for
additional notification categories.

For activity-sync release, follow the [sender rollout](web-push-notifications.md#android-activity-sync-rollout).
On a signed Android build, verify allow and deny on a fresh install, an existing registration after an update, browser opt-in on
the same account, account-wide dismissal, and tap routing for a single activity and a grouped alert with the APK
foregrounded, backgrounded and closed. Also verify category opt-out, Android permission revocation, remote device
disable, sign-out and account switching before broader activation.

## Update the signed APK on a connected phone

With Node 24, the Android SDK, and an authorized ADB connection, run from the worktree you want to test:

```sh
npm --prefix tools/android run android:update
```

This command uses `~/.config/quantified-self/android-release/release.env` for the [existing signing and Firebase inputs](#signing-and-firebase-inputs). On macOS, when the profile has no password file, the command uses the **Quantified Self Android release signing** Keychain item (service `io.quantifiedself.app.android-release-signing`). macOS may ask you to allow access to that item. The password goes directly to the signer in memory. Keep the profile and keys outside Git checkouts.

The command uses the phone's installed version code to choose a higher one, with `QS_RELEASE_VERSION_CODE` as a minimum. It verifies the APK locally, updates the existing installation in place, verifies the installed version, and opens it. If more than one device is connected, add `-- --device <serial>`. Use the separate distribution build for a first install or an APK intended for testers.

The existing Firebase app registration and signing certificate are reused on each update. One branded startup screen
stays visible through device verification, session restore, and the first route render. The metrics appear after a brief
wait, followed by **Starting Quantified Self…** on slower launches. If verification, account loading, or the first
route fails during startup, the screen shows **Retry** below the same wordmark. Retrying starts verification again
and the app resumes a valid saved sign-in session.

The Android entry point moves the initial screen outside the Angular root before bootstrapping. The shell renders
account and route recovery inside that screen and removes it when the first route is ready. The metrics stay
attached throughout pending startup so their animation clock continues across bootstrap.

## Build a signed distribution APK

The `distribution` profile builds the hosted beta Angular bundle with the release application ID and a
non-debuggable Android build. The native Firebase configuration ships in the APK, and the WebView waits for
a reCAPTCHA Enterprise App Check token before restoring Firebase Auth. Installation uses the same package and signing
certificate for every update. Give each update a higher version code.

### Signing and Firebase inputs

Use Node 24 and the SDK from the demo setup. Supply the following environment variables for the build command.
Relative input paths resolve from the directory where you run the npm command.
Keep the signing key, password files and local configuration in a private directory outside all Git checkouts.
Protect the key and its backups before giving anyone a build they will need to upgrade.

| Variable | Value |
| --- | --- |
| `QS_RELEASE_PACKAGE_ID` | Approved distribution application ID |
| `QS_RELEASE_VERSION_CODE` | Positive Android version code |
| `QS_RELEASE_SIGNER_SHA256` | Public SHA-256 fingerprint of the app signing certificate |
| `QS_RELEASE_FIREBASE_CONFIG` | Path to the Firebase Android `google-services.json` for the package in `quantified-self-io`, downloaded after registering the signing certificate's SHA-1 |
| `QS_RELEASE_RECAPTCHA_SITE_KEY` | Public Android reCAPTCHA Enterprise site key registered for this Firebase app |
| `QS_RELEASE_KEYSTORE` | Path to the app signing keystore |
| `QS_RELEASE_KEY_ALIAS` | App signing key alias |
| `QS_RELEASE_KEYSTORE_PASSWORD_FILE` | Path to a private, single-line keystore password file |
| `QS_RELEASE_KEY_PASSWORD_FILE` | Path to the key password file when it differs from the keystore password |
| `QS_MOBILE_MAPBOX_TOKEN_FILE` | Path to the local public Mapbox token file when using a custom location |

```sh
npm --prefix tools/android run android -- --profile distribution
```

The runner writes the APK, file checksum, and metadata into `android-build/artifacts/distribution`.
The metadata records the Git commit and whether the checkout contained uncommitted changes when the build started.
It verifies the release variant, package, version code and certificate SHA-256, and matches the certificate
SHA-1 to the Android Google OAuth entry in the supplied Firebase SDK configuration. Use
`--install --device <serial>` to install and launch on a selected device. After Firebase is ready, install a
second build signed with the same key and verify that the signed-in session restores.

### Enable and verify App Check

Register the approved distribution package as an Android app in `quantified-self-io`, add the signing
certificate fingerprints, and download the Firebase Android SDK configuration. Google sign-in requires the
signer's SHA-1 in the Android OAuth client. Create one score-based Android reCAPTCHA key for that package
with distribution outside Google Play enabled.

```sh
gcloud recaptcha keys create --project=quantified-self-io \
  --display-name='Quantified Self Android' --android \
  --package-names="$QS_RELEASE_PACKAGE_ID" --support-non-google-app-store-distribution
```

In Firebase **App Check**, register the distribution app with **reCAPTCHA Enterprise** and its Android site
key. Use the default token lifetime and risk threshold for the first phone test. The native provider uses this
key to obtain App Check tokens for the WebView through the existing Capacitor bridge. This flow uses Firebase
and Google Cloud and can be tested while Play Console access is pending. Firebase lists the Android provider
as Preview. Verify the signed distribution APK on a physical Android phone because attestation can reject
emulators. Use the private [beta APK](#build-and-provision-the-beta-apk) for hosted data on an emulator or the
[demo APK](#build-and-run-the-demo-apk) for local Firebase data. [Firebase Android App Check setup](https://firebase.google.com/docs/app-check/android/recaptcha-enterprise-provider).

For the first hosted build, verify Google sign-in, session restore, Dashboard, Activities, an activity chart,
and a protected deployed Functions request. Email and provider callbacks need App Links associations for the
distribution package and signer. Android's notification self-test also requires the backend to recognize the
distribution Firebase app ID. Track the Play signing and upload work in the [Play release ticket draft](android-play-release-ticket.md).

## Verify the signed APK before distribution

Run the smoke test on a physical Android phone before distributing a signed APK. Start with the previous
signed release installed and a test account signed in. Use `android:update` for routine local update testing.
For distribution, test the exact APK you plan to upload or share. Build it from a clean checkout with a
version code above the last distributed build. The distribution build accepts `--install --device <serial>`
to test the APK it creates. If the candidate already exists, [verify its signature and version](#pr-apks-and-play-release)
and install it with `adb -s <serial> install -r <path-to-apk>` to preserve the saved session.

1. Confirm the upgrade succeeds in place and the app opens. Fully close the app and reopen it from the launcher.
2. Confirm device verification completes and the app restores the signed-in session.
3. While online, load Dashboard, open Activities, and open an existing activity with a chart.
4. If the release changes App Links, Back navigation, or push notifications, exercise the affected path too.

Record the Git commit, version code and APK SHA-256 from `android-build/artifacts/distribution/build.json`,
the Android version, and the pass or fail result of each step in the release verification notes. If a check fails,
resolve it before distributing the APK. Repeat the smoke on any rebuilt candidate.

## PR APKs and Play release

The Android tooling can verify a release APK against its expected package, version code and public signing
certificate fingerprint. The check rejects debuggable APKs and APKs whose signature the SDK cannot verify.

```sh
npm --prefix tools/android run android:verify-apk -- \
  --apk /path/to/release.apk --package-id "$QS_RELEASE_PACKAGE_ID" \
  --version-code "$QS_RELEASE_VERSION_CODE" --signer-sha256 "$QS_RELEASE_SIGNER_SHA256"
```

The Android demo workflow builds the PR head with Node 24 and publishes the demo APK, checksum and commit metadata. Its Node 22 job checks the isolated Firebase sign-in, GPX upload and Storage download. To use the artifact locally, start the demo backend and reverse its four ports with adb. Android updates require the same signer, so use a separate demo installation or reinstall the demo package when switching between artifacts with different CI debug signers.

The [Play release ticket draft](android-play-release-ticket.md) records the release work for review after Play Console access.
