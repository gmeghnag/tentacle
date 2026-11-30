# eval/android-parity — Ship the phone app on Android at parity with iOS

> **Status:** context · review (eval — no code)
> **Branch:** none — an `eval` is committed directly to `main` (AGENTS §10)
> **Size:** M · **Blast:** contained (doc only) · **Suited:** Opus
> **Changelog:** none (an eval ships nothing)

## Context

*— claude-opus-5-5, 2026-11-30*

### The question

What does it take to ship `apps/mobile` on Android at parity with the iPhone
app — how much of the code runs unchanged, what must be rebuilt, what the gates
and the store cost — and in what order should it be done, if at all?

The owner asked for this eval on 2026-11-30 (`TODO.md` item `eval/android-parity`).
The original mobile decision left Android open: "Android stays open (shared UI
and logic; extra work only in push and testing), not in v1"
(`docs/eval/mobile-app.md:55-56`, again in the after-v1 list at `:197`).

### Method and its limit

No Android SDK, `adb` or emulator is installed on this Mac, and nothing was
installed (ask-first rule). **Every claim below comes from reading code and
docs, so none of it has been run on Android.** Where a claim needs a device to
confirm it, it is marked **[verify A1]**. Slice A1 exists to turn those marks
into measurements. No repro was run: an eval carries no code, and the only
useful repro is A1 itself.

### Today (evidence)

- **No Android project.** Native folders are generated (CNG): `apps/mobile/ios/`
  is gitignored (`.gitignore:37`), and no `android/` exists. `app.json`'s
  `android` block holds only the adaptive-icon assets (`apps/mobile/app.json:82-88`).
  It sets no `package` id, no `googleServicesFile` and no permissions. The only
  other Android key is `recordAudioAndroid: false` (`app.json:56`).
- **Android-aware code paths that exist:** every sheet/modal sets
  `onRequestClose`, so the hardware Back key closes them (`ui/ActionSheet.tsx:47`,
  `screens/RenameSheet.tsx:33`, `screens/SelectTextSheet.tsx:39`,
  `screens/ActivitySheet.tsx:324`, `screens/WorkflowNew.tsx:41`,
  `screens/transcript/MediaViewer.tsx:70`, chart/diagram full screens). The lock
  deliberately swallows Back (`screens/LockGate.tsx:205`, `onRequestClose={() => {}}`).
  There are also keyboard and `KeyboardAvoidingView` branches
  (`screens/SessionScreen.tsx:829-830,2003`, `RenameSheet.tsx:39`,
  `ActivitySheet.tsx:338`), and three local modules degrade on purpose
  (see the table below).
- **No mobile CI lane.** CI installs the full workspace only to typecheck
  `apps/mobile` (`.github/workflows/test.yml:5-7`). The build job filters mobile
  out (`build.yml:52`). The mobile e2e gate runs locally, on iOS simulators only
  (`apps/mobile/e2e/README.md:7-17`, `scripts/e2e-gate.sh:25-32`).

### Shared code: what runs unchanged

The app's logic is TypeScript in pure modules (AGENTS §7): the protocol client,
Noise pairing, outbox, resync, sheet plans, haptic rules, notification
dispatch, and the push opener `openPush`. `openPush` is pure `@noble` code
(`packages/transport/src/push-seal.ts:28-32`), already used by the app in
`src/notification-action.ts:32`. None of these is platform-specific.
Navigation uses `react-native-screens` `formSheet` (`src/sheet-plan.ts:150-174`),
which has an Android implementation (a bottom sheet). Its detent behaviour on
Android is **[verify A1]**. The UI is about 75 Maestro flows
(`apps/mobile/e2e/flows/`), and **none of them contains a `platform:` condition**.
They are written for one OS, but nothing in the YAML forbids running them on
Android.

**Estimate (to measure in A1):** most of `src/` runs unchanged. What breaks is
concentrated in about 10 seams, each named below.

### Dependency classification

Legend: **OK** works on Android as is · **CFG** needs an Expo config key or
plugin · **FIX** small JS change · **REWRITE** native rewrite · **NONE** no
Android equivalent (the user-visible fallback is given).

| Dependency / part | Where | Class | Notes |
|---|---|---|---|
| `expo`, RN 0.88, `react-native-screens`, `-safe-area-context`, `-svg`, `-webview`, `@react-navigation/*`, `marked`, `highlight.js`, `@noble/*` | `package.json:7-40` | OK | Cross-platform. RN 0.88 / SDK 58 targets edge-to-edge on Android (see keyboard risk). |
| `expo-camera` (pairing QR, photo) | `app.json:51-58` | CFG | Plugin already present. Android CAMERA permission is added by the plugin. |
| `expo-image-picker`, `-document-picker`, `-image-manipulator`, `-file-system`, `-clipboard`, `-crypto`, `-font`, `-application` | `package.json` | OK | `expo-application`'s `getIosPushNotificationServiceEnvironmentAsync` is iOS-only (push row). |
| `expo-haptics` | `src/haptics.ts` | OK | `impactAsync` / `selectionAsync` / `notificationAsync` map onto the vibrator. They feel coarser than the iPhone's Taptic Engine (cosmetic). |
| `expo-blur` | `package.json:16` | OK/FIX | Android blur is weaker or a tint. Glass surfaces look flatter **[verify A1]**. |
| `expo-symbols` (EVERY icon) | `src/ui/Icon.tsx:7,103,112` | **FIX** | The installed 58.0.5 renders Android only for `name={{ios, android}}` (`build/SymbolModule.types.d.ts:8-11`, Material Symbols). `Icon.tsx` passes a bare SF name, so on Android **every icon draws the empty `fallback` box** (`Icon.tsx:112`). Fix: one `IconName → AndroidSymbol` map in `Icon.tsx` (≈55 names). |
| Mono font `"ui-monospace"` | `src/theme.ts:352-356` | **FIX** | An iOS-only alias. On Android it falls back to the proportional default, which breaks code blocks, tool rows and chart label maths (`chart-layout-kit.ts:198` assumes SF Mono's advance). Fix: `Platform.select` to `"monospace"`, plus an advance-ratio entry. |
| RN `Switch` | `screens/SettingsScreen.tsx:370`, `ToolsSheet.tsx:79`, `CommandsSheet.tsx:218`, `PermissionSheet.tsx:122`, `BrowserPage.tsx:61` | OK/FIX | Renders a Material switch. Set `trackColor`/`thumbColor` from the palette so the theme reads. Cosmetic. |
| `expo-secure-store` (device Noise key, computers, push key) | `src/secure-kv.ts:21-64` | CFG | Works: an AES key held in Android Keystore encrypts SharedPreferences. `keychainAccessible` and `accessGroup` are iOS-only (`SecureStore.d.ts:84-92`) and ignored. Needs `android.allowBackup: false` (see Security). |
| `expo-local-authentication` (app lock) | `src/lock-auth.ts:24-30,91-96` | OK | BiometricPrompt with device-credential fallback (`disableDeviceFallback: false`). Labels come from `lock-screen.ts` `biometryFrom`, so check the face/fingerprint wording **[verify A1]**. |
| `expo-screen-capture` app-switcher cover | `src/switcher-cover.ts:38-40` | **NONE as is** | `enableAppSwitcherProtectionAsync` is `@platform ios` (`ScreenCapture.d.ts:~65`). The Android analogue is `FLAG_SECURE` (`preventScreenCaptureAsync`), which ALSO blocks screenshots and screen recording. Fallback: owner decision Q4. |
| `expo-notifications` | `src/notifications-expo.ts:2`, `push-expo.ts:167` | CFG + REWRITE (push) | Categories with text-input actions exist on Android (RemoteInput, `notification-categories.ts:52-87`). The push path is described in its own section below. |
| `tentacle-speech` (dictation, read-aloud) | `modules/tentacle-speech/expo-module.config.json` (`platforms: ["apple"]`) | NONE (today) → REWRITE (later) | Already degrades: `SPEECH_PORT` is null and the mic/speaker buttons are hidden (`src/speech-native-expo.ts:7-10,77`). A port is a Kotlin `SpeechRecognizer` (`createOnDeviceSpeechRecognizer`, API 31+) + `TextToSpeech`. It is its own feat. |
| `tentacle-preview` (QuickLook thumbnails, PDF page count) | `modules/tentacle-preview` (apple only) | NONE (today) → small REWRITE (later) | Already degrades to plain file cards (`src/preview-native-expo.ts:7-23`). The Android port is `PdfRenderer` + `ThumbnailUtils`. |
| `tentacle-clock` (main-thread "Thinking · N s") | `modules/tentacle-clock` (apple only) | NONE → JS fallback | `src/ui/ClockText.tsx:35-37` falls back to a JS label. The clock may stall while the JS thread is busy (iOS had the same problem before s2). |
| Notification Service Extension | `targets/notification-service/` | **REWRITE** | Swift + CryptoKit HPKE. Android has no NSE: the equivalent is the app's own `FirebaseMessagingService` (push section). |
| Live Activity target | `targets/live-activity/` | NONE | Not shipped on iOS either: only `notification-service` is generated (`app.json:75-79` `match`), and `planLiveActivityRegistration` (`src/live-activity-registration.ts:56`) is referenced only by its test. The closest Android feature is a promoted ongoing notification (Android 16 "Live Updates"). Out of parity scope. |
| `@bacons/apple-targets`, `expo-build-properties` iOS block | `app.json:31-41,75-79` | n/a | iOS-only build tooling. An `android` block (min/target SDK, cleartext) goes into the same `expo-build-properties` entry. |
| Keyboard handling | `SessionScreen.tsx:829-830,2003` | **[verify A1]** | `KeyboardAvoidingView behavior=undefined` on Android relied on `adjustResize`. Under edge-to-edge (mandatory for target SDK 35+), the composer can sit under the keyboard. Flow `23-composer-keyboard` decides this. |
| LAN dial (cleartext) | `app.json:20-23` (`NSAllowsLocalNetworking`) | CFG | iOS allows cleartext to the LAN. Android 9+ refuses cleartext by default, so the direct-LAN path needs a network-security config (`expo-build-properties` `android.usesCleartextTraffic` or a scoped config). The exact dial URL scheme is **[verify A1]**. |

### Push (APNs → FCM)

**How it works today.** The app reads the raw APNs token with
`getDevicePushTokenAsync`, never Expo's push service (decision 19,
`src/push-expo.ts:13-27,167`). It pairs the token with the environment read
from the signature (`getIosPushNotificationServiceEnvironmentAsync`,
`push-expo.ts:2,49-57`) and registers both with the computer over Noise
(`device/push_register`: `token` hex `^[0-9a-f]{64,200}$`, `env`
`sandbox|production`, `key`; `packages/protocol/src/push.ts:103,500,514-518`).
The daemon sends the relay a `push` frame containing only the sealed envelope
(`packages/protocol/src/relay.ts:304,327-335`). The relay wraps it in its own
FIXED `aps` template, `alert` "Open tentacle to see what's new" with
`mutable-content: 1` (`apps/relay/src/apns.ts:28-30,94-110`). The NSE then
opens the HPKE seal (Auth mode, X25519/HKDF-SHA256/ChaCha20-Poly1305,
`push-seal.ts:3-4,18`) with the per-device push key from the shared Keychain
group, and renders the notification.

**What happens on an Android build today.** `getIosPushNotificationServiceEnvironmentAsync`
has no Android value, so `signedPushEnvironment` returns `undefined`. The app
then registers **nothing** (`push-expo.ts:24-27`, "a read that fails sends
NOTHING"). Push is silently off, not broken: Settings should already say so
**[verify A1]**.

**What FCM needs, exactly:**

1. **Protocol** (`packages/protocol`). Add a push service to the registration
   and to the relay frame, e.g. `service: "apns" | "fcm"`. FCM tokens are
   about 150–200 characters of `[A-Za-z0-9_:-]`, so they fail both token
   regexes (`push.ts:103`, `relay.ts:304`, which are duplicated and pinned
   together). The `env` field means nothing for FCM. Two options: a
   discriminated union `{service:"apns", token, env} | {service:"fcm", token}`
   (cleanest, breaking: write a `protocol.d/` note), or optional fields
   (additive). Pre-public rule (§7): pick the union and write the note.
   The relay must also announce a new `ready.features` entry `"push-fcm"`.
   Without it, an older relay would strip the unknown `service` field and send
   an FCM token to APNs, because frames are strip schemas. This is the same
   gate as `"push"` (`relay.ts:323-325`).
2. **Relay** (`apps/relay`). Add an `fcm-client.ts` next to `apns-client.ts`
   that calls FCM HTTP v1: `POST https://fcm.googleapis.com/v1/projects/<project>/messages:send`,
   with an OAuth2 access token minted from a service-account key (an RS256
   JWT exchanged at Google's token endpoint, cached about 55 min, the same
   shape as `createApnsJwtSource`, `apns.ts:146`). The message is
   **data-only and high priority**:
   `{message:{token, data:{tp:<envelope JSON>}, android:{priority:"HIGH", ttl:"<ttl>s", collapse_key:<collapse>}}}`.
   The relay must send **no `notification` block**: that block is the Android
   analogue of `aps.alert` and must never carry daemon text. The data payload
   limit is 4 KB, and the largest envelope bucket (2064 bytes,
   `push.ts:44-62`) fits. Map outcomes onto the existing `push-result`
   statuses: `UNREGISTERED` / `INVALID_ARGUMENT` on the token → `gone`;
   429 / 5xx → `unavailable`; quota → `throttled`. Add relay config for the
   service-account file path, read like `readApnsKeySource` (`apns.ts:287`),
   plus the per-token rate windows the core already keeps
   (`relay-core.ts:79-86`).
3. **Daemon.** Route by `service`. The registration store and the `gone`
   deletion logic are unchanged.
4. **App.**
   - `app.json`: `android.package`, `android.googleServicesFile`
     (`google-services.json`; it holds the Firebase project and app ids, which
     are public identifiers, not secrets, but the owner's), and
     `POST_NOTIFICATIONS` (Android 13+ runtime permission, asked through the
     existing ask flow).
   - `push-expo.ts`: on Android, `getDevicePushTokenAsync` returns the FCM
     token. Skip the environment read and register `{service:"fcm", token, key}`.
   - Replace the NSE with an **Android-only local Expo module (Kotlin)** that
     extends `FirebaseMessagingService`. It runs when a data message arrives,
     even when the app is not running (it does not run after a force-stop, an
     Android rule). It opens the seal and posts the notification with the
     categories' actions. HPKE **Auth** mode in Kotlin: Tink's HPKE is
     Base-mode only, so the realistic choices are BouncyCastle's
     `org.bouncycastle.crypto.hpke` (supports Auth) or a small port. Pin it
     with the RFC 9180 vectors that already pin `push-seal.ts`, mirroring how
     `PushCore` is pinned by `bun run test:swift`.
   - **The cheap variant, with no decrypt step (recommended first, A5a).** The
     relay sends a data message. A minimal service posts the SAME fixed
     placeholder the relay uses on iOS ("Open tentacle to see what's new"),
     with no actions. Tapping it opens the app, which syncs over Noise as it
     already does. This variant never touches a key in the background, keeps
     the F9 boundary (the relay and Google see only ciphertext, and the shown
     text is a constant), and needs no HPKE in Kotlin. It loses the rendered
     title/preview and Approve/Deny/Reply from the shade. Those come with A5b.
     The variant is close to iOS's own `push-placeholder` path (flow
     `push-placeholder.yaml`).

**Decision 19 conflict.** FCM requires the Firebase Messaging SDK and
Google Play services on the device. Decision 19 says "No Sentry / Firebase /
analytics" and targets a "Data Not Collected" label (`docs/eval/mobile-app.md:278-283`).
Messaging is a transport, not telemetry, and Apple's APNs is the same role.
Even so, it adds a Google SDK (Firebase Installations), and the Play Data
safety form must describe it. The alternative is UnifiedPush (a distributor
app such as ntfy): it needs no Google, but most users would need to install
a second app. It could be added later as a second `service`. This is
**owner question Q1**.

### Security (phone-side keys, lock, pairing) and §7

- **Keys.** iOS splits two Keychain access groups so the NSE can read the push
  key but never the Noise device key (`src/push-access-group.ts:1-53`,
  `targets/notification-service/expo-target.config.js`). Android has no
  extension process: the messaging service runs **in the app's own uid**, so
  it can technically read everything the app can. The equivalent boundary is
  **code discipline, not an OS sandbox**: the Kotlin service reads only the
  push key and the directory. Keep the push key in its own store/alias, and
  pin "the service never opens `tentacle.computer.*`" with a source-guard test
  like `pairing-guards.test.ts`. This is a weaker isolation than iOS, but it
  does not violate §7: the phone holds the identity either way, and nothing
  crosses to the pod or the relay.
- **Device binding.** Owner Q3 chose "this device only, after first unlock"
  (`secure-kv.ts:5-10`). On Android, set `android.allowBackup: false` so Auto
  Backup never copies the SharedPreferences. A restored copy would be
  undecryptable anyway, because the Keystore key does not leave the device,
  and would surface as a broken pairing. A hardware-backed (StrongBox / TEE)
  Keystore is typical, but neither is guaranteed on every device. "After first
  unlock" holds: credential-encrypted storage is readable after the first
  unlock, and a push before the first unlock gets the A5a placeholder
  behaviour.
- **Biometric lock.** `expo-local-authentication` uses BiometricPrompt with
  the device-credential fallback, which matches decision 14
  (`lock-auth.ts:6-10`). Android biometrics come in classes: "weak" face
  unlock may be accepted. For the app lock, that is the same trust level as
  the iOS passcode fallback, so it is acceptable. **Do not** use the lock to
  gate Keystore keys; it does not gate them on iOS either (`secure-kv.ts:8-10`).
- **App-switcher cover.** See the table (Q4).
- **Pairing.** The QR scan (`expo-camera`) and the Noise handshake are shared
  TypeScript with no OS trust anchor, so pairing changes nothing on Android.
  The relay path is unchanged. The LAN path needs the cleartext config scoped
  to private ranges, and it stays Noise-encrypted end to end.
- **§7 verdict.** No invariant moves. The relay stays untrusted (it builds the
  FCM message from a fixed shape and only ever sees ciphertext; it must never
  put text in a `notification` block). Permission decisions stay with the
  phone/laptop. The one new trusted party is Google's FCM, in the same role
  Apple's APNs has today.

### Gates

- **e2e lane cost.** Android Studio's command-line tools, an arm64
  `google_apis_playstore` system image (needed for FCM on an emulator), and
  the emulator itself run natively on Apple Silicon (Hypervisor.framework).
  Expect roughly 10–15 GB of disk and a first Gradle build of 10–20 minutes,
  cached afterwards. Maestro supports Android natively (it is Maestro's
  original platform) and already needs Java 17, which the iOS lane installs
  (`e2e/README.md:15-16`).
- **Harness port.** `e2e/run.ts` (2388 lines) is bound to `simctl`/`xcrun`
  in 38 places. Each one has an `adb` analogue:
  - boot / install / uninstall (`:1004-1022`) → `emulator -avd`, `adb install`;
  - Keychain reset between flows (`:1067`) → `pm clear`;
  - Face ID enrolment (`:2360-2362`) → `adb -e emu finger touch 1`
    (fingerprint);
  - appearance (`:974`) → `cmd uimode night yes|no`;
  - push injection (`simctl push`, `push-steps.ts:20`) → a debug-only
    broadcast into the messaging service, or a real FCM send in an opt-in run.

  The flows need small `platform:` branches for system dialogs (permission
  sheets, the biometric sheet, the photo picker) and for flows that are
  iOS-only by nature: Face ID copy, `simctl ui` shots, `22-notify-*` until
  A5b. Use the existing known-bug/quarantine tags, so those flows are listed
  and not counted (`e2e/README.md` "Exit").
- **CI.** There is no mobile e2e in CI today, and an Android lane does not
  have to be the first one. If it is ever wanted, GitHub's Linux runners
  have KVM and run the emulator. GitHub's macOS arm64 runners do not support
  nested virtualization, so the emulator does not run there. The unit and
  typecheck gate already covers `apps/mobile` on both platforms, because the
  code is shared. Recommendation: keep the Android e2e gate local, same as
  iOS.

### Store

- **Account.** A Google Play Console developer account (one-time fee, identity
  verification; an organization account also needs a D-U-N-S number). **A
  personal account created after November 2023 must run a closed test with
  at least 12 testers for 14 continuous days before production access**
  (Google policy at the time of writing; re-check). That is the long pole.
  The internal testing track (up to 100 testers) has no such wait and is
  enough for the owner's own use.
- **Signing.** Play App Signing (Google holds the app signing key). The owner
  keeps an **upload key** (a keystore, backed up off-machine; secrets go via
  env to the build, never argv, mirroring §7's env rule). Builds are local
  (`gradlew bundleRelease` → `.aab`), with no EAS, which matches the
  "no EAS / Apple credentials in their services" stance
  (`docs/eval/mobile-app.md:274-277`).
- **Review.** Required:
  - the Data safety form (FCM → "device or other IDs" processed for app
    functionality);
  - a privacy-policy URL;
  - a content rating questionnaire;
  - `targetSdk` at Play's current floor (API 35 in 2025; check the
    2026 requirement);
  - `POST_NOTIFICATIONS`, `CAMERA` and `USE_BIOMETRIC` permissions declared.

  The camera and microphone declarations must match use
  (`recordAudioAndroid: false` already, `app.json:56`). Play review is
  usually faster than App Review, but a first submission can take days.

### Slices (dependency order, AGENTS §10 sizing; no XL)

| # | Slice | Size · Blast | Suited |
|---|---|---|---|
| **A1** | **Install SDK + first internal build + run the e2e flows that apply.** Install the Android cmdline-tools, an API 36 arm64 Play image and an AVD (owner OK to install). Run `expo prebuild -p android`, add `android/` to `.gitignore`, build a debug APK, then `maestro test` each flow against the emulator with a throwaway driver in `.tentacle/tmp/`. Deliverable: a pass/fail table per flow, plus a defect list that replaces every **[verify A1]** in this eval. No product code (only `app.json` `android.package` + `.gitignore`). | S–M · contained | any model; standard review |
| **A2** | **Portability fixes (JS/config only).** `Icon.tsx` Android symbol map; `MONO` per platform + chart advance; `Switch` colours; cleartext LAN config; `allowBackup: false`; keyboard/edge-to-edge fixes found in A1; `POST_NOTIFICATIONS`. | M · cross-module (theme + Icon are app-wide) | strong model, or a weaker one + mandatory review |
| **A3** | **Android e2e lane.** Platform split in `e2e/run.ts` (adb/emulator), `scripts/e2e-gate.sh --android <avd>`, `platform:` branches in flows, Android-only quarantine tags. | L · contained (test infra) | strong model; fresh-context review (L) |
| **A4** | **Push protocol + relay FCM.** `service` union in `device/push_register` and the relay `push` frame, a `protocol.d/` note, `ready.features "push-fcm"`, relay `fcm-client.ts` (HTTP v1, OAuth service account), outcome mapping, daemon routing. | L · load-bearing (protocol + relay trust boundary) | strong model; mandatory fresh-context review |
| **A5a** | **App FCM, placeholder only.** `google-services.json`, token registration with `service:"fcm"`, a minimal Kotlin messaging service that posts the fixed placeholder. Tap → open → sync. | M · load-bearing (push path, new native code) | strong model; fresh-context review |
| **A5b** | **App FCM, full render.** Kotlin HPKE-Auth open (BouncyCastle, RFC vectors + shared fixtures), render + categories (Approve/Deny/Reply), a source-guard test that the service never reads `tentacle.computer.*`. | M · load-bearing (phone-side keys) | strong model; mandatory fresh-context review |
| **A6** | **Lock/cover parity.** Android biometric wording; the Q4 choice for the switcher cover (`FLAG_SECURE` while locked-eligible, or none); e2e flows 18/19/20/43 green on Android. | S · contained | any model; standard review |
| **A7** | **Release.** Play Console account, upload key, Play App Signing, `.aab` release script, Data safety + privacy policy + rating, internal track. Optional closed test for production. | S (mostly owner time) · contained | owner + any model |
| later | Speech (Kotlin SpeechRecognizer/TTS), previews (PdfRenderer), native clock, Live Updates: each its own feat, not parity-blocking. | M each · contained | — |

**Rough total:** A1 1–2 days · A2 2–3 · A3 3–5 · A4 3–5 · A5a 2 · A5b 3–5 ·
A6 1 · A7 1–2 of work. That is about **3–4 weeks of executor time** for parity
on everything iOS ships except dictation, previews and the native clock.
Store calendar time comes on top: the internal track is immediate; a
personal account's production access is at least 14 days after a 12-tester
closed test.

### Risks

1. **Keyboard/edge-to-edge** in the session composer: the most likely visible
   regression, and only A1 tells its size.
2. **The HPKE Auth-mode port** (A5b): a crypto mismatch shows as a placeholder
   on every push. Mitigated by the shared RFC vectors and by A5a shipping first.
3. **FCM delivery under Doze / OEM battery killers:** a high-priority data
   message is delivered, but some OEMs (aggressive task killers) drop it for
   a swiped-away app. Not fixable by us; the in-app resync covers it.
4. **Two-OS e2e time:** the full suite twice per mobile merge. Mitigation:
   run the Android lane on mobile tasks that touch shared UI only, or as a
   nightly. This is an owner policy choice (Q3).
5. **Decision 19** (Q1) could block FCM outright. Then push on Android is
   either UnifiedPush or none, and the app stays useful in the foreground only.
6. **No Android device** for real-device checks. An emulator does not prove
   biometric hardware, OEM push behaviour, or haptics.

### Recommendation

**Do it, after the current iOS queue and remote-access work, starting with A1
alone.** A1 is cheap (1–2 days, no product code). It replaces this eval's
static estimates with a measured pass/fail table, and its output decides
whether A2 is 2 days or 2 weeks. Then build in the order A2 → A3 → A4 → A5a,
which gives an internally distributable Android app with honest placeholder
push. A5b, A6 and A7 follow when the owner wants it in other people's hands.
Do not start A4 before Q1 is answered.

### Owner questions

- **Q1 — FCM vs decision 19.** Do you accept the Firebase Messaging SDK
  (transport only, no analytics) on Android? Options: (a) yes; (b) no:
  UnifiedPush only; (c) no push on Android for now (foreground only).
  Recommendation: (a), with Analytics explicitly disabled.
- **Q2 — Placeholder push first?** Ship A5a (a fixed "Open tentacle" banner, no
  shade actions) before A5b (full render + Approve/Deny/Reply)?
  Recommendation: yes.
- **Q3 — Gate policy.** Must every mobile merge pass BOTH the iOS and Android
  e2e gates, or is Android run on shared-UI tasks / nightly?
- **Q4 — Switcher cover.** On Android the only analogue also blocks
  screenshots. Options: (a) `FLAG_SECURE` whenever the lock is on; (b) never;
  (c) a setting. Recommendation: (a), matching the iOS intent.
- **Q5 — Play account type and distribution.** Personal vs organization
  account (the 12-tester/14-day closed test applies to new personal
  accounts). Is the internal track enough for now?
- **Q6 — ANSWERED (owner 2026-11-30):** the Android toolchain (SDK, emulator,
  JDK, Studio; ~10–15 GB) is installed on the second Mac (Apple M1 Pro, LAN), the
  Android development environment, never on the main Mac. A1 runs there.
  Nothing was installed for this eval.
- **Q7 — Android floor.** `minSdk` 29 (Android 10) or 31 (Android 12, which
  gives the on-device speech recognizer and modern splash/notifications)?
  Recommendation: 31.

#### Orchestrator recommendations (2026-11-30, owner: «scrivile nell'eval come consigli» — recommendations, NOT yet decisions)

- **Q1 → (a) FCM, transport only, Analytics disabled.** The push payload is already end-to-end encrypted, so Google sees an opaque blob, as Apple does with APNs today: decision 19 (no tracking SDKs) holds in substance. UnifiedPush reaches a small minority; no push at all removes the app's main job (approving from the phone).
- **Q2 → yes, A5a first.** Push on Android in days; the heavy part (Kotlin HPKE decrypt, Approve/Deny/Reply from the shade) follows without blocking.
- **Q3 → iOS gate stays mandatory on every merge; the Android lane runs on tasks that touch shared mobile UI, plus nightly; both in full before every store build** (same principle as the affected-only gates of 25/11).
- **Q4 → (a) `FLAG_SECURE` whenever the app lock is on** (privacy chosen by the user, same intent as iOS); lock off → screenshots work.
- **Q5 → organization account if the owner has (or will have) a company** — the store shows the brand, not a personal name, and the 12-tester/14-day closed test for new personal accounts does not apply; otherwise a personal account and the **internal track only** for now (up to 100 testers, no review).
- **Q7 → `minSdk` 31 (Android 12):** most active devices, the on-device speech recognizer and modern notifications/splash, less fallback code.
- **Order:** after the launch, A1 on the M1 (1–2 days) turns this eval's **[verify A1]** marks into numbers; then A2 → A5a.

*— claude-opus-5-5 (orchestrator), 2026-11-30*

## Implementation

*(empty — an eval; filled only if promoted)*

## Execution

*(empty — an eval)*

## Review

*— claude-opus-5-5, 2026-11-30*

**Verdict: feasible, worth doing, after the current queue, measurement
first.** The shared-TypeScript bet from `docs/eval/mobile-app.md` decision 1
holds in the code. Platform branches are few (6 `Platform.OS` uses), the three
iOS-only local modules already degrade through `requireOptionalNativeModule`,
and the push opener is pure TS. The real work is the push path (protocol +
relay + a Kotlin service), the e2e harness port, and roughly 10 small
portability seams.

Two seams are severe enough to make a naive first build look broken: every
icon is blank (`Icon.tsx:112`), and the mono font is wrong (`theme.ts:356`).
A1 must expect both.

Adversarial notes on this eval itself:

- Every Android behaviour claim is static. The library facts were checked
  against the installed packages (`expo-symbols` 58.0.5 types,
  `expo-screen-capture` and `expo-secure-store` `@platform` tags). The
  runtime claims are not run, so each one is marked **[verify A1]**.
- The FCM payload shape, the Play closed-test policy and the target-SDK
  floor come from public policy as I know it, not from this repo. Re-check
  them when A4/A7 start.
- The claim "the Kotlin service can read every app item" is about the OS. The
  mitigation is a test, not a sandbox: this is a real weakening versus iOS's
  two Keychain groups, stated, not hidden.
- Live Activity is excluded from parity because iOS does not ship it either
  (target not generated, registration not wired). If that changes, parity
  grows by an Android "Live Updates" feat.
