/**
 * Generates (if needed), syncs and customizes the Android project. The android/ folder is a build
 * product: everything we change lives here or in resources/, so `rm -rf android && npm run
 * android:prepare` always reproduces it. Safe to run repeatedly.
 *
 * Env (all optional):
 *   BC_VERSION_CODE       integer versionCode (CI passes the run number); default from the version
 *   BC_KEYSTORE           path to a release keystore (.jks); with BC_KEYSTORE_PASSWORD, BC_KEY_ALIAS,
 *                         BC_KEY_PASSWORD. Without it, release builds are signed with the debug key.
 */
import { execFileSync } from "node:child_process";
import { cpSync, existsSync, readFileSync, writeFileSync, readdirSync, rmSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const mobile = join(dirname(fileURLToPath(import.meta.url)), "..");
const android = join(mobile, "android");
const res = join(android, "app/src/main/res");
const pkg = JSON.parse(readFileSync(join(mobile, "package.json"), "utf8"));
const BG = "#0b1020";

const cap = (...args) => execFileSync(process.platform === "win32" ? "npx.cmd" : "npx", ["cap", ...args], { cwd: mobile, stdio: "inherit" });
const edit = (file, fn) => { const path = join(android, file); const before = readFileSync(path, "utf8"); const after = fn(before); if (after !== before) writeFileSync(path, after); };
const write = (file, text) => writeFileSync(join(android, file), text);

if (!existsSync(android)) cap("add", "android");
cap("sync", "android");

/* ---------- icons and splash ---------- */
cpSync(join(mobile, "resources/android/res"), res, { recursive: true });
write("app/src/main/res/values/ic_launcher_background.xml", `<?xml version="1.0" encoding="utf-8"?>\n<resources>\n    <color name="ic_launcher_background">${BG}</color>\n</resources>\n`);
const adaptive = `<?xml version="1.0" encoding="utf-8"?>
<adaptive-icon xmlns:android="http://schemas.android.com/apk/res/android">
    <background android:drawable="@color/ic_launcher_background" />
    <foreground android:drawable="@mipmap/ic_launcher_foreground" />
    <monochrome android:drawable="@mipmap/ic_launcher_foreground" />
</adaptive-icon>
`;
write("app/src/main/res/mipmap-anydpi-v26/ic_launcher.xml", adaptive);
write("app/src/main/res/mipmap-anydpi-v26/ic_launcher_round.xml", adaptive);
for (const dir of readdirSync(res)) {
  if (dir.startsWith("drawable") && existsSync(join(res, dir, "splash.png"))) rmSync(join(res, dir, "splash.png"));
}
write("app/src/main/res/values/colors.xml", `<?xml version="1.0" encoding="utf-8"?>
<resources>
    <color name="colorPrimary">${BG}</color>
    <color name="colorPrimaryDark">${BG}</color>
    <color name="colorAccent">#34D399</color>
    <color name="splash_background">${BG}</color>
</resources>
`);
write("app/src/main/res/drawable/splash.xml", `<?xml version="1.0" encoding="utf-8"?>
<layer-list xmlns:android="http://schemas.android.com/apk/res/android">
    <item android:drawable="@color/splash_background" />
    <item android:width="168dp" android:height="168dp" android:gravity="center" android:drawable="@mipmap/ic_launcher_foreground" />
</layer-list>
`);
write("app/src/main/res/values/styles.xml", `<?xml version="1.0" encoding="utf-8"?>
<resources>
    <style name="AppTheme" parent="Theme.AppCompat.DayNight.DarkActionBar">
        <item name="colorPrimary">@color/colorPrimary</item>
        <item name="colorPrimaryDark">@color/colorPrimaryDark</item>
        <item name="colorAccent">@color/colorAccent</item>
    </style>

    <style name="AppTheme.NoActionBar" parent="Theme.AppCompat.DayNight.NoActionBar">
        <item name="windowActionBar">false</item>
        <item name="windowNoTitle">true</item>
        <item name="android:background">@color/splash_background</item>
        <item name="android:windowBackground">@color/splash_background</item>
    </style>

    <style name="AppTheme.NoActionBarLaunch" parent="Theme.SplashScreen">
        <item name="windowSplashScreenBackground">@color/splash_background</item>
        <item name="windowSplashScreenAnimatedIcon">@mipmap/ic_launcher_foreground</item>
        <item name="postSplashScreenTheme">@style/AppTheme.NoActionBar</item>
        <item name="android:background">@drawable/splash</item>
    </style>
</resources>
`);

/* ---------- manifest: voice input, no cloud backup of the API key, resize for the keyboard ---------- */
edit("app/src/main/AndroidManifest.xml", xml => {
  let out = xml.replace('android:allowBackup="true"', 'android:allowBackup="false"\n        android:fullBackupContent="false"');
  if (!out.includes('android:windowSoftInputMode')) out = out.replace('android:launchMode="singleTask"', 'android:launchMode="singleTask"\n            android:windowSoftInputMode="adjustResize"');
  if (!out.includes('android:screenOrientation')) out = out.replace('android:name=".MainActivity"', 'android:name=".MainActivity"\n            android:screenOrientation="portrait"');
  for (const perm of ["RECORD_AUDIO", "MODIFY_AUDIO_SETTINGS", "VIBRATE"]) {
    if (!out.includes(`android.permission.${perm}"`)) out = out.replace("</manifest>", `    <uses-permission android:name="android.permission.${perm}" />\n</manifest>`);
  }
  if (!out.includes("android.speech.RecognitionService")) {
    out = out.replace("</manifest>", `    <queries>\n        <intent>\n            <action android:name="android.speech.RecognitionService" />\n        </intent>\n    </queries>\n</manifest>`);
  }
  return out;
});

/* ---------- version and signing ---------- */
const [major, minor, patch] = pkg.version.split(".").map(Number);
const versionCode = Number(process.env.BC_VERSION_CODE) || major * 10000 + minor * 100 + patch;
edit("app/build.gradle", gradle => {
  let out = gradle
    .replace(/versionCode \d+/, `versionCode ${versionCode}`)
    .replace(/versionName "[^"]*"/, `versionName "${pkg.version}"`);
  if (!out.includes("BC_KEYSTORE")) {
    out = out.replace("    buildTypes {\n        release {\n            minifyEnabled true", `    signingConfigs {
        release {
            def keystore = System.getenv("BC_KEYSTORE")
            if (keystore) {
                storeFile file(keystore)
                storePassword System.getenv("BC_KEYSTORE_PASSWORD")
                keyAlias System.getenv("BC_KEY_ALIAS")
                keyPassword System.getenv("BC_KEY_PASSWORD") ?: System.getenv("BC_KEYSTORE_PASSWORD")
            }
        }
    }
    buildTypes {
        release {
            // A real keystore from the environment, or the debug key so the APK still installs.
            signingConfig System.getenv("BC_KEYSTORE") ? signingConfigs.release : signingConfigs.debug
            shrinkResources true
            minifyEnabled true`);
    if (!out.includes("BC_KEYSTORE")) throw new Error("app/build.gradle changed shape: could not add signing config.");
  }
  return out;
});

console.log(`Android project ready: version ${pkg.version} (${versionCode}), ${process.env.BC_KEYSTORE ? "release keystore" : "debug-key"} signing for release builds.`);
