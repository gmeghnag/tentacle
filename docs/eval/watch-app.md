# eval/watch-app — tentacle on the Apple Watch

> **Status:** context · review (verdict below) — Implementation/Execution empty until promoted
> **Branch:** none (an `eval`, committed directly to `main`, AGENTS §10)
> Type: eval · **Size:** M (the eval); built work = 3 slices below, L in total · **Blast:** cross-module (a new native target + a phone-side bridge; no protocol change) · **Suited:** Opus eval; slices: strong executor, fresh-context review on W2 (it sends answers: deny / skip / text / stop — never an allow)
> **Changelog:** none (an eval)

## Context

*— claude-opus-5-5, 2026-12-05*

### Owner decisions (round 2, 05/12)

*— claude-opus-5-5, 2026-12-05 (recording the owner's words)*

- **D1 — Variant B** (list + sheet), with variant A's complications.
- **D2 — THE WATCH NEVER SAYS YES.** There is no Approve anywhere on the watch. Approvals stay on the phone (Face ID, decision 14) and on the computer. The watch may say no, answer, talk and stop. This closes round 1's Q2: options (b) and (c) are rejected.
- **D3 — Dictation always shows the transcript with «Send».** Nothing leaves the watch on release.
- **D4 — A working session keeps a «Stop».**
- **Owner question:** «the things I must accept that are NOT tool execution — can I accept them from the watch?» Answered from the code in [§(2b) the inventory](#2b-every-ask-classified-grants-vs-answers). In short:
  - **no**, if accepting grants something: running, publishing, exposing, merging, controlling the desktop, moving the session, trusting hooks, adding a remote agent;
  - **yes**, if it is an answer: Deny, Skip, a reply in your own words, an answer to a remote agent's question (flagged: the words go to a remote agent), Stop.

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
- **Authentication on the wrist** ([LAPolicy.deviceOwnerAuthenticationWithWristDetection](https://developer.apple.com/documentation/localauthentication/lapolicy/deviceownerauthenticationwithwristdetection), watchOS 9+): «Policy evaluation fails if the user hasn't set or entered the passcode on their watch or if the watch previously detected its removal from the user's wrist.» No longer used by any slice: D2 removes the wrist Approve.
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
| **Approve** | foreground | **no yes is possible on the wrist.** The button may be *drawn* on the mirrored banner, but tapping it needs the iPhone app in the foreground plus Face ID (`answerDecision` step 1 always authenticates an Approve, decision 14). At most it hands off to the phone | D2 already holds today: the yes is the phone's |
| **Open** | foreground | hands off to the phone | — |

So step zero gives a haptic alert, the decrypted ask, and Deny/Reply from the wrist. D2
("the watch never says yes") **already holds with no code**: the only yes path is the
phone's Face ID. One flaw remains: an «Approve» *label* may show on the wrist. W1 checks
whether an installed watch app's own `tentacle.ask` category (Deny + Open only) replaces
the forwarded one. If it does not, the label stays a hand-off button, never a yes.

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
- **watch → phone:** `sendMessage`, which wakes the phone app in the background. It carries one of a CLOSED set of six messages:
  - `deny{askRef, text?}`
  - `skip{askRef}`
  - `answer{askRef, text}`
  - `prompt{sessionRef, text}`
  - `stop{sessionRef}`
  - `handoff{askRef}` (local only: it opens the ask on the iPhone)

  **No message carries an option id**, so the watch cannot even *express* an allow (D2).

The phone treats every watch message exactly like a Live Activity intent: **untrusted for
WHAT it answers**. It resolves `askRef` against its own re-opened, authenticated state.
Then the bridge maps each message to exactly one call:

| Watch message | Phone call |
|---|---|
| `deny` | the ask's **offered** `reject_once` option (+ `message` only if the ask offered `reply`), through `answerDecision` |
| `skip` / `answer` | `session/answer_question` |
| `prompt` | `session/prompt` |
| `stop` | `session/cancel` |

No mapping reaches an `allow_*`, `desktop_lease` or app-sync option (§2b).

Nothing new reaches the daemon: these are the phone's existing methods on its existing link,
into the daemon's **one** `PermissionBroker`. The watch never talks to the relay, never holds
a key, and never sees an envelope it could replay.

**Trust: decided by the owner (D2). The watch never says yes.**

Decision 14 («Approve always asks Face ID», on the phone) stays untouched. The watch offers
**«Open on iPhone»** (Handoff) instead: the yes happens on the phone, or on the computer. Round
1's options (b) and (c) (an Approve gated by `LAPolicy.deviceOwnerAuthenticationWithWristDetection`)
are rejected. The wrist-detection policy is no longer needed by any slice.

**Single-broker check.** The new code adds no `PermissionBroker`, no daemon auto-approve, and
no protocol method. The daemon still sees one client (the phone) answering one pending
`requestId` through the one broker. A forged watch message can only name an ask that the
phone itself re-verifies as pending (`notification-action.ts:274-282`, `offers`). Even then
it can only yield a `reject_once` the ask offered, a question answer or skip, a prompt, or a
cancel: the closed set above.

### (2b) Every ask, classified: GRANTS vs ANSWERS

The owner asked: «the things I must accept that are not tool execution — can I accept them
from the watch?» This inventory is read from the code at `c7fc824d`. A kind is
laptop-internal: the client maps the wire `tool` back to it
(`packages/client/src/permission-router.ts:170-229`). Its type is
`packages/core/src/permission.ts:84-95`, and the kinds that auto-accept never answers are
listed at `:490-515`.

**The rule.**
- An ask whose **yes** grants something (it runs, writes, publishes, exposes, merges, controls the desktop, moves the session, sends data to a new destination, or trusts code) is a **GRANT**. On the watch it gets ✕ Deny + «Open on iPhone».
- What a person **says** without granting anything is an **ANSWER**. The watch may send it.

#### GRANTS — never on the watch (✕ Deny + «Open on iPhone» only)

| What is asked | Wire / kind | What its yes grants | Code |
|---|---|---|---|
| A tool call (shell, `fs_write`/`fs_edit`/`fs_multi_edit`, MCP tools, …) | `permission_request`, kind `tool` (absent) | runs a command or writes files; `allow_always` adds a session rule (a shell prefix) | protocol `permission.ts:23,36-41,90-92`; core `permission.ts:84-85,153-157` |
| Trusting a project's hooks | kind `hooks_trust` (laptop broker; on the phone, its own link broker) | hooks run commands on every turn | core `permission.ts:61-64,493`; cli `hooks-trust.ts:1-8`; mobile `hooks-trust.ts:1-13` |
| Moving the session (`move_session`, a hop proposal) | kind `session_hop` | the session and its code go to another target (pod / container / local); a move toward local proposed from a pod is pod-originated | core `permission.ts:62-65,97-108,482-488,513`; tools `move-session.ts:24`; cli `hop-turn.ts:72` |
| Approving a workflow (its content hash) | `workflow_approve` | authorises the whole step sequence | agent `workflow-driver.ts:1619-1630`; core `permission.ts:494-496` |
| A schedule's create / approve | `workflow_approve` (no run) | authorises future unattended runs | `workflow-driver.ts:1266-1300` |
| A workflow **approve step** (e.g. a merge / push) | `workflow_approve` with `workflow.stepId` | the merge / push itself | `workflow-driver.ts:2184-2195`; protocol `version.ts:32-39` |
| A browser action (submit, payment wording, new domain, password field, first action on a handed-over tab) | `browser_action` | acts **as you** in your real Chrome | core `permission.ts:33-39,497-499`; `version.ts:40-47` |
| Using a remote agent the model proposed | wire `a2a_add_agent` → kind `agent_add` | a new destination your session's data can reach (the URL may come from injected text) | core `permission.ts:50-56,500-503`; `version.ts:67-75` |
| Publishing a page (and «Allow & keep updated») | `app_publish` (+ `appSync`) | a page on the **public internet**, optionally republished automatically | core `permission.ts:73-74,129-133,505`; `version.ts:76-82` |
| Showing a container port to your devices | `container_preview` | exposes a port to the paired devices | core `permission.ts:75-76,508` |
| Sharing a container port (secret link / public) | `container_share` (two approvals) | a port on the **internet** | core `permission.ts:77-79,509`; mobile `permission-sheet.ts:62` |
| A desktop action, and the desktop **lease / hand-over** («Allow 10 min», 1–240 min) | `desktop_action` (+ `desktop_lease`, `leaseMinutes`) | a keystroke / click / capture on **your own machine**; the lease hands over control for a while | core `permission.ts:41-48,120-143,510-512`; protocol `permission.ts:154-161`; core `desktop-lease.ts:579`; tools `desktop.ts:979`; `version.ts:83-91,117-138` |
| Any of the above **raised by a sub-agent** (also a background child, or a workflow step's child) | same `permission_request` with `agent` / `turnId` / `workflow` | the same as its kind: the asker changes nothing | protocol `permission.ts:93-109` |

#### ANSWERS — allowed on the watch

| What the person says | Wire | Why it grants nothing | Code |
|---|---|---|---|
| **Deny** | the offered `reject_once` option | stops this call; the turn goes on without it | protocol `permission.ts:36-41`; mobile `push-render.ts:117-129` (no `reject_once` offered → no Deny button) |
| **Deny with a reply** (your words to the model) | `reject_*` + `message`, only if the ask offered `reply` | a refusal with text; anything the model then tries asks again | protocol `permission.ts:25-30,111-115,152-153` |
| **Answer a remote agent's question**, or **Skip** | `question_request` → `session/answer_question` (no text = skip) | your text becomes the answer; ⚠ **flag:** the words go to a **remote** A2A agent, and a «yes, go ahead» in words is consent that our broker never sees, because the remote acts on its own side. Allowed (you author every word, D3 shows them before Send); the sheet names the destination | protocol `question.ts:1-21,44-82`; core `permission.ts:69-71,502`; mobile `notification-action.ts:327-331` |
| **A new prompt by voice** | `session/prompt` (or `session/enqueue` / `send_now`) | instructions only; every effect they cause raises its own ask, which the watch cannot approve | protocol `methods.ts:196,215-216` |
| **Stop** | `session/cancel` | ends the turn; pending asks settle `cancelled` | protocol `methods.ts:416`; `permission.ts:8-10` |

**Never on the watch, though they grant nothing:**
- `reject_always`. It is a lasting rule, and the watch stays one-tap and reversible.
- The **trust menu's** lasting "never" for hooks (`packages/tui/src/permission-ui.ts:283`). Deny = not now.

**Asked for, but not in the code (inventory honesty).**
- **"Model questions with choices."** There is none. The model has no tool that asks the person a multiple-choice question: the built-in tools are `shell`, `fs_*`, `search`, `agent_task`, … (`packages/tools/src`, `packages/agent/src`). The only question to a person is the remote agent's free-text `question_request`, so **no choice that grants exists today**. Rule for the day one is added: every option carries a class, and a granting option renders dimmed «on iPhone» (mockup B, the last frame of row 2).
- **"Step-limit / continue prompts."** There is none. At the step or token cap the model gets one tool-less final turn (`packages/agent/src/agent.ts:2184-2201`). No person is asked.
- **Device pairing** (`tentacle pair`, QR + SAS) grants a new device. It is not a session ask and happens on the computer and the phone's camera. Out of scope for the watch.
- **Name clash.** `session/watch` already exists: the read-only log follower of `logs -f`, `packages/protocol/src/watch.ts:1-22`. The phone module is therefore named `tentacle-wrist`, not `tentacle-watch` (§3).

### (3) Build — a native SwiftUI target in the Expo app

- **Target.** `apps/mobile/targets/watch/expo-target.config.js` with `type: "watch"`:
  - bundle id `.watchkitapp`, i.e. `so.tentacle.app.watchkitapp`, a new App ID the owner registers (like D3a);
  - `deploymentTarget` watchOS 11.0 (Smart Stack);
  - its own keychain, which holds no tentacle secrets;
  - SwiftUI `@main` plus the views;
  - a pure Swift core (`WatchCore/`, view-model + message codec) under `swift test`, like `PushCore`.
- **Complication.** It comes later, as `targets/watch-widget/`, `type: "watch-widget"`.
- **`app.json`.** `match` grows from `"notification-service"` to `"@(notification-service|watch)"`; it is the plugin's own glob, `config-plugin.js` → `${root}/${match}/expo-target.config.@(json|js)`. The pin in `app-config.test.ts:145-169` becomes `["notification-service", "watch"]`, red first.
- **Phone bridge.**
  - A local Expo module, `modules/tentacle-wrist` (~150 lines of Swift: `WCSession` activate/send/receive → JS events). It is not called `-watch`: `session/watch` is the log follower (§2b).
  - A pure TS module, `wrist-bridge.ts`. It decodes the closed message set and maps each message to ONE call (§2). It is unit-tested like `live-activity-action.ts`, including a **mutation test**: add an `allow` mapping and the table test must fail.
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

**Recommendation: A first.** It is the native, fast and cheap watch habit.

**D3:** after the dictation sheet closes, the watch ALWAYS shows the transcript with
**«Send»** and a mic button to dictate again. Nothing leaves on release (mockup B,
«dictation: transcript + Send»). Only «Send» puts the text in a `prompt` / `deny{text}` /
`answer` message to the phone, which uses its existing method. The UI says «dictation»;
whether Apple's dictation is acceptable stays an owner question (Q2 below). B is a later
slice only if the owner wants the on-device guarantee.

Expected latency from release to the daemon: dictation ~1–2 s + WCSession ~0.2–1 s + a relay
round trip. If the phone app was suspended, add its background wake and dial (the N0(d)
budget, `mobile-notifications.md:289-290`, default 20 s worst case). Measured in W2.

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
D2 removes the Approve slice. What is left is three slices, smaller than round 1's four.

| id | slice | owner-visible result | Size · Blast | cheap experiment first |
|---|---|---|---|---|
| **W0** | **Step zero, no code**: the device check above, written into this doc; if the banner shows the placeholder, a fix task | «the ask buzzes on my wrist; I can Deny or Reply from it; Approve sends me to the iPhone» | — | the 5-minute owner check |
| **W1** | `feat/watch-shell` — **read-only + Handoff**: the watch target (bacons `watch`), the `match` + test pin, the archive `Watch/` check, `modules/tentacle-wrist` sending the **state snapshot**; the list, the session screen and the GRANT ask sheet with **«Open on iPhone»** only (Handoff, no answer sent); the watch-side `tentacle.ask` category with Deny + Open (does it replace the forwarded one?) | the tentacle app on the watch: every session with its glyph and word, a haptic on an ask, one tap opens it on the iPhone | M · cross-module | install the watchOS runtime; `create-target watch` in a scratch prebuild; archive and `ls Watch/` |
| **W2** | `feat/watch-answers` — **the closed message set**: ✕ Deny (+ reply by voice), a question's Answer / Skip, a new prompt by voice, ■ Stop; dictation with transcript + Send (D3); `wrist-bridge.ts` table tests: forged ref, stale ask, already answered, an ask with no `reject_once`, a question vs a permission, phone unreachable → «couldn't reach — open on iPhone»; **mutation: an `allow` mapping must fail the suite**; latency measured | «from the wrist I say no, answer, talk and stop — never yes» | M · cross-module (sends answers through `answerDecision`; never an allow) → fresh-context Opus review | a `swift test` codec + a TS table test, red first |
| **W3** | `feat/watch-complication` (`watch-widget`): variant A's circular + rectangular complications, `transferCurrentComplicationUserInfo` | «tentacle on my watch face, `?1` when something waits» | M · contained | budget check: count transfers in a working day |
| (dep) | `feat/live-activity-widget` (already in TODO) | the Smart Stack shows the running session automatically | — | — |

W2 is **cross-module**, not load-bearing. It adds no broker, no auto-approve and no allow
path; it reuses `answerDecision` for a `reject_once`. The fresh-context review stays
anyway, because it is adjacent to the approval path.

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
  - An ask **takes over the screen**: origin, «Run a command?», the command in mono, then **Approve** (filled, `✓`) above **Deny** (`✕`), stacked full width. **Superseded by D2**: kept as the round-1 record, and not updated.
  - Also shown: the Smart Stack tile (`.accessoryRectangular`) and circular complications (`?1` = one ask, `•2` = two working). **Kept (D1).**
- **Variant B — «elenco + foglio» — CHOSEN (D1)** (`variant-b.html`, `.png`; round 2, frames tagged «r2»).
  - **All sessions of all computers in one list**, the one waiting for you first, each row glyph + title + computer. tentacle sits small in the header with the counts.
  - **A GRANT ask** (r2) is a sheet: tentacle peeks with `?`, the command, «Deny with a reply» (mic, only when the ask offers `reply`), then a small **✕** and **«Open on iPhone»** (the Handoff arrow, neutral fill, so it never reads as a yes). **No ✓ anywhere.** Shown at 41, 46 and 49 mm.
  - **Row «the asks that are not a tool run»** (r2):
    - `app_publish` and `desktop_action` / lease use the same GRANT sheet;
    - a **remote agent's question** has rows «Answer by voice» and «Skip», and names the destination («your answer goes to research-agent (remote)»);
    - one frame is marked **«only if a choice question is added (none in code today)»**: plain options are tappable rows, and a granting option is dimmed «on iPhone».
  - **A working session** (r2): **■ Stop** + «Talk».
  - **Dictation** (r2): the transcript, «dictation · nothing sent yet», a mic to dictate again and **Send** (D3).
  - Always On and the Smart Stack tile are unchanged from round 1.

## Implementation

*(empty until promoted — AGENTS §10)*

## Execution

*(empty until promoted)*

## Review

*— claude-opus-5-5, 2026-12-05, round 2 (after the owner's D1–D4; in-context: the eval is a decision record, the built slices get fresh-context reviews)*

**Verdict.**
- **Step zero (W0): GO.** No code, no risk. D2 already holds today: a wrist Approve can only hand off to the phone's Face ID (`answerDecision` step 1).
- **W1 (read-only + Handoff): GO with conditions:**
  1. companion architecture (no relay or keys on the watch);
  2. the watchOS runtime/platform is installed on the build Mac first;
  3. the archive pipeline gains the `Watch/` check and keeps `PlugIns/` = NSE only;
  4. W1 sends **no answer at all**. «Open on iPhone» is a Handoff, not a message the bridge acts on;
  5. the phone module is named `tentacle-wrist` (the `session/watch` clash).
- **W2 (answers): GO after W1, with conditions:**
  1. the closed message set of §2, with no option id on the wire from the watch;
  2. the table test with an `allow`-mapping mutation shown failing;
  3. `reject_always` is never sent;
  4. a question's sheet names its remote destination;
  5. a fresh-context review.
- **Standalone: NO-GO** (TN3135: no WebSocket on watchOS).

**The owner's question, answered.**
- **No**, for every GRANT (§2b): a tool run, hooks trust, a session move, workflow / schedule / approve-step (merge), a browser action, a remote agent added, a page published, a container port shown or shared, the desktop or its lease. This holds whoever raised it: the main agent, a sub-agent, a background child or a workflow step.
- **Yes**, for the ANSWERS: Deny (with or without words), Skip, the answer to a remote agent's question (⚠ the words go to a remote agent), a new prompt, Stop.
- **Two things asked for do not exist in the code:** a model question with choices, and a step-limit "continue?" prompt. So no "choice that grants" exists today. A future choice kind must classify each option.

**What holds.**
- D2 is enforced by **shape, not by a check**: the watch's messages cannot name an option, and the bridge maps only to `reject_once`, `answer_question`, `prompt` and `cancel`.
- The companion design adds no protocol change, no broker, and no key outside the phone (§7 single broker, identity with the user).
- Each watch message is untrusted and re-verified on the phone, like the Live Activity path (`live-activity-action.ts:1-22`).
- The build fits our existing tool and pipeline with a one-line `match` change and one new archive check.

**What does not hold yet (unverified, each with its check).**
- Whether the forwarded banner carries the NSE's text and our actions, and how Reply's authentication behaves on the watch → W0 device check.
- Whether an installed watch app's own `tentacle.ask` category (Deny + Open) replaces the forwarded one, removing the «Approve» label from the wrist → W1 device check. If it does not, the label stays a hand-off, never a yes.
- That the watch app lands in `Watch/`, not `PlugIns/` → `ls` on the W1 archive.
- That `@bacons/apple-targets`'s `watch` type builds with our Expo 58 / RN 0.88 (the README warns the types are untested) → the W1 scratch prebuild, before any UI work.
- The answer latency when the phone app is suspended → W2 measurement.
- Xcode's version on this Mac was not read (the command needs an approval).

**Risks.**
- A phone app woken in the background by `sendMessage` must start JS within iOS's budget. This is the same risk as a background Deny today (N0(d) was never measured on a device). Mitigation: the watch shows «couldn't reach — open on iPhone», never a silent loss.

### Owner questions (open, each with a recommendation)

1. **A remote agent's question on the watch.** Allow answering it from the wrist (the words go to a remote agent, which may act on a «yes» on its own side), or keep it on the phone? → **Allow.** You author every word, D3 shows them before Send, and the sheet names the destination. Skip is always safe.
2. **Dictation engine**: system dictation (fast, but audio may go to Apple) or record → transcribe on the phone (slower, audio stays on your devices)? → **system dictation first**, labelled; the on-device option only if you want the guarantee.
3. **Watch background**: watchOS black (OLED, the platform norm) or the app's dark grey `--c-bg` as in the mockups (your «no pure black» rule)? → **dark grey**, for continuity with the phone.
4. **Order versus the Live Activity widget**: should `feat/live-activity-widget` run before W1? It gives the Smart Stack «for free» on the watch. → **Yes, or in parallel**: the file sets are disjoint, and it is the cheapest wrist surface.
5. **W0 now?** The 5-minute wrist check (locked phone, a shell ask, Deny / Reply / Approve on the watch). → **Yes, before W1.**

## Appendix — history

### Review round 1 (superseded by D1–D4)

*— claude-opus-5-5, 2026-12-05*

Verdict then:
- W0 GO;
- W1 (read-only) GO with conditions (companion, watchOS runtime, `Watch/` check, read-only);
- standalone NO-GO.

Owner questions then:
1. variant → B + A's complications (**decided D1**);
2. Approve on the wrist → recommended (c), `allow_once` behind wrist detection, not for pod asks (**rejected by D2: the watch never says yes**);
3. watch background → dark grey (still open, Q3);
4. dictation engine → system first (still open, Q2; D3 adds transcript + Send);
5. the Live Activity widget order (still open, Q4);
6. W0 now (still open, Q5).
