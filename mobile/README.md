# Boardroom Chaos for Android and iOS

The apps are [Capacitor 9](https://capacitorjs.com) shells around `../public`. The native projects are **generated** (`android/` and `ios/` are git-ignored). Everything we customize lives in `scripts/` and `resources/`, so a build is reproducible from a clean checkout.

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
- locks portrait and resizes the layout for the keyboard;
- sets `versionName` from `package.json` and `versionCode` from `BC_VERSION_CODE` (CI uses 20000 + run number, so every build installs over the previous one);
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

## iOS

On a Mac with Xcode: `npm ci && npm run ios:prepare && npm run open:ios`, then add `NSMicrophoneUsageDescription` and `NSSpeechRecognitionUsageDescription` to `ios/App/App/Info.plist` (CI does this) and run. CI builds an unsigned `.ipa` for AltStore or Sideloadly. The no-tools option is Safari → Share → **Add to Home Screen** on the hosted web app.

## Icons

`python3 scripts/make-icons.py` (Pillow) redraws every PNG in `../public/icons` and `resources/android/res`.
