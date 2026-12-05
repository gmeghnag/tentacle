# eval/watch-app — tentacle on the Apple Watch

> **Status:** context · review (verdict below) — Implementation/Execution empty until promoted
> **Branch:** none (an `eval`, committed directly to `main`, AGENTS §10)
> Type: eval · **Size:** M (the eval); built work = 4 slices below, L in total · **Blast:** cross-module (a new native target + a phone-side bridge; no protocol change in step 0–2) · **Suited:** Opus eval; slices: strong executor, fresh-context review on W2 (it touches the approval path)
> **Changelog:** none (an eval)

## Context

*— claude-opus-5-5, 2026-12-05*

**Owner idea (TODO `eval/watch-app`, 05/12):** an Apple Watch app for tentacle. The pixel
mascot on the wrist shows the session state (working / done / waiting for you). A permission
ask gives a haptic alert and Approve/Deny. Push-to-talk dictation sends a prompt into a
session. A Smart Stack widget or a complication.

**The questions decided here.**
1. What already works on the wrist today, at zero cost (step zero)?
2. Should the watch be a **companion** of the iPhone app (keys and the E2E channel stay on the phone) or **standalone** (its own identity and relay link)? Is an approval from the wrist acceptable?
3. How does a native watchOS target live in our Expo app and our TestFlight flow?
4. How does dictation work on the watch, and how fast is it?
5. What are the battery and background limits?
6. What are the slices, in order?

### Evidence (repo, verified 05/12 on `4dcbb5d1`)

- **The push stream already carries the states.** The NSE renders these kinds:
  - `ask`: a Time Sensitive banner with category `tentacle.ask` / `tentacle.ask.reply`;
  - `ask_resolved`, which replaces the ask by collapse id;
  - `turn_failed`, `run_stopped`, `run_done`;
  - `turn_done`, quiet and grouped per session.

  Source: `apps/mobile/src/push-render.ts:117-129,162-248`.

  There is **no push when a turn starts**. "Working" exists only inside the running app, or in a Live Activity.
- **The NSE decrypts on the phone and keeps only display data** (`apps/mobile/targets/notification-service/NotificationService.swift:31-55,87-120`):
  - it writes title, body, category, `userInfo.tn` and the sealed envelope;
  - it is entitled only to the shared `…so.tentacle.app.push` keychain group, never to the Noise device key (`targets/notification-service/expo-target.config.js`, header comment);
  - any failure gives the relay's placeholder with category `""`, so the banner has no buttons.
- **The actions** (`apps/mobile/src/notification-categories.ts:49-95`):
  - **Approve** is `opensAppToForeground: true`. The app then asks Face ID, always, and answers `allow_once` only (decision 14, `docs/feat/mobile-notifications.md:29-30`; `notification-answer.ts` step 1, design at `mobile-notifications.md:283-287`).
  - **Deny** is a background action with no authentication.
  - **Reply…** is a background text-input action with `isAuthenticationRequired`.
  - **Open** brings the app to the foreground.
- **There is ONE answer path.** Every surface (banner, Live Activity) calls `answerDecision` (`apps/mobile/src/notification-answer.ts:147`).
  - It re-opens the sealed envelope with the pinned computer key before it answers (`notification-action.ts:282-370`: an envelope that does not verify is `refuse: unverified`).
  - The Live Activity path is the template for an untrusted tap: the tap carries only `{action, id}`, and the `requestId` and options are re-read from authenticated state (`live-activity-action.ts:1-22`).

  On the daemon, the answer lands in `session/resolve_permission`, and so in the single `PermissionBroker` (AGENTS §7).
- **Build.**
  - `@bacons/apple-targets` 5.0.0 is already our tool. `app.json` scopes it to `"match": "notification-service"` (fix/store-build-no-widget, `docs/fix/store-build-no-widget.md:26-34`), and a test pins the generated list to `["notification-service"]` (`apps/mobile/test/app-config.test.ts:145-169`).
  - The TestFlight pipeline (`.tentacle/tmp/orchestration/run-testflight-0512.sh:37-45`, gitignored) runs `expo prebuild -p ios --clean`, archives with `-destination generic/platform=iOS`, then stops unless `PlugIns/` is exactly `notificationservice.appex` and `UIDeviceFamily` is `Array{1}`.
- **Speech today.** It runs on the phone: `modules/tentacle-speech`, using `SFSpeechRecognizer` with `requiresOnDeviceRecognition` on iOS 18, and `SpeechAnalyzer` on iOS 26 (`modules/tentacle-speech/README.md:11-12`). The permission string promises the owner «audio stays on this iPhone» (`app.json`).
- **Live Activity.** The widget target exists (`targets/live-activity/`), but it is **not built**: it has no SwiftUI `@main`, and it is excluded by `match` (`store-build-no-widget.md:18-20`). Follow-up: `feat/live-activity-widget`.
- **This Mac.**
  - Watch **device types** exist: `xcrun simctl list devicetypes` lists Series 9 41/45 mm, Series 10–12 42/46 mm and Ultra 49 mm.
  - **No watchOS runtime is installed**: `xcrun simctl list runtimes` shows only `iOS 26.5 (23F77)`.
  - The watchOS platform must be downloaded first (`xcodebuild -downloadPlatform watchOS`, several GB). 161 GiB are free, above the 30 GiB floor.

### Evidence (Apple / Expo docs, read 05/12)

- **Forwarding** ([Taking advantage of notification forwarding](https://developer.apple.com/documentation/watchos-apps/taking-advantage-of-notification-forwarding)). The rules apply in this order:
  1. «If the user's iPhone is unlocked and the screen is on, notifications go to the phone.»
  2. «Otherwise, if the Apple Watch is on the user's wrist and unlocked, notifications go to the watch.»
  3. Otherwise they go to the iPhone.

  Background pushes are never forwarded. The page does **not** say whether the NSE output is what the watch shows, nor how category actions behave on the watch. → Step zero measures it.
- **Low-level networking is blocked on watchOS** ([TN3135](https://developer.apple.com/documentation/technotes/tn3135-low-level-networking-on-watchos)). Network framework, streams, `URLSessionStreamTask` and **`URLSessionWebSocketTask`** are allowed only:
  - in an audio-streaming app while it streams;
  - in a CallKit VoIP app during a call;
  - in a DeviceDiscoveryUI listener.

  Otherwise a connection stays `.waiting(ENETDOWN)`. Our relay link is a WebSocket (`apps/mobile/src/connection.ts`, `rn-websocket.ts`).
- **WatchConnectivity** ([sendMessage](https://developer.apple.com/documentation/watchconnectivity/wcsession/sendmessage(_:replyhandler:errorhandler:))). A call «from your WatchKit extension while it is active and running wakes up the corresponding iOS app in the background and makes it reachable». The reverse direction does not wake the watch. `transferUserInfo` is queued and delivered in order. `transferCurrentComplicationUserInfo` allows **50 transfers/day** while the complication is on the active face, else 0 ([remainingComplicationUserInfoTransfers](https://developer.apple.com/documentation/watchconnectivity/wcsession/remainingcomplicationuserinfotransfers)).
- **Independent apps** ([Creating independent watchOS apps](https://developer.apple.com/documentation/watchos-apps/creating-independent-watchos-apps)). Such an app «can't use Watch Connectivity as its main source of data» and must handle its own account setup and its own pushes ([Enabling and receiving notifications](https://developer.apple.com/documentation/watchos-apps/enabling-and-receiving-notifications)).
- **Speech on the watch.** `SFSpeechRecognizer` (iOS, macOS, visionOS) and `SpeechTranscriber` (iOS, macOS, tvOS, visionOS 26) list **no watchOS** ([SFSpeechRecognizer](https://developer.apple.com/documentation/speech/sfspeechrecognizer), [SpeechTranscriber](https://developer.apple.com/documentation/speech/speechtranscriber)). On the watch, only the system text input (dictation through Siri) exists, or recording audio and sending it to the phone.
- **Authentication on the wrist** ([LAPolicy.deviceOwnerAuthenticationWithWristDetection](https://developer.apple.com/documentation/localauthentication/lapolicy/deviceownerauthenticationwithwristdetection), watchOS 9+): «Policy evaluation fails if the user hasn't set or entered the passcode on their watch or if the watch previously detected its removal from the user's wrist.»
- **PQ crypto on the watch.** CryptoKit `MLDSA65` is available on **watchOS 26.0** ([MLDSA65](https://developer.apple.com/documentation/cryptokit/mldsa65)). So a standalone identity (pq-auth P5) is *possible* in crypto; the networking is what blocks it.
- **Smart Stack Live Activities** ([WWDC24 10068](https://developer.apple.com/videos/play/wwdc2024/10068/), [10098](https://developer.apple.com/videos/play/wwdc2024/10098/)). «Beginning in iOS 18 and watchOS 11, your iOS Live Activity will appear in the Smart Stack on Apple Watch automatically», built from the compact Dynamic Island views. No watch app is needed. A custom layout uses `.supplementalActivityFamilies([.small])`.
- **Widget budget** ([Keeping a widget up to date](https://developer.apple.com/documentation/widgetkit/keeping-a-widget-up-to-date)). Typically «40 to 70 refreshes» per 24 h (a reload every 15–60 min), timeline entries ≥ ~5 min apart. A reload made while the app is in the foreground is not counted.
- **Expo** ([expo-apple-targets README](https://github.com/EvanBacon/expo-apple-targets)). `watch` («Watch App (with companion iOS App)») and `watch-widget` («Watch Face Complication») are listed types. The README warns that the types are «based on static analysis… they may not work». The watch type is companion-only; standalone is not described.

### (1) Step zero — what already works today

If the analysis holds, with **no code**: an ask banner reaches the wrist when the phone is
locked and the watch is on the wrist and unlocked (forwarding rule 2). The NSE runs on the
phone, where the push lands, so the banner should show **our decrypted text**, not the
relay's placeholder. It should also show the **category's actions**, with a haptic tap
(the ask is Time Sensitive).

What each action does from the wrist (my reading of the code; **not yet seen on a device**):

| Action | Category flags | Expected from the wrist | Why |
|---|---|---|---|
| **Deny** | background, no auth | **works**: forwarded to the iPhone app in the background → `answerDecision` → `resolve_permission` | it is the same path as a lock-screen Deny |
| **Reply…** | background, text input, auth required | likely works: text input on the watch (dictation/Scribble), auth satisfied by the unlocked watch | unverified: does the watch's unlock satisfy `isAuthenticationRequired`? |
| **Approve** | foreground | **cannot complete on the wrist**: it needs the iPhone app in the foreground plus Face ID (decision 14). At best it hands off to the phone | intended: decision 14 |
| **Open** | foreground | hands off to the phone | — |

So step zero gives a haptic alert, the decrypted ask, and Deny/Reply from the wrist.
Approve stays on the phone, which is exactly today's security rule.

**Unverified (the one device check, ~5 min, owner):**
1. Lock the iPhone and wear the watch.
2. Run `tentacle` with a shell ask and approve the push on the phone.
3. Check on the watch:
   - (a) the banner text: ours or the placeholder?
   - (b) which buttons appear;
   - (c) a Deny resolves on the TUI;
   - (d) Reply with dictation reaches the agent;
   - (e) what Approve does.

The answer decides slice W0's wording only. No code waits on it.

### (2) Architecture — companion, not standalone

**Decision: companion.** The watch is a display and an input. Keys, pairing and the E2E link
stay on the iPhone.

Reasons, strongest first:

1. **A standalone watch cannot hold our channel.**
   - TN3135 blocks `URLSessionWebSocketTask` and Network framework outside audio and VoIP. Our relay and LAN links are WebSockets.
   - A standalone app would need a new HTTP polling or push-only transport to the relay. That is a second session path (AGENTS §7 "one session path"), a protocol and relay change, and a battery cost.
   - This blocks standalone by itself.
2. **The identity stays with the user's one device.** Standalone means a third paired identity: its own pairing QR/SAS, its own key in the watch keychain, its own registry record. It also means the pq-auth P5 work (`docs/eval/pq-auth.md:358-419`) ported to watchOS. CryptoKit can do it (MLDSA65 on watchOS 26), but it doubles the attack surface for no user benefit while the phone is near.
3. **Reuse.** The phone already has the verified-answer path (`answerDecision`), the push decryption, the session registry and on-device speech. A companion adds a **bridge**, not a second client.

**How it works.** WatchConnectivity carries data both ways:
- **phone → watch:** `updateApplicationContext` sends the latest snapshot of sessions and states; `transferUserInfo` sends asks, in order.
- **watch → phone:** `sendMessage`, which wakes the phone app in the background, carries `{action, askRef}` or `{prompt, sessionRef}`.

The phone treats every watch message exactly like a Live Activity intent: **untrusted for
WHAT it answers**. It resolves `askRef` against its own re-opened, authenticated state, then
calls `answerDecision`. Nothing new reaches the daemon: the answer is
`session/resolve_permission` from the phone's existing link, into the daemon's **one**
`PermissionBroker`. The watch never talks to the relay, never holds a key, and never sees
an envelope it could replay.

**Trust: an Approve from the wrist.**

Today's rule (decision 14) is «Approve always asks Face ID». A phone in a pocket cannot do
that. Options:

- **(a) No Approve on the wrist.** Deny and Reply only; Approve says «Approve on iPhone». Zero new risk.
- **(b) Approve `allow_once` on the wrist, gated by `deviceOwnerAuthenticationWithWristDetection`.** The watch evaluates the policy at the moment of the tap. It fails if the passcode was never entered or the watch left the wrist since the last unlock. The phone accepts it only from the paired watch (WCSession is a system channel between the user's own paired devices). Never a lasting rule («always allow» is never offered on the watch).
- **(c) Like (b), but only for some asks.** For example, never for an ask that came from a **pod** (AGENTS §7 "a pod is not trusted": a pod-originated ask is answered on the laptop or phone with a fuller view). Possibly never for the asks the daemon marks as destructive.

**Recommendation: (c).** On the wrist, a passcode-unlocked watch that never left the wrist is
comparable to an unlocked phone in the hand; Apple uses the same signal for Apple Pay and
Mac unlock. The narrow screen is the real risk: a 4-row command preview can hide the
dangerous tail. So:
- the watch shows the **full command** (the Digital Crown scrolls it), and Approve is enabled only once it has been scrolled to the end;
- Approve is never mapped to **Double Tap**: watchOS's `handGestureShortcut` would make it a reflex;
- pod asks stay phone-only.

This is a change to decision 14, so **the owner decides** (Q2).

**Single-broker check.** The new code adds no `PermissionBroker`, no daemon auto-approve, and
no protocol method. The daemon still sees one client (the phone) answering one pending
`requestId` through the one broker. A forged watch message can only name an ask that the
phone itself re-verifies as pending, with an option the ask offered (`notification-action.ts:274-282`, `offers`).

### (3) Build — a native SwiftUI target in the Expo app

- **Target.** `apps/mobile/targets/watch/expo-target.config.js` with `type: "watch"`:
  - bundle id `.watchkitapp`, i.e. `so.tentacle.app.watchkitapp`, a new App ID the owner registers (like D3a);
  - `deploymentTarget` watchOS 11.0 (Smart Stack, `LAPolicy` wrist detection on 9+);
  - its own keychain, which holds no tentacle secrets;
  - SwiftUI `@main` plus the views;
  - a pure Swift core (`WatchCore/`, view-model + message codec) under `swift test`, like `PushCore`.
- **Complication.** It comes later, as `targets/watch-widget/`, `type: "watch-widget"`.
- **`app.json`.** `match` grows from `"notification-service"` to `"@(notification-service|watch)"`; it is the plugin's own glob, `config-plugin.js` → `${root}/${match}/expo-target.config.@(json|js)`. The pin in `app-config.test.ts:145-169` becomes `["notification-service", "watch"]`, red first.
- **Phone bridge.** A local Expo module, `modules/tentacle-watch` (~150 lines of Swift: `WCSession` activate/send/receive → JS events), plus a pure TS module `watch-bridge.ts` (decode, untrusted → `answerDecision`), unit-tested like `live-activity-action.ts`.
- **Archive check** (`run-testflight-*.sh:42-45`).
  - **No change to the `PlugIns/` check.** A watchOS 7+ single-target watch app is embedded under `tentacle.app/Watch/<name>.app`, not under `PlugIns/`. This is expected; slice W1 verifies it with `ls` on the archive. If it ever shows up in `PlugIns/`, the check must stop the build.
  - **Add:** `ls $A/Products/Applications/tentacle.app/Watch` must be exactly `watch.app` (lowercased folder rule, `store-build-no-widget.md:57`), and its `Info.plist` must have `WKCompanionAppBundleIdentifier = so.tentacle.app` and `UIDeviceFamily = Array{4}`.
  - The iPhone app's `UIDeviceFamily = Array{1}` check stays as it is.
  - `-destination generic/platform=iOS` stays. Xcode builds the embedded watch target as a dependency, for watchOS.
  - **Precondition:** the watchOS platform is installed on the build Mac (and on the second Mac sim host, if builds move there).
- **`expo prebuild --clean`** already runs in the pipeline, so the generated `ios/` always has the watch target and never a stale one.
- **TestFlight.** A watch app embedded in the iOS app ships in the same upload. Testers get it through the Watch app on the iPhone (auto-install if enabled). No separate App Store Connect record.
- **Simulators.** A paired iPhone 17 Pro + Apple Watch Series 11 46 mm simulator pair (`xcrun simctl pair`) once the watchOS 26 runtime is installed. Maestro does not drive watchOS, so watch e2e is XCUITest only, or a pure-core `swift test` plus screenshots (the gate stays AI-free, `deterministic-test-gates`).

### (4) Dictation on the watch

| Option | How | Latency | Privacy | Cost |
|---|---|---|---|---|
| **A. System text input** (`TextField` → dictation sheet) | watchOS dictation (Siri speech; on-device on recent watches, otherwise Apple servers) | ~1–2 s after the end of speech; the user confirms with «Done» | audio **may** leave the device (Apple), unlike the phone's on-device promise | ~0: one SwiftUI field |
| **B. Record on the watch → phone transcribes** | `AVAudioRecorder` on the watch → `transferFile` to the phone → `tentacle-speech` (on-device) | the file transfer (seconds; Bluetooth) + the transcription; no live text | audio stays on the user's devices | M: recording UI, transfer, a phone job, a woken phone |

**Recommendation: A first.** It is the native, fast and cheap watch habit. The prompt string
goes to the phone with `sendMessage` and then through the phone's existing `session/prompt`
path. The UI says «dictation by Apple», and the owner decides whether that is acceptable
(Q4). B is a later slice only if the owner wants the on-device guarantee.

Expected latency from release to the daemon: dictation ~1–2 s + WCSession ~0.2–1 s + a relay
round trip. If the phone app was suspended, add its background wake and dial (the N0(d)
budget, `mobile-notifications.md:289-290`, default 20 s worst case). Measured in W3.

### (5) Battery and background limits

- **The watch app holds no connection.** It wakes on WCSession deliveries and on forwarded notifications. That is near-zero cost.
- **The complication.**
  - The phone pushes with `transferCurrentComplicationUserInfo`: 50/day while on the active face, else 0.
  - The widget timeline: 40–70 reloads/day.
  - So the complication shows *transitions* (ask arrives, turn done), not a live timer.
  - A "working · 2 min" counter uses `Text(date, style: .timer)`, which the system renders without reloads.
- **Smart Stack.** The cheapest live surface is the **iPhone Live Activity**, which watchOS 11 shows automatically (WWDC24). It is blocked by `feat/live-activity-widget` (the widget has no views yet).
- **Pushes.** Asks are already Time Sensitive and cost nothing extra on the watch. No direct-to-watch APNs (that is standalone, rejected).

### (6) Slices, in order

| id | slice | owner-visible result | Size · Blast | cheap experiment first |
|---|---|---|---|---|
| **W0** | **Step zero, no code**: the device check above, written into this doc; if the banner shows the placeholder, a fix task | «the ask buzzes on my wrist; I can Deny or Reply from it» | — | the 5-minute owner check |
| **W1** | `feat/watch-shell`: the watch target (bacons `watch`), the `match` + test pin, the archive `Watch/` check, the phone `tentacle-watch` module + `watch-bridge.ts` sending the read-only **state snapshot**; the list + session screen (the chosen mockup) | the tentacle app appears on the watch: every session with its state glyph and word, tentacle in the header | M · cross-module | install the watchOS runtime; `create-target watch` in a scratch prebuild; archive and `ls Watch/` |
| **W2** | `feat/watch-ask`: the ask screen + haptic (`WKInterfaceDevice.play(.notification)`), Deny / Reply / Approve per Q2, everything through `answerDecision`; table tests: forged ref, stale ask, already answered, phone unreachable → «open on iPhone» | «I answer an ask from the wrist» | M · **load-bearing** (approval path) → fresh-context Opus review | a `swift test` codec + a TS table test, red first |
| **W3** | `feat/watch-dictate`: Hold to talk / Reply with system dictation → `session/prompt` via the phone; latency measured | «I talk to the agent from the wrist» | S–M · cross-module | measure release → TUI on a device |
| **W4** | `feat/watch-complication` (`watch-widget`): circular + rectangular, `transferCurrentComplicationUserInfo` | «tentacle on my watch face, `?1` when something waits» | M · contained | budget check: count transfers in a working day |
| (dep) | `feat/live-activity-widget` (already in TODO) | the Smart Stack shows the running session automatically | — | — |

### Mockups

Folder: `.tentacle/mockups/watch-app/`. The kit is composed through `K.extend`; every watch
part is «nuovo» (`?nuovo=1` outlines it). The mascot is the kit's own mint rects
(`viewModels.mascot`, still/skate). Sizes are in points:
- 41 mm (176×215, Series 9)
- 46 mm (208×248, Series 10–12)
- 49 mm (205×251, Ultra)

watchOS apps have **no light appearance**. Dark is the real one; a light row is kept only as
a reference (MOCKUP-BRIEF rule 5), and an Always On (dimmed, no buttons) row shows the second
appearance watchOS really has. The state is always a **glyph + a word** (`•••` working, `✓`
done, `?` waiting for you, `✕` failed); hue only reinforces it. The watch type tokens (body
16, footnote 13, title 18, big 22) are justified as watchOS default Dynamic Type, like
`frame.css` for the iPhone.

- **Variant A — «mascotte al centro»** (`variant-a.html`, `.png`).
  - **One session per screen**; the Digital Crown pages between sessions (dots on the right).
  - tentacle fills the screen. It skates while the session works, stands for done, and has a `?` bubble while it waits for you. The state word sits under it.
  - An ask **takes over the screen**: origin, «Run a command?», the command in mono, then **Approve** (filled, `✓`) above **Deny** (`✕`), stacked full width.
  - Also shown: the Smart Stack tile (`.accessoryRectangular`) and circular complications (`?1` = one ask, `•2` = two working).
  - Best for one session at a time; the most "mascot".
- **Variant B — «elenco + foglio»** (`variant-b.html`, `.png`).
  - **All sessions of all computers in one list**, the one waiting for you first, each row glyph + title + computer. tentacle sits small in the header with the counts.
  - An ask is a **sheet**: tentacle peeks with `?`, the command, «Reply instead» (mic), then `✕` (icon-sized) and **✓ Approve** side by side at the bottom.
  - A session screen with «Hold to talk», and a push-to-talk screen.
  - Best for the owner's real use (three paired folders, several sessions).

**Recommendation: B for the app, with A's complications.** The owner works across several
computers and folders. A one-per-screen pager hides the session that waits, and B's list
puts it first.

## Implementation

*(empty until promoted — AGENTS §10)*

## Execution

*(empty until promoted)*

## Review

*— claude-opus-5-5, 2026-12-05 (in-context; the eval is a decision record, the built slices get fresh-context reviews)*

**Verdict.**
- **Step zero (W0): GO.** No code, no risk; it only needs the owner's 5-minute wrist test.
- **Slice 1 (W1, the read-only watch app): GO with conditions:**
  1. companion architecture as decided above (no relay or keys on the watch);
  2. the watchOS runtime/platform is installed on the build Mac first;
  3. the archive pipeline gains the `Watch/` check and keeps `PlugIns/` = NSE only;
  4. W1 is read-only (state snapshot only, no answer path). Anything that answers waits for W2 and its load-bearing review.
- **Standalone: NO-GO** (TN3135: no WebSocket on watchOS).

**What holds.**
- The companion design adds no protocol change, no broker, and no key outside the phone (§7 single broker, identity with the user).
- Each watch message is untrusted and re-verified on the phone, like the Live Activity path (`live-activity-action.ts:1-22`).
- The build fits our existing tool and pipeline with a one-line `match` change and one new archive check.

**What does not hold yet (unverified, each with its check).**
- Whether the forwarded banner carries the NSE's text and our actions, and how Reply's authentication behaves on the watch → W0 device check.
- That the watch app lands in `Watch/`, not `PlugIns/` → `ls` on the W1 archive.
- That `@bacons/apple-targets`'s `watch` type builds with our Expo 58 / RN 0.88 (the README warns the types are untested) → the W1 scratch prebuild, before any UI work.
- The answer latency when the phone app is suspended → W3 measurement.
- Xcode's version on this Mac was not read (the command needs an approval).

**Risks.**
- A phone app woken in the background by `sendMessage` must start JS within iOS's budget. This is the same risk as a background Deny today (N0(d) was never measured on a device). Mitigation: the watch shows «couldn't reach — open on iPhone», never a silent loss.

### Owner questions (each with a recommendation)

1. **Variant**: A (mascot pager) or B (list + sheet)? → **B, with A's complications.**
2. **Approve on the wrist**: (a) never, (b) `allow_once` behind wrist detection, or (c) like (b) but not for pod asks and only after scrolling the full command? → **(c)**. It changes decision 14 for the watch only; the phone keeps Face ID.
3. **Watch background**: watchOS black (OLED, the platform norm) or the app's dark grey `--c-bg` as in the mockups (your «no pure black» rule)? → **dark grey** as in the mockups, for continuity with the phone; it costs a little battery on OLED.
4. **Dictation**: system dictation (fast, but audio may go to Apple) or record → transcribe on the phone (slower, audio stays on your devices)? → **system dictation first**, labelled; the on-device option only if you want the guarantee.
5. **Order versus the Live Activity widget**: should `feat/live-activity-widget` run before W1? It gives the Smart Stack «for free» on the watch. → **Yes, or in parallel**: the file sets are disjoint (`targets/live-activity` vs `targets/watch`), and it is the cheapest wrist surface.
6. **W0 now?** Can you do the 5-minute wrist check (locked phone, a shell ask, try Deny/Reply/Approve on the watch)? → **yes, before W1**: it may show that the forwarded banner already covers most of the need.
