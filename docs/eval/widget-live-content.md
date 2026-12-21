# eval/widget-live-content — Home Screen widgets beyond static content

> **Status:** answered (owner 2026-12-21 ~03:25, Q1–Q6); to be promoted into feat/home-widgets slices
> **Branch:** none — an `eval` is a decision record committed directly to `main` (AGENTS §10)
> **Type:** eval · **Size:** S (this record) · **Blast:** contained (no code) · **Suited:** any model + standard Review. The recommended slices range from S/contained to L/load-bearing; each gets its own executor and Review level (see «Order of work»).
> **Changelog:** none — a decision record has no direct user-visible impact.

## Context

*— claude-opus-5-5, 2026-12-21*

### The question

At about 02:40 on 2026-12-21 the owner pointed out that the Claude iPhone app makes widgets that look almost like HTML+CSS. He asked whether tentacle's widgets can be more than static, and he wants «anche roba spinta dal pc» (content pushed from his computer). This eval decides, for five capabilities, what the user sees, what iOS really allows, freshness, battery and budget, security (AGENTS §7), effort, blast radius and failure modes:

1. **Free layout:** an HTML/CSS-like subset translated to native SwiftUI, or snapshot images rendered by the app.
2. **Live counters** that update themselves with no reload.
3. **Timeline sequences:** entries computed in advance, with transitions.
4. **Buttons** (App Intents): «aggiorna ora», «fatto», and any action that reaches the assistant (approving an ask).
5. **Pushed from the PC** with the app closed: (A) the sealed alert-push piggyback, (B) the widget dialling the relay, (C) WidgetKit push, (D) Live Activities pushed from the PC.

It builds on `feat/home-widgets` (branch HEAD `0dda8b2e4`, doc `docs/feat/home-widgets.md` on that branch):
- Milestone 1 is live on the owner's iPhone: static `WidgetDocV1` blocks, an AppIntent «Scegli» list, look A.
- Milestone 2 is a public-URL `source` fetched by the extension. Its plan is on the branch, and another agent is building it tonight.
- W5 is the planned push piggyback.

Owner decisions 1–7 there still stand, in particular: 1, not real time; 2, Home Screen only, text `privacySensitive`; 3, taps only open the app.

### What exists (verified 2026-12-21, `main` `9b316b8bd` + branch `feat/home-widgets` read with `git show`)

- **The widget format is a vertical list of fixed-height blocks.** The blocks are `text`, `number`, `list`, `gauge`, `symbol`, `date`, `status`.
  - Caps are 12 blocks per size, 200 characters, 8 list items, 16 KiB per document and nesting depth 8 (branch `packages/protocol/src/widget.ts:22-29`, schemas `:79-138`).
  - **The fit check is honest by construction for height.** The SwiftUI view gives every block a frame of exactly the model's height (`widget.ts:295-330`, `WIDGET_METRICS`), and text is truncated inside its frame. Only text width is estimated (`charEm 0.56`).
- **The extension's timeline** is one entry re-read every 30 min (`.after(now+30 min)`, branch `HomeWidget.swift:75-101`). The only AppIntent is the configuration intent `PickWidget` (`:61`). There is no `Button(intent:)`. The background is `HomeLook.card`: white in light, `#1D2528` in dark (`:108`, `:301`).
- **What the extensions hold.**
  - The branch widget extension has the shared push keychain group and the App Group `group.<bundle>.widgets` (branch `targets/live-activity/expo-target.config.js:37-54`).
  - The NSE has only the push keychain group (`targets/notification-service/expo-target.config.js:32-36`).
  - Neither holds the Noise/PQ device key (`apps/mobile/src/push-directory.ts:14-21`, `push-key.ts:9-24`).
- **Alert push.**
  - Body: `{aps:{alert:{title:"tentacle",body:"Open tentacle to see what's new"}, "mutable-content":1, sound}, tp:<sealed>}`, sent as `apns-push-type: alert`, priority 10, payload ≤ 4096 B (`apps/relay/src/apns.ts:28-35`, `:77-80`, `:94-120`).
  - The relay reads `token/env/collapse/ttl` plus the envelope's clear key id and encapsulated key, and a 512/1024/2048 size bucket (`packages/protocol/src/relay.ts:331-339`, `packages/transport/src/push-seal.ts:10-24`).
  - Background pushes are off (`apps/mobile/app.json:90`).
- **The Live Activity push path is built on the server side and sealed end to end.**
  - The relay sends `apns-push-type: liveactivity`, topic `<bundle>.push-type.liveactivity` (`apns.ts:454-474`).
  - It puts the daemon's sealed `{v,e,c}` into `aps["content-state"]` (`apns.ts:416-431`). Only the event, the timestamps and, on start, `{v,k,slot}` plus a constant alert are clear.
  - The daemon seals with `sealActivity` (`packages/daemon/src/live-activity-notifier.ts:45`, `:379`). The extension opens it with `LACore.openActivityState(contentState:attributes:recipientPrivateKey:psk:senderPublicKey:)` (`apps/mobile/targets/live-activity/LACore/LACore.swift:83`).
  - Per-token budget: 60 per hour, 20 per hour at priority 10, with an excess downgraded to 5 and never dropped (`apns.ts:482-487`).
  - Push-to-start is in the protocol (`packages/protocol/src/live-activity.ts:380-382`).
  - **What is missing:** the SwiftUI views and the Expo module (start + push-to-start token). That is the open `feat/live-activity-widget` (`TODO.md:36`). `NSSupportsLiveActivities` is deliberately absent (`apps/mobile/test/app-config.test.ts:193-201`).
- **Approvals from the phone today.** There is one path: `notification-answer.ts:147` → `RemoteClient.sendAnswer` (`packages/client/src/remote-client.ts:6113-6121`, `ResolvePermission`) → daemon `connection.ts:738`, `:1466-1468` → the session's one broker.
  - Approve always asks Face ID (`notification-answer.ts:7-9`, `:160`). Live Activity Approve uses the same coordinator (`live-activity-action.ts:15-17`).
  - The notification APPROVE action opens the app. DENY runs in the background without Face ID (`notification-categories.ts:59-70`).

### iOS: what the installed SDK says (Xcode, `iPhoneOS27.2.sdk`, `.swiftinterface` line numbers)

| Capability | Symbol | Availability | File:line |
|---|---|---|---|
| Self-updating date text | `Text.DateStyle.relative / .offset / .timer`; `Text(_ date:, style:)` | iOS 14+ | `SwiftUICore…:9864-9868` |
| Self-updating interval timer | `Text(timerInterval:pauseTime:countsDown:showsHours:)` | iOS 16 | `SwiftUICore…:9872-9878` |
| Self-advancing bar | `ProgressView(timerInterval:countsDown:…)` | iOS 16 | `SwiftUI…:1779-1787` |
| Animated digit change between entries | `ContentTransition.numericText(countsDown:)`, `.contentTransition(_:)` | iOS 16 | `SwiftUICore…:20767-20778` |
| Push transition between entries | `AnyTransition.push(from:)` | iOS 16 | `SwiftUICore…:14531-14545` |
| Pending-state dimming after a tap | `.invalidatableContent()` | iOS 17 | `SwiftUI…:3039-3041` |
| Gradients | `LinearGradient`, `RadialGradient`, `AngularGradient` | — | `SwiftUICore…:551, 578, 624` |
| Timeline policy | `TimelineReloadPolicy.atEnd / .never / .after(_:)` | iOS 14 | `WidgetKit…:1669-1672` |
| Tinted Home Screen | `WidgetRenderingMode.fullColor / .accented / .vibrant`, `.widgetAccentable()` | iOS 16+ | `WidgetKit…:1050-1070` |
| Interactive button / toggle | `Button(intent:label:)`, `Button(_:intent:)`, `Button(role:intent:…)`, `Toggle(…intent:)` | iOS 17 | `_AppIntents_SwiftUI…:184-198, 236-240` |
| Intent auth | `IntentAuthenticationPolicy.alwaysAllowed / .requiresAuthentication / .requiresLocalDeviceAuthentication` | iOS 16 | `AppIntents…:7225, 7284-7287` |
| Where an intent runs | `IntentModes.background / .foreground(.immediate/.deferred/.dynamic)` (iOS 26); `openAppWhenRun` deprecated at 26; `IntentExecutionTargets.main / .widgetKitExtension / .appIntentsExtension` (iOS 27) | iOS 26 / 27 | `AppIntents…:7217-7230, 7367-7406, 7688-7700` |
| Live Activity intent | `protocol LiveActivityIntent : SystemIntent` | iOS 17 | `AppIntents…:16584` |
| WidgetKit push | `WidgetCenter.currentPushInfo`; `WidgetPushInfo { token: Data }`; `WidgetPushHandler.pushTokenDidChange(_:widgets:)`; `.pushHandler(_:)` | **iOS 26** | `WidgetKit…:607-612, 834-842, 1644-1647` |
| Background URL session | `.onBackgroundURLSessionEvents(matching:_:)` | — | `WidgetKit…:1560-1562` |
| Live Activity push | `PushType.token`, `PushType.channel(_:)`; `pushToken`, `pushTokenUpdates` | iOS 16.1/18 | `ActivityKit…:121-124, 596-606` |
| Push-to-start | `Activity.pushToStartToken`, `pushToStartTokenUpdates` | iOS 17.2 | `ActivityKit…:126-140` |
| Stale marker / ranking | `ActivityContent(state:staleDate:relevanceScore:)` | iOS 16.2 | `ActivityKit…:408-412` |
| Frequent updates | `ActivityAuthorizationInfo.frequentPushesEnabled` | — | `ActivityKit…:539` |

**The SDK does not contain** a WebView, HTML or arbitrary-drawing view usable in a widget. WidgetKit archives SwiftUI views; a `WKWebView` is not a widget view. Nor does it contain a data payload for WidgetKit push: the handler gets only a token. These come from Apple's documentation, **not** from the SDK, and are unverified here:
- the widget reload budget per day;
- the APNs `widgets` push body (`{"aps":{"content-changed":true}}`);
- the maximum duration of a Live Activity (about 8 h active).

The milestone-1 doc already records that Apple's pages render client-side and could not be fetched. Every promise below is written so that it does not depend on those numbers.

### Ergo draft (`.tentacle/tmp/widget-m3/widget-assistant-data.md`) — used as input only, checked claim by claim

A read-only verifier checked every code citation against `main` `9b316b8bd` and the branch, and I checked the WidgetKit lines myself.

- **Held (the substance is right):**
  - the relay's fixed alert template and `tp`-only forwarding;
  - alert push type, priority 10;
  - background pushes off;
  - the relay limits (30 dials per minute per IP, 16 concurrent per IP, 64 streams per id; 120 pushes per minute per id, 30 per minute per token);
  - the seal buckets;
  - strip schemas, so a `w` outside `tp` would be dropped (`push.ts:353`);
  - `PushTurn` has only `turnId`/`error`;
  - a single app token in `DevicePushRegisterParamsSchema`;
  - the default grace of 30 s;
  - the push rules (no turn-end push when attached or cancelled; ask-resolved only after an ask push) and the daemon caps (1 ask per 10 s per session, 60 per minute);
  - the Swift parser ignoring unknown top-level members (but an unknown `kind` returns nil);
  - the NSE able to write the shared keychain (it already writes `tentacle.push.seen`, `PushPipeline.swift:55`);
  - the extensions' keychain groups;
  - the `device` principal having full client rights (`connection.ts:217-226`);
  - the Noise + pinned-PQ admission;
  - the NSE timeout falling back to the placeholder;
  - the branch `HomeWidget` timeline and `privacySensitive`;
  - compare-and-delete in `push-store.ts`;
  - all four WidgetKit-push SDK citations (iOS 26, token-only).
- **Partly held (wrong citation):**
  - `4404` after a brief hold: the hold is in `packages/protocol/src/relay.ts:62-70` (5 s, `:67`; code `:70`). `apps/relay/src/server.ts:10-23` is only the route list.
  - `push-directory.ts:45-59` is the type definitions. It supports the claim only loosely.
  - `secure-channel.ts:36-49` should be `:44-50`.
  - `relay.ts` `ready.features` already lists `["push","liveactivity","turn"]` (`:173`). C would need a fourth feature, which the draft does not mention.
- **Not held:**
  - «the NSE's `reloadTimelines` call typechecks on the branch». No NSE and no extension calls `WidgetCenter` on `main` or on the branch. The only call is in the app (`modules/tentacle-widgets/ios/TentacleWidgetsModule.swift:37`). The NSE reload exists only as a spike in `.tentacle/tmp` and as a plan (`home-widgets.md:124-133`).
- **Not checked:** `fitPushMessage`'s ladder range (`push.ts:400-525`, plausible).
- **Missed by the draft:**
  - The Live Activity content-state is **already sealed end to end** and the relay half of D is built. The draft treats `liveactivity` only as «not WidgetKit push».
  - Notification DENY already runs in the background without Face ID. That is the precedent the button question must face.

The draft's reasoning on A, B and C is adopted below where it held, with the corrections above.

### Mockups

`.tentacle/mockups/widget-live-content/index.inline.html` (source `index.html`; review with `?nuovo=1`; every frame in light and dark). The recommended variant is marked «CONSIGLIATA» in text, not by colour.
- **Q1:** 1a «riferimento stile HTML» (the Claude-like look) · **1b «sottoinsieme nativo»** (rec.) · 1c «immagine renderizzata nell'app», side by side with the same content.
- **Q2:** **2a timer + bar with words** (rec.) · 2b countdown ring · the «aggiornato 3 min fa» relative line.
- **Q3:** **3a ↻ «aggiorna» + rows with a circle that becomes a ✓ and «fatto» crossed through** (rec.) · 3b a bottom text row · 3c «1 da approvare» with only «Apri per decidere ›», next to the rejected Approva/Nega variant, struck out.
- **Q4:** **4a provenance in the header «dal Mac · 2 min fa» → «non aggiornato · 2 h fa»** (rec.) · 4b the same in the footer · 4c a Live Activity (Lock Screen + compact Island) of a long job.

Drawn by a sub-agent. It did not use `K.screen` (20+ small frames on plain themed backdrops instead), the Dynamic Island is approximated with tokens, and the serif display font in 1a/1c is the one non-token value, noted «nuovo».

### Verdict per capability

#### 1. Free layout — **native subset, yes; snapshot images, no**

**What the user sees.** Widgets that look designed: a soft gradient, big light display numbers, a capsule chip, a thin icon, generous spacing. Mockup 1b reaches about 90% of the Claude-style 1a. The gap is mainly the display typeface: SF designs only, no web fonts.

**What iOS allows.** Only SwiftUI views (stacks, `Spacer`, padding, `cornerRadius`, gradients, `.font(.system(size:weight:design:))`, SF Symbols), rendered and archived by WidgetKit. There is no HTML or web view. «HTML+CSS-like» can therefore only mean a JSON layout tree that the extension maps to SwiftUI. The Claude widgets themselves must work this way, or with images.

**Snapshot images (1c) are rejected** as the format:
- They have no live text, so neither Dynamic Type nor VoiceOver.
- They have no per-element `privacySensitive` (owner decision 2).
- They do not follow light/dark or the tinted `WidgetRenderingMode.accented` (`WidgetKit…:1050-1062`) unless two or three images are made.
- They cannot carry live counters (2).
- They can only be re-rendered while the app runs, so neither M2's app-closed fetch nor a push can change them.
- They cost a lot of memory in an extension.

Their one advantage, an honest fit for free, is matched by the design below.

**The proposed subset** (additive to `WidgetDocV1`):
- **New block `box`, a container.** An older app shows its existing «Aggiorna tentacle per vedere questo blocco» row, so there is no version step.
  - `box{dir: "col"|"row"|"layer", gap, pad|padX|padY, align: start|center|end, justify: start|center|end|between, bg?, radius?, line?, h?, children:[Block|box|spacer]}`, where `layer` = ZStack.
  - `spacer{min?}` shares the leftover space equally.
- **Values:**
  - `gap` and `pad` 0–24 pt in steps of 2;
  - `radius` 0–16, applied only to a `box` that has `bg` (guide default 0, owner taste);
  - `line` = hairline 0.5/1 pt in a token colour;
  - `h` = a fixed point height, or `"fill"`.
- **Colour (`bg`, text `color`):** only named **palette tokens** (about 12: the app's card/bg/ink/muted, plus about 6 accents), each with a light and a dark value.
  - Gradient: `{from: token, to: token, dir: down|right|diag}`, at most 2 per family.
  - **No arbitrary hex.**
  - Every fg/bg token pair allowed has ≥ 4.5:1 contrast in both appearances, from a precomputed matrix. The daemon refuses any other pair, in words.
  - Accents are `.widgetAccentable()`.
- **Text style** (an extension of `text` and `number`):
  - `size` on a closed scale: 11, 12, 13, 15, 17, 20, 24, 28, 34, 44, 56;
  - `weight`: thin, light, regular, medium, semibold (no bold or heavy);
  - `design`: default, rounded, serif, mono (the SF families; no custom or web fonts);
  - `lines` 1–4, `align`, `digits: "mono"`, `scale` 0.7–1 (`minimumScaleFactor`), `color` token.
- **Symbols:** the existing allowlist, always `.light`/`.thin`.
- **Not in the subset:** images or URLs, shadows, blur, opacity as meaning, absolute positioning, rotation, animation outside entry transitions, arbitrary fonts, arbitrary hex.
- **Caps:** at most 40 nodes per family; at most 6 nested boxes (inside the existing depth 8); the document stays ≤ 16 KiB; at most 6 distinct colour tokens per family.

**Keeping the agent's fit check honest.** The milestone-1 property is kept: *every node gets a frame of exactly the size the model computed*.
- The TS fit model becomes a small deterministic **layout engine**:
  - a leaf's height comes from the metrics table (text lines × line height at its size; `charEm` per design);
  - a `col` sums heights plus gaps;
  - a `row` takes the largest child height and splits width by fixed shares or the leftover;
  - a `layer` takes the largest child;
  - spacers share the leftover equally.
- A Swift twin computes the same frames from the shared vectors (`widget-layout-v1.json`, run in TS tests and in `swift test`). The renderer applies `.frame(width:height:)` to every node.
- **Height overflow is then impossible by construction.** Text that is wider than estimated is cut with «…» or scaled down to `scale`, never pushed out. `widget_check` keeps naming every text it expects to be cut, with the node's path.
- `minimumScaleFactor` only shrinks text, so it cannot break a frame.
- The W6 `ImageRenderer` snapshot gate extends to layout fixtures, with boundary cases ±4 pt. Until W6 exists, the guarantee is «heights exact, widths estimated», as in milestone 1.

**Freshness, budget, battery:** unchanged. A layout is static data and costs no reload.

**Security:**
- The same daemon validation applies: `findSecrets`, caps, contrast matrix, depth.
- The phone re-validates leniently per node: a bad node becomes a visible row and never blanks the widget.
- A `serve`-only publisher (decision 4).
- Free layout enlarges the **spoofing surface**: a widget can now look like a system UI («Approva qui»). Mitigations:
  - the container is always our card;
  - every widget's header shows its title and «tentacle» provenance, which the doc cannot remove;
  - a tap only opens the app (decision 3).

**Effort, blast and failure modes.**
- **Size:** M + M: L1 the protocol and TS layout engine; L2 the Swift twin and renderer. **Blast:** contained (display-only, additive block, no wire or persistence change).
- **Failure modes:**
  - An unknown or malformed node → a row, never a blank.
  - An older app → the per-block «update» row.
  - A width estimate that is off → truncation, named to the agent.
  - The fit model and SwiftUI drifting apart → the W6 gate.
  - A contrast-matrix miss → a refusal in words.
  - A colour-only meaning written by the agent → the guide requires a glyph or a word. This cannot be machine-checked, and is stated as such.

#### 2. Live counters — **yes, first (cheapest real "live")**

**What the user sees.**
- «Build in corso 12:34 trascorsi» ticking every second.
- A bar «62 % · fine tra 4 min» that advances by itself.
- «tra 4:12» counting down.
- «aggiornato 3 min fa» ageing by itself.

All of this with the app closed and no reload.

**iOS allows it:** `Text(timerInterval:pauseTime:countsDown:showsHours:)` (iOS 16), `Text(date, style: .timer/.relative/.offset)`, and `ProgressView(timerInterval:countsDown:)` (table above). The system draws them, so no timeline reload and no budget is used.

**Limits:**
- The format is the system's (e.g. `.relative` reads «2 min, 5 sec», localised).
- Only time can be "live": a counter of anything else (pending asks) still needs data.

**Design:**
- Block `clock{style: "elapsed"|"countdown"|"relative"|"time", at: ISO date, until?: ISO date, label?}`.
- Block `progress{from, to, label}`. The bar is always paired with words, never alone.
- `digits: "mono"`.
- The fit metrics give each style a fixed width.
- The widget's provider adds a timeline entry at `until`, so «fine tra …» becomes «finito alle 14:05». That entry is computed in advance and costs nothing extra; if iOS is late, the system timer stops at 0:00.

**Anchors can come from the agent** (a literal), from M2's `source` (`from` a JSON date) or, later, from a push (5).

**Freshness:** exact, as long as the anchor date is right. A stale anchor (the build actually ended early) shows a wrong live value; the age line (4a) is the guard.

**Security:** nothing new.

**Size:** S. **Blast:** contained.

**Failure modes:**
- An unparseable date → a malformed-block row.
- A date in the past → the `elapsed` style still reads true; `countdown` shows «finito».
- Clock skew between computer and phone → only shifts the anchor; the phone's own clock drives the tick.

#### 3. Timeline sequences — **yes, small, after 2**

**What the user sees:**
- «Prossima riunione» moving to the next item at each start time.
- A quote or tip changing every hour.
- Morning, afternoon and evening variants.

Numbers change with a `numericText` roll and blocks slide with `.push(from:)`.

**iOS allows it:** a provider returns many `TimelineEntry` values with dates and `.atEnd`. The entries are computed in advance, so showing them needs no network and spends no reload. `.contentTransition(.numericText())` and `.transition(.push(from:))` animate between entries.

**Design:**
- Optional `steps: [{at: ISO, small?, medium?, large?}]` in the doc. Each step replaces that family's blocks from `at` onwards.
- At most 24 steps, spanning at most 48 h; the whole doc stays ≤ 16 KiB.
- `widget_check` runs the fit on **every** step, and publish refuses if any step does not fit.

**Honesty:** a sequence is a **schedule fixed at publish time**, not live data. The preview says «cambia da solo alle 9:00, 11:00 …».

**Size:** S. **Blast:** contained.

**Failure modes:**
- Steps out of order → sorted, with duplicates refused.
- All steps in the past → the last one shows, with its age.
- iOS renders an entry late → the content was already right for its time span.

#### 4. Buttons (App Intents)

**iOS allows it:** `Button(intent:)` and `Toggle(…intent:)` (iOS 17, floor 18).
- On iOS ≤ 26 the intent's `perform()` runs in the **widget extension's process**.
- iOS 27 adds `IntentExecutionTargets.main` (`AppIntents…:7688-7700`), and iOS 26 adds `IntentModes.background/.foreground` (`:7367-7406`), to choose the app process.
- After `perform()` the system reloads that widget's timeline (Apple's documented behaviour, not in the SDK). `.invalidatableContent()` dims the stale value until the reload.

Buttons change **owner decision 3** («taps only open the app»), so each case is an owner question.

- **«aggiorna ora» (refresh).**
  - For a **source widget (M2)**, the intent re-fetches the public URL inside the extension, writes the source cache and returns. The widget redraws within about a second. Same keys and risk as M2: none beyond it. **S, contained.**
  - For **assistant or daemon data**, the extension cannot reach the daemon: it has no device key (B, below). Here the button is honestly «Apri e aggiorna» (`supportedModes .foreground`, else `openAppWhenRun` on iOS < 26). The app connects, syncs `widgets/list`, writes the store and reloads. That is the same as a tap, so it adds nothing over today and is not worth a button.
- **«fatto» (a checklist the agent wrote).**
  - A `check{id, text}` item. The `Toggle(intent:)` writes the ticked ids to an **extension-written overlay file** in the App Group (`widget-local-v1.json`, like M2's cache: one writer per file). The view shows a ✓ glyph and «fatto» struck through; meaning never rests on colour.
  - **v1: local only.** The daemon never learns it, so the agent's list and the ticks can drift; ticks are keyed by item id and dropped when the item disappears.
  - Sending ticks back to the daemon (so the agent «knows») would be a phone → daemon write on the next app connect: a new device RPC with its own decision. Not now. **S, contained.**
- **Anything that reaches the assistant — approving or denying an ask from a widget: not allowed.** This is not an owner trade-off; it is ruled out by §7:
  1. **The extension cannot reach the broker.** Approval goes `RemoteClient` → `session/resolve_permission` → the session's single broker (`remote-client.ts:6113-6121`, daemon `connection.ts:1466-1468`). That needs the Noise/PQ device identity, which only the app holds. Giving it to the widget extension makes the widget **the phone**: the `device` principal has full client rights (`connection.ts:217-226`). A narrow «approve-only» principal would be a new security architecture whose whole purpose is to approve **without** Face ID.
  2. **The Home Screen is not a confirmation surface.** A widget is pressable by anyone holding the unlocked phone, and it shows in StandBy. Today Approve always asks Face ID (`notification-answer.ts:7-9`, `:160`, including the Live Activity, `live-activity-action.ts:15-17`). `IntentAuthenticationPolicy.requiresLocalDeviceAuthentication` (`AppIntents…:7287`) only asks for the passcode or unlock, not a fresh Face ID per decision.
  3. **The ask text can be agent- or pod-influenced.** A one-tap approve next to it is the spoofing pattern decision 4 already refused for pods.
  - **What is allowed:** the ask widget (3c) with a single «Apri per decidere ›». It deep-links to that ask; the app opens behind the Face ID coordinator; the answer goes through the app's `RemoteClient` to the daemon's single broker. That is exactly the notification APPROVE path, so there is no new principal and no new path.
  - **The one thing the owner could choose:** a widget **«Nega»** like the notification's background DENY (`notification-categories.ts:70`). On iOS 26/27 it could run in the **app's** process (`IntentModes.background` / `IntentExecutionTargets.main`), not the extension's: the app would connect and send a deny. **Recommended: no.** It would be a second background-dial path in the app, measured on iOS 26+ only, for a gesture that is one tap away in the app.

#### 5. Pushed from the PC (app closed)

| | (A) sealed `w` on existing alert pushes | (B) widget dials the relay | (C) WidgetKit push | (D) Live Activity pushed from the PC |
|---|---|---|---|---|
| Carries data | yes, ≤ about 1 KB inside the existing 2 KiB seal | yes, any projection | **no**: a reload trigger only, the handler gets a token (`WidgetKit…:834-842`) | yes: the sealed `content-state` (`apns.ts:431`) |
| When | only when tentacle already notifies (ask past grace, turn end with nobody attached) | when iOS runs the timeline | budgeted, opportunistic (Apple doc) | each daemon update, 60 per hour per token (`apns.ts:482-487`) |
| User-visible cost | none extra, but it needs alerts allowed | none | none | a Lock Screen and Island activity while it runs |
| iOS | 18+ | 18+ | **26+** | 16.1+; push-to-start **17.2+** (`ActivityKit…:126-140`) |
| Relay sees | token, timing, size bucket; `w` is opaque | IP, id, poll pattern, frame sizes | the widget token, timing, the fixed body | token, timing, `event`, timestamps, on start `{v,k,slot}`; state opaque |
| Apple sees | the fixed alert + opaque `tp` | nothing (not in the path) | token + `content-changed` | the same as the relay; state opaque |
| Keys in an extension | existing push-only keys (NSE) | **insufficient**: the full device key is unsafe, and a read-only principal is new work | none | existing push keys (widget extension, `LACore.openActivityState`) |
| Built today | no (W5 plan; the NSE reload is unverified **and not written**) | no | no (no handler, no token RPC, no relay request shape or feature) | **relay + daemon + protocol yes; views + Expo module no** (`TODO.md:36`) |
| Size / blast | M / load-bearing | L / load-bearing (split) | M / load-bearing | M / cross-module (the remaining views + module) |
| Verdict | **keep W5 for the assistant queue only** | **reject now** | **defer**; only a companion trigger | **build first: this is "pushed from the PC, live"** |

**Why (D) answers «roba spinta dal pc».** It is the only one of the four that:
- carries arbitrary PC content with the app closed;
- is updated as often as the daemon decides (budgeted by Apple and capped by us);
- is already sealed end to end;
- needs no new key, principal, relay feature or protocol (push-to-start is already in `live-activity.ts:380-382`).

What remains is the SwiftUI views plus the Expo module (start, push-to-start token registration). The approved `mobile-live-activity` plan (2026-11-14) already decided e2e-sealed state and Approve behind Face ID.

To make it «content from the PC» and not only «session state», add a **generic activity kind**:
- a job the agent or a `tentacle` command starts (`build`, `test`, `deploy`, a long tool);
- its `content-state` = `{title, phase, done/total, startedAt, eta}`, drawn with section 2's live counters;
- a `staleDate` (`ActivityContent`, `ActivityKit…:408-412`), so a silent daemon shows «non aggiornato».

Limits:
- **Lock Screen and Dynamic Island, not the Home Screen.** It is shown while locked, so its text follows the plan's redaction rules.
- It is time-limited (Apple doc).
- The owner's decision 2 (no Lock Screen *widgets*) does not cover the Live Activity, which he approved separately in November. The generic kind is still a new use, so it is a question.

**Home Screen widgets with PC content while the app is closed: what is honest.**
- **(A)** refreshes the queue numbers only on pushes that already notify. It cannot carry «arbitrary PC content» without a visible notification per update, which is rejected.
- **(C)** alone repaints stale bytes.
- **(B)** makes the widget the phone, unless a new read-only principal is built.

**Not one of the four** gives a general «the PC pushes a value to a Home Screen widget, silently, app closed». If the owner wants that, the shape worth a **separate security-first eval** is **(E) a sealed drop + (C)**:
- the daemon seals a small widget-values blob to the phone's **push** key (the same HPKE AuthPSK as `tp`, so the computer is authenticated and the relay is blind);
- it parks the blob at the relay under a capability URL;
- it sends a WidgetKit push (iOS 26);
- the extension, which already holds the push keys and so is **read-only by construction** (it can open but never act), fetches the blob, checks the revision is monotonic (no rollback by the relay), writes its cache and redraws.

It breaks today's «the relay keeps no payload» rule (`apps/relay/src/mailbox-core.ts:1-15`; the payload would be opaque but stored), and it needs a new relay endpoint and feature, a widget-token RPC and Apple-budget measurement. It is **L, load-bearing**: an owner decision first.

**Failure modes and convergence (all options).**
- **Never «0» for unknown:** missing data shows the last value plus its age (4a). The app-connect `widgets/list` sync stays the completeness path.
- **(A):** alerts disabled, APNs loss or a 1 h TTL → stale with its age. A malformed `w` drops only `w` and never suppresses the notification. An NSE write that arrives after a newer app sync → a per-computer revision decides (the draft's finding, kept). The NSE reload must be **written and then measured on the device**: it does not exist yet.
- **(D):**
  - activities disabled by the user (`ActivityAuthorizationInfo`) → nothing starts, and the daemon keeps pushing alerts as today;
  - the token rotates → `pushTokenUpdates` re-registers when the app next runs;
  - the budget is exhausted → priority 10 downgrades to 5, never a drop (`apns.ts:482-487`);
  - the daemon goes silent → the `staleDate` marker;
  - an iOS end of life → the activity ends and the last state shows «terminato»;
  - an older app with no generic kind → the relay feature and daemon rules already gate by capability.
- **(C)/(E):** iOS < 26 → no trigger, and the timeline or app sync remain. The relay serves an old blob → refused by the monotonic revision. A lost or rotated token → re-registered at the next app start.

### Order of work (recommended)

Each line is one task with its own branch, after `feat/home-widgets` milestone 2 is merged.

| # | Task (slug) | What | Size | Blast | Suited |
|---|---|---|---|---|---|
| 1 | `widget-live-counters` | `clock` + `progress` blocks (2), the end-of-interval entry, the age line 4a | S | contained | Sonnet/Ergo + standard Review |
| 2 | `live-activity-widget` (the open `TODO.md:36`) + a generic job kind | the Live Activity views + Expo module + push-to-start; then the generic `job` content-state from the PC, drawn with item 1's counters | M | cross-module (the generic kind touches the daemon rules → review with a §7 lens) | Opus + fresh-context Review |
| 3 | `widget-layout-subset` | `box`/`spacer`, the style tokens, the contrast matrix, the TS layout engine + vectors (L1), then the Swift twin + renderer (L2), then the W6 gate | M + M | contained | Opus executes L1 (design-heavy), Ergo L2 + standard Review |
| 4 | `widget-steps` | timeline sequences (3) | S | contained | Ergo + standard Review |
| 5 | `widget-buttons` | «aggiorna ora» for source widgets + local «fatto» checklist (4), after owner question 3 | S | contained | Ergo + standard Review |
| 6 | W5 of `home-widgets` | the sealed `w` on existing pushes, for the queue only (A) | M | load-bearing | Opus + mandatory fresh-context Review |
| — | `eval/widget-sealed-drop` | only if owner question 5 says yes: (E) + (C) | (eval) → L | load-bearing | Opus, security-first |

Rationale for the order:
- **1** is the cheapest real «live» and is reused by 2.
- **2** is the only one that delivers «spinta dal pc» now, on a server half already built.
- **3** is the look the owner asked about.
- **4** and **5** are small add-ons.
- **6** keeps its «last» place from the feature plan.

### Owner questions (one decision each, with my recommendation)

1. **Free layout: native subset (1b) or images (1c)?** **Recommended: 1b**, the native subset with a closed token palette, SF fonts only, and no arbitrary hex or images. About 90% of the Claude look, and it keeps redaction, dark mode and live counters.
2. **Small rounded capsules (chips, radius ≤ 16 on a box with a background) are allowed in widgets: OK, even though the app avoids rounded inset cards?** **Recommended: yes, allowed but not the default.** The guide's default stays square and the chip is opt-in (mockup 1b).
3. **May widgets have buttons, revising decision 3 («taps only open the app») for «aggiorna ora» on source widgets and a local «fatto» checklist?** **Recommended: yes for these two only.** Neither reaches the assistant.
4. **Approve or deny an ask from a widget?** **Recommended: no.** Only «Apri per decidere ›» (3c), behind Face ID, to the single broker. Not even a background «Nega».
5. **Do you want silent PC → Home Screen widget values with the app closed badly enough to open a security eval for a sealed relay drop + WidgetKit push (E+C: iOS 26+, the relay stores an opaque blob, L load-bearing)?** **Recommended: not now.** First see whether the Live Activity (D) plus the queue pushes (A) cover what you meant by «spinta dal pc».
6. **The Live Activity may show generic jobs from the PC (build, test, deploy, long tools) on the Lock Screen and Dynamic Island, not only session state?** **Recommended: yes**, with sealed state as today, a `staleDate`, and a per-job opt-in by the agent or command (never automatic for every tool).

## Implementation

*— claude-opus-5-5, 2026-12-21*

Empty until promoted (AGENTS §10).

## Execution

*— claude-opus-5-5, 2026-12-21*

Empty until promoted (AGENTS §10).

## Review

*— claude-opus-5-5, 2026-12-21* (the proposer's verdict; **the decision is the owner's**)

**Verdict proposed:**
- **Adopt** live counters, the native layout subset and timeline sequences (display-only, contained).
- **Build the Live Activity** (D, server half done) as the «pushed from the PC» surface.
- **Allow** two local buttons.
- **Refuse** any assistant action from a widget.
- **Keep** W5 (A) for the queue only.
- **Defer** C, and with it E.
- **Reject** B and snapshot images.

**What holds:**
- Every iOS claim above is cited from the installed `iPhoneOS27.2.sdk` swiftinterfaces.
- Every code claim is cited from `main` `9b316b8bd` or the branch at `0dda8b2e4`.
- The Ergo draft was checked claim by claim (one not held, four mis-cited, one important omission).

**What is not proven (and how to prove it):**
1. That iOS honours a `reloadTimelines` from the NSE: write it in W5, then one push on the owner's iPhone.
2. Apple's widget reload budget, the WidgetKit push body and budget, and the Live Activity lifetime: Apple docs, read in Xcode's documentation viewer before any cadence is promised.
3. That a widget `Button(intent:)` reload lands within about 1 s on the owner's iPhone 12: a simulator, then a device check in task 5.
4. That the layout-engine twin keeps «heights exact» once rows split width: L1's vectors run in TS and Swift, then the W6 gate.
5. The owner's iOS version (C and E need iOS 26+).

**Self-check against §7:**
- No option here adds a second session path.
- Device keys stay out of the extensions.
- Approval stays on the single broker behind Face ID.
- Pods stay unable to publish.
- No `PROTOCOL_VERSION` change: new blocks and doc fields are additive, and D's generic kind rides the existing `live-activity` protocol (a new kind name is checked against `live-activity.ts` in task 2's plan).
- Only E would change a §7-adjacent rule (the relay holding a payload), which is why it is a separate owner decision.

## Owner answers

*— claude-opus-5-5 (orchestrator), 2026-12-21*

- **Q1: native subset (1b), not images.** Owner 2026-12-21 ~03:00, «Ok pezzi nativi». He pointed at the Claude app's design step as the model to match: before building, Claude writes a `look.json`, a design brief that is not the widget itself. It records the level, the use, the core content, what was asked, whether to follow the theme, and a list of «things» to draw (sky gradient, thermometer, sun disc, hourly strip…). Then it lists 3–4 **ideas**, each with a name, a body, `holds` (what each visual element *means*: «fill height is the temperature»), a `detail` restraint («no ticks»), `ground` (a 3–4 hex palette), a type style (`rounded`/`default`), a row model («hour columns: time, icon, temp»), a `fit` score and `calm`. One of them is marked `own`. **Open follow-up for the layout slice:** the brief uses free hex palettes, which conflicts with Q1's «closed token palette, no arbitrary hex». The point to put to the owner is to allow free colours behind a contrast check (text vs ground ≥ 4.5:1, meaning never by hue alone, owner colour-blind) and an explicit `theme` choice. Also consider a `look` step in `widget_check`: the agent proposes 2–4 ideas with `holds` and picks one before it writes the blocks.
- **Q1b: free colours, YES** (owner 2026-12-21 ~03:05, «Si»). Free hex palettes are allowed, behind an automatic legibility check (text vs ground contrast ≥ 4.5:1, meaning never by hue alone). This replaces Q1's «closed token palette only» for colours.
- **Q2: capsules / chips, YES, and a wider rule** (owner 2026-12-21 ~03:15): «quello è il mio gusto personale, non deve limitare la creatività del modello nel costruire i widget, dobbiamo poter permettere di usare qualsiasi componente per i widget». **Rule:** the owner's taste (minimalism, no rounded inset cards, thin icons) governs tentacle's OWN UI. It does NOT govern what the agent builds for a user. Every native component WidgetKit allows is available to widget authors. The only limits are WidgetKit's own and the legibility/accessibility check (Q1b).
- **Q3: buttons, YES, wider than proposed** (owner 2026-12-21 ~03:18, «Si»). Widgets may carry any App Intent button or toggle whose effect stays ON THE PHONE: refresh now, mark done, next view or page, show or hide a detail. This revises milestone 1 decision 3. Buttons that reach the assistant are Q4.
- **Q4: no approve or deny from a widget** (owner 2026-12-21 ~03:20, «Ok»). The widget shows the ask with «Apri per decidere ›», which opens the app on that ask (Face ID optional). The decision goes through the app and the single broker. The device key stays out of every extension.
- **Q5: silent PC → Home Screen values: not now** (owner 2026-12-21 ~03:22, «Ok»). First build and try the Live Activity (D) and the values carried in existing pushes (A). Decide on a sealed relay drop + WidgetKit push (E+C) only if something is still missing after real use.
- **Q6: the Live Activity shows generic PC jobs, YES** (owner 2026-12-21 ~03:24, «Ok»): builds, tests, deploys, long commands and downloads, with progress, elapsed time and a done or failed end state. Each job is opted in explicitly by the agent or a command, never automatically for every tool. A `staleDate` marks it «non aggiornato» if the Mac stops updating. Sealed state as today.

**All six answered.** Next: promote into slices of `feat/home-widgets` after milestone 2, in the recommended order (counters → Live Activity PC jobs → layout subset with free colours + `look` step → sequences → phone-local buttons → W5 queue values).
- **Look brief: optional, and alternatives on request** (owner 2026-12-21 ~08:15, «Ok e il modello deve essere in grado di mostrare le alternative»). The agent writes the `look` brief when the look matters: the user asked for a style, the widget is visual, or it is the first version of a new widget. It skips the brief for simple widgets. The brief is not shown by default: the agent picks one idea itself. **The agent MUST be able to show the alternatives:** on request («fammi vedere altre idee») it renders the brief's other ideas as previews in all 3 sizes, and the user picks one. The brief is stored with the widget, so a later edit keeps the chosen style.
- **Widget sources: ask on the FIRST use of each new site** (owner 2026-12-21 ~09:20, «Ok»; replaces milestone 2's provisional «ask only for home-network addresses», which failed review: DNS rebinding, IANA gaps). When `widget_check`/`widget_publish` meets a source host not yet approved, it raises a normal permission ask through the single broker («Il widget «X» leggerà dati da un sito: <host> — il telefono lo contatterà circa ogni N minuti, senza mandare tuoi dati», with Allow once, Always for this site, Deny). «Always» is remembered per host for every widget. Auto mode proceeds without asking and notes the site in the chat. No address classification is needed for the decision. Deny → the agent explains and proposes an alternative. The phone only fetches hosts that were approved when the widget was published.
- **Previews use the widget's OWN SwiftUI code** (owner 2026-12-21 ~10:20, «Ok»; he spotted that a React Native re-drawing of every SwiftUI component would drift from the real widget). (1) **Phone chat:** the preview is a native SwiftUI view hosted inside the React Native chat row (an Expo native view hosting the shared WidgetCore renderer that the extension uses), showing the 3 sizes side by side, pixel-identical, with live counters ticking. (2) **Mac, for the model:** the same renderer, built for macOS, renders the 3 sizes to PNG with ImageRenderer. `widget_check` returns these images to the agent, so it LOOKS at its widget (legibility, balance) before publishing and can correct it. (3) **TUI and web:** show the same PNG, or a text twin where images cannot be shown. The look brief's alternatives are rendered the same way. The React Native preview stays only as a temporary fallback until (1) ships.
- **Look brief REMOVED and one size per widget** (owner 2026-12-21 ~14:20, after testing with the local model; supersedes the look decisions above). «Invece che fare il widget in 3 formati direi poi di far chiedere dal modello all'utente quale dei 3 formati widget vuole creare, uno solo dei 3» and, asked «Vuoi che tolga il look dalla descrizione dei widget e lo sostituisca con le alternative mostrate come anteprime vere quando le chiedi?», «si grazie». Evidence: docs with `look` were 9–11 KB, caused most first-try failures, and the model dropped `look` to publish. The model asks which size, thinks in its own reasoning, shows alternatives as real previews on request, and edits start from the published widget. Built on feat/home-widgets.
