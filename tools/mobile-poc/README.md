# Android Capacitor PoC

The debug APK bundles the Angular app with the isolated `demo-qs-mobile` Firebase project. It uses the real activity upload handler and the regular Activity Details map. Keep the Git worktree in a persistent project directory and the AVD in Android's normal AVD directory.

## Start the demo backend

Use Node 22 from the worktree root. The ports in `firebase.mobile-poc.json` let this demo run alongside the normal local web app and its Functions emulator.

```sh
npm ci
npm ci --prefix functions
npm run firebase:tools
npm --prefix functions run build

state_dir="$HOME/.local/share/quantified-self/android-poc"
umask 077
mkdir -p "$state_dir"
npm run firebase -- emulators:start --project demo-qs-mobile \
  --config firebase.mobile-poc.json --only auth,firestore,storage,functions \
  --export-on-exit="$state_dir/firebase"
```

In another Node 22 terminal, create a synthetic account and upload the sample GPX route.

```sh
state_dir="$HOME/.local/share/quantified-self/android-poc"
umask 077
node tools/mobile-poc/seed.mjs --smoke > "$state_dir/demo-login.txt"
npm run firebase -- emulators:export "$state_dir/firebase" --project demo-qs-mobile --config firebase.mobile-poc.json --force
```

After a reboot, add `--import="$state_dir/firebase"` to the emulator start command to restore the saved demo. Read `demo-login.txt` to sign in again if Android requests it.

## Build and run the APK

Use Node 24, Android SDK 37, a JDK, and an Android emulator. Create an AVD named `QS_Mobile_PoC_API_34` using an API 34 Google Play image. Start it with hardware GPU acceleration for Mapbox WebGL.

```sh
emulator -avd QS_Mobile_PoC_API_34 -gpu host
npm ci --prefix tools/mobile-poc
npm --prefix tools/mobile-poc run android -- --install
```

The runner reads the public Mapbox token from `src/environments/mapbox-token.local.ts` in the primary checkout. Set `QS_MOBILE_MAPBOX_TOKEN_FILE` to load a different local public-token file. The runner checks the generated bundle for the token and the Mapbox worker and CSS assets. The workspace's local token file and the generated Android project are ignored by Git.

If the generated Gradle wrapper cannot download its distribution, this checkout also supports the cached Gradle 9.4.1 and Android Gradle Plugin 9.2.1 combination for this debug APK. Set `QS_MOBILE_POC_GRADLE_9_4` to the absolute path of the installed Gradle 9.4.1 executable when both are already cached.

Sign in to **Quantified Self Dev** with the demo credentials, open **Activities**, and select **Amsterdam Park Demo**. Confirm that the basemap and GPX trace both render in Activity Details. The demo ports are forwarded automatically on install.

The WebView sends requests from `https://localhost`. A Mapbox token must be allowed to load tiles from that origin. A successful style request or a visible GPX trace alone does not establish that the basemap loaded. If the background is blank, check the tile responses for HTTP 403 and verify the token's tile access.
