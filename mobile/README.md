# Boardroom Chaos for Android

The app is a [Capacitor 9](https://capacitorjs.com) shell around `../public`. The native projects are **generated** (`android/` is git-ignored). Everything we customize lives in `scripts/` and `resources/`, so a build is reproducible from a clean checkout.

## Android APK

Requirements: Node 24+, JDK 21, Android SDK (platform 37 and build-tools; Gradle downloads what is missing when licences are accepted).

```bash
cd mobile
npm ci
npm run apk:release        # → android/app/build/outputs/apk/release/app-release.apk
# or: npm run apk:debug     # → .../apk/debug/app-debug.apk
```

`scripts/prepare-android.mjs` runs `cap add`/`cap sync`, then:

- installs the launcher icons (legacy, round and adaptive with a themed-icon layer) and a navy splash screen;
- adds microphone permission plus speech-service visibility for voice, and haptics;
- disables Android backup, so the OpenRouter key never leaves the device;
- exports saved games through the system share sheet (Capacitor Filesystem + Share: Drive, Files, messaging…), because an Android WebView ignores download links; the import picker accepts any file type so `.json` files saved by other apps are not greyed out;
- locks portrait and resizes the layout for the keyboard;
- sets `versionName` from `package.json` and `versionCode` from `BC_VERSION_CODE` (CI uses 20000 + run number, so every build is newer than the last; with stable signing, below, each one installs over the previous one);
- signs release builds with your keystore when `BC_KEYSTORE` is set, otherwise with the debug key so the APK still installs.

### Stable signing (recommended)

Android only installs an update over an existing app when both carry the same signature. Create a key once and store it as GitHub secrets:

```bash
keytool -genkeypair -v -keystore boardroom.jks -alias boardroom -keyalg RSA -keysize 4096 -validity 10000
base64 -w0 boardroom.jks | gh secret set ANDROID_KEYSTORE_BASE64
gh secret set ANDROID_KEYSTORE_PASSWORD     # the store password
gh secret set ANDROID_KEY_ALIAS --body boardroom
gh secret set ANDROID_KEY_PASSWORD          # the key password (often the same)
```

Without these secrets CI still produces a working APK named `…-debugsigned.apk`. Each CI machine has its own debug key, so moving between such builds means uninstalling first: export the game from Settings before you do.

Locally: `BC_KEYSTORE=/path/boardroom.jks BC_KEYSTORE_PASSWORD=… BC_KEY_ALIAS=boardroom npm run apk:release`.

## Voice and the live table on a phone

- **Microphone.** Android asks once, the first time someone taps the mic or switches on *Listen to the table*. The device engine uses the phone's speech service (the Google app on most phones); the cloud engine records in the app itself and sends short clips to OpenRouter.
- **Speech.** Read-aloud answers and announcements use the phone's text-to-speech engine (Settings → Accessibility → Text-to-speech on most phones).
- **Hosting a live table.** The app needs an HTTPS relay, because Android blocks unencrypted connections from the app. Deploy the Cloudflare Worker in [`../relay`](../relay) (see the main README) and enter its address in Settings → Live table → Server.
- **Keep the host in front.** Android pauses a backgrounded app's network after a while, so viewers see *host offline* while the host phone is locked or in another app; the table reconnects by itself when the app comes back. Settings → *Keep the screen on during a game* (on by default) helps. Run the video call on another device, or in split screen.

## Icons

`python3 scripts/make-icons.py` (Pillow) redraws every PNG in `../public/icons` and `resources/android/res`.
