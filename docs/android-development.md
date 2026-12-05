# Android development

The native project lives in `android/` and uses the root `capacitor.config.json`. Build, provisioning, and synthetic demo scripts live in `tools/android/` with their own Node dependencies.

The demo APK connects to `demo-qs-mobile` and uses the real local activity upload handler. The beta APK connects to the hosted `quantified-self-io` Firebase project for supported browse flows. The two apps install side by side. Keep the Git worktree in a persistent project directory and the AVD in Android's normal AVD directory.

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

In another Node 22 terminal, create a synthetic account and upload the sample GPX route.

```sh
state_dir="$HOME/.local/share/quantified-self/android-poc"
umask 077
node tools/android/seed.mjs --smoke > "$state_dir/demo-login.txt"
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

The runner reads the public Mapbox token from `src/environments/mapbox-token.local.ts` in the primary checkout. Set `QS_MOBILE_MAPBOX_TOKEN_FILE` to load a different local public-token file. Demo builds with an empty token show a basemap status on Activity Details. The runner verifies the selected token and the Mapbox worker and CSS assets. Generated web assets, APKs and local provisioning files are excluded from Git.

The checked-in wrapper pins Gradle 9.4.1 and verifies its distribution checksum. The build uses Android Gradle Plugin 9.2.1 with the same version applied to the Capacitor library. For a cached offline build on the Mac, set `QS_ANDROID_GRADLE_9_4` to the absolute path of the installed Gradle 9.4.1 executable.

Sign in to **Quantified Self Dev** with the demo credentials, open **Activities**, and select **Amsterdam Park Demo**. Confirm that the basemap and GPX trace both render in Activity Details. The demo ports are forwarded automatically on install.

The WebView sends requests from `https://localhost`. A Mapbox token must be allowed to load tiles from that origin. A successful style request or a visible GPX trace alone does not establish that the basemap loaded. If the background is blank, check the tile responses for HTTP 403 and verify the token's tile access.

## Build and provision the beta APK

Use the persistent local debug keystore for APK updates. Connect and authorize your phone for USB debugging, or start the API 34 Google Play AVD. Use `--device` when more than one device is connected.

```sh
npm --prefix tools/android run android -- --profile beta --install --device emulator-5554
```

The APK, checksum and build metadata are under `dist/android-artifacts/beta`. The app uses the configured local public Mapbox token and connects to hosted Firebase Auth, Firestore, Storage, and deployed Functions over the internet, like `npm run start:functions:prod`. The preview exposes Dashboard, Activities and Activity Details. The Firebase SDK attaches the signed-in user's credentials and App Check token to callable requests. Dashboard uses the deployed metrics freshness check, which can queue recomputation when metrics are stale. The preview limits manual edits and uploads and skips automatic Daily Workout Suggestion generation.

Use the debug APK on devices and ADB hosts you trust. Authorized ADB can inspect its app data, and some WebView versions expose DevTools for debug builds.

Switch to Node 22 for the pinned Firebase CLI. Use a gcloud account authorized to read the existing Google-linked Firebase account. The first command checks the APK package and SHA-1 against the Firebase Android registration and checks the Google client configuration.

```sh
node tools/android/android-provision.mjs --verify-only
read -r beta_email
printf '%s\n' "$beta_email" | node tools/android/android-provision.mjs --device emulator-5554
unset beta_email
```

Provisioning reads the one account you specify, checks the installed signer and writes the device configuration in the app's private storage. A fresh device needs an approved App Check debug secret registration for this Firebase Android app. Register that secret privately, then reopen the app and choose the approved Google account yourself. Treat new SHA-1 registrations, App Check registrations, and any hosted changes as separately reviewed actions.

## PR APKs and Play release

The Android demo workflow builds the PR head with Node 24 and publishes the demo APK, checksum and commit metadata. Its Node 22 job checks the isolated Firebase sign-in, GPX upload and Storage download. To use the artifact locally, start the demo backend and reverse its four ports with adb. Android updates require the same signer, so use a separate demo installation or reinstall the demo package when switching between artifacts with different CI debug signers.

The [Play release ticket draft](android-play-release-ticket.md) records the release work for review after Play Console access.
