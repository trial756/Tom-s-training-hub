# DIALED for Android

A small Android app around the site, with a home-screen widget.

- **The app** opens the site full screen in Chrome (a Trusted Web Activity). The screens are still the website, so every change to the site reaches the app on the next open, with no new app build needed.
- **The widget** ("Today") shows:
  - readiness, today's session and the week's progress;
  - water against today's target, with +12 / +20 / +30 buttons;
  - the rehab line and the next goal.

  It refreshes every 30 minutes, and after every drink logged on it. Tapping it opens the workout, the run form or Today, whichever is next. A drink tapped with no signal shows at once and is sent when the phone is back online. Each drink carries its own id, so it is never counted twice.

## How it stays put

- **Installed from Google Play**, on a private internal-testing track that only Tom's Google account can see, never listed in the store. Play keeps it updated like any other app.
  - From 2027 Android installs only apps whose developer is verified with Google. A Play developer account is that verification.
- **Google holds the signing key** (Play App Signing). Builds are signed with an *upload key*. If that key is ever lost, Play support resets it, and the app on the phone carries on.
- **Every build is made by GitHub** (`.github/workflows/android.yml`) when `android/` changes on the main branch. Once the secrets below are set, the build goes straight to Play and the phone updates itself.
- **The widget reads one versioned endpoint**, `/api/widget/v1` (`lib/widget.ts`).
  - Fields are only ever added; an older app ignores the ones it doesn't know.
  - A change that can't be additive becomes `/v2`, with `/v1` kept.
  - Tests pin both halves of that contract: `tests/widget.test.ts` for the site and `app/src/test` for the app.
- **Plain platform APIs only**: Android Keystore for the widget key, WorkManager, and Glance. Nothing deprecated.

## The widget key

The widget can't use the browser's sign-in cookie, so it has its own key. That key can only do two things: read the summary and log water.

The key is made on the site's **Connect widget** page (`/widget-pair`) and handed straight to this app. The link names this app's package, so no other app can receive it.

On the phone, the key is encrypted with a key held in the Android Keystore. The server stores only a hash of it.

To cancel it, use **Devices → Home-screen widget → Disconnect**. The widget then shows "Tap to connect".

## One-time setup (Tom)

1. **Make a Google Play developer account** at play.google.com/console. It's a personal account: $25 once, and Google checks your ID.
2. **Create the app**: name *DIALED*, type *App*, *Free*. If Play asks setup questions, answer:
   - no ads;
   - for adults;
   - no data shared with anyone (it goes to your own server).
3. **Make the internal test**:
   1. Go to Testing → Internal testing → Create new release.
   2. Upload the `.aab` file Claude sent.
   3. Save, then roll out.
   4. On the Testers tab, add your Gmail address.
   5. Open the "Join on Android" link on your phone and install the app from Play.
4. **The app-signing fingerprint (done, Dec 2026).** Read it from what Play actually ships: Play Console → App bundle explorer → pick the version → Downloads → **Signed, universal APK**, then `apksigner verify --print-certs` on it. The value shown under Protected with Play didn't match the installs. It lives in `app/.well-known/assetlinks.json/route.ts`. To check on the phone: Settings → Apps → DIALED → Set as default → Supported web addresses. The site should show switched on (verified).
5. **Add the widget**:
   1. Long-press the home screen and open Widgets → DIALED → Today.
   2. Tap the widget's "Tap to connect", then **Connect widget**.
6. **Optional: automatic updates.** Add three secrets in GitHub under Settings → Secrets and variables → Actions:
   - `TTH_UPLOAD_KEYSTORE_B64`: the contents of `upload.jks.base64.txt` that Claude sent.
   - `TTH_UPLOAD_PASSWORD`: the password in the same note.
   - `PLAY_SERVICE_ACCOUNT_JSON`: a Google Cloud service account's JSON key, invited in Play Console (Users and permissions) with "Release to testing tracks" for this app.

   Without these, GitHub still builds and tests the app on every change, but uploading a new version to Play is done by hand.

## Building it yourself

```sh
cd android
./gradlew testDebugUnitTest lintDebug assembleDebug   # tests + a debug APK
./gradlew bundleRelease                               # needs keystore.properties (git-ignored)
```

`keystore.properties` holds `storeFile`, `storePassword`, `keyAlias` and `keyPassword`. CI sets the same values as `TTH_*` environment variables instead.

The site address is `siteUrl` in `gradle.properties`. A build for another deployment can use `-PsiteUrl=…`.
