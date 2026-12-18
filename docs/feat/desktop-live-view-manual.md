# feat/desktop-live-view-manual — watch a Mac window live from the phone, without the model

> **Status:** implementation (APPROVED — owner delegated the details, 2026-12-18)
> **Branch:** `feat/desktop-live-view-manual`
> Type: feat · **Size:** L (four slices: three M + one S) · **Blast:** load-bearing · **Suited:** Opus executes slices 1–2 (helper, daemon + protocol + client); Sonnet may execute slices 3–4 (phone, TUI row); **mandatory fresh-context Review** of slices 1–2, red-teaming the view-only latch and the D4/LV1 rule this replaces
> **Changelog:** `changelog.d/desktop-live-view-manual.added.md` (one bullet: «Watch a Mac window live from the phone without the model — view-only, behind the Mac's `desktop.phoneView` switch (off by default); the Mac always shows who watches, ⌃⌥⎋ closes it.»)

## Context

*— claude-opus-5-5, 2026-12-18*

**The ask** (owner 2026-12-18): open the live video of a Mac window from the phone **without a model turn**, choosing the window from a list. The eval (`docs/eval/desktop-live-view-manual.md` at `a7ec96980`; its full analysis is in git history and summarised here) was approved and promoted the same day.

**Why it is impossible today** — the media path is complete; the permission to use it without the model is missing:

| Today | Where |
|---|---|
| Every live request names a `leaseId`, «NEVER a window» | `packages/protocol/src/desktop.ts:187-200` |
| A start without a live lease of that id is `gone` | `packages/tools/src/desktop.ts:1147-1152` |
| A lease dies with its turn, and its stream with it | `packages/tools/src/desktop.ts:1290-1302` |
| One stream per **session** (a second start supersedes) | `packages/tools/src/desktop.ts:855`, `:1161-1163` |
| The helper `arm` accepts only `lease`/`once` | `native/desktop-mac/Sources/TentacleDesktop/main.swift:355` |
| The helper streams only a `lease` token | `native/desktop-mac/Sources/TentacleDesktop/LiveStreams.swift:168-172` |
| Any live token passes the acting front door (can type/click) | `main.swift:244-251` |
| One session per latch (`busy`) | `Control.swift:187`, `:193` |
| A person's input ends everything armed | `Control.swift:721-722` |
| The window list is only a model tool that asks every time | `packages/tools/src/desktop.ts:1925-1970` |
| With no lease the Mac menu says «not controlling anything» | `StatusModel.swift:82-84` |

**Owner answers (2026-12-18), binding:**

- **Q1 view-only.** Control from the phone is a separate future eval.
- **Q2 one switch on the Mac**, off by default, for every phone paired with this daemon.
- **Q3 no per-open confirmation on the Mac**; the Mac always shows who watches and what; ⌃⌥⎋ closes.
- **Q4 30 min**, +30 with one tap, 4 h maximum ahead.
- **Q5 list by name** (no thumbnails: nothing is captured before the choice).
- **Mockups** (`.tentacle/mockups/desktop-live-view-manual/index.inline.html`, Italian text, not code): entry **1A** (row in the hub's «More», a badge while a view runs) + **1B** (second door in Tools) + **1C** (dimmed with the reason); picker **2A** (list by name, grouped by app); live **3B** (full screen + bottom strip: quality, +30 min, Close) + **3C** (landscape); Mac **4a** (✓ row in the menu-bar menu + a TUI row) + **4b-A** (inverted capsule «iPhone · Mail 24:10», menu «Stop watching ⌃⌥⎋»); errors **5A/5B/5C**.
- **Owner rules:** product strings through a localisation layer, English default, no Italian literals in code, no hardcoded words of any language; `neverCapture` windows are never listed nor streamed.

**Repro** (capability missing, 2026-12-18, on this branch = `main` `a7ec96980`), `.tentacle/tmp/desktop-live-view-manual/repro.ts`:

```ts
import { DesktopLeaseStateSchema, Method } from "@tentacle/protocol";
const all = Object.values(Method as Record<string, string>);
console.log("desktop methods:", all.filter((v) => v.includes("desktop")).join(" "));
console.log("has desktop_windows:", all.includes("session/desktop_windows"));
console.log("has desktop_view_open:", all.includes("session/desktop_view_open"));
console.log("lease state keys:", Object.keys(DesktopLeaseStateSchema.shape).join(","));
```

```
desktop methods: session/desktop_lease_stop session/desktop_lease_extend session/desktop_pause_answer session/desktop_thumbnail session/desktop_live_start session/desktop_live_stop session/desktop_live_report session/desktop_live_ice
has desktop_windows: false
has desktop_view_open: false
lease state keys: lease,ended,paused
```

plus `main.swift:355` (`kind == "lease" || kind == "once"`): the helper refuses any other grant kind.

## Implementation

*— claude-opus-5-5, 2026-12-18* · **APPROVED** (owner delegated the details 2026-12-18; no choice below weakens an AGENTS §7 trust rule — see *Orchestrator decisions*)

### Load-bearing assumption

**A view token can never act, because every acting op looks ONLY in the first latch.** All acting ops (input, focus, close, launch, clipboard) pass one front door, `actingToken`, which reads `control.latch.lookup(token)` (`main.swift:244-251`; `tokenOnly` `:255-257` and `actingWindow` `:261-270` both call it). A view token stored in a **second** `ActionLatch` instance is therefore `not_armed` for every acting op by construction, not by a check someone can forget. Slice 1's first red test proves it over EVERY op that calls `actingToken` (enumerated by grep in the test's header, so a new op added later without the front door is caught by the review checklist).

### Preconditions

- **Device-only gate exists:** `requireDesktopDevice` refuses every non-`device` principal (`packages/daemon/src/connection.ts:1555-1560`); the principal carries the device's `id` and optional `name` (`connection.ts:285`).
- **Connection close stops the connection's streams**, keyed `${sessionId}\0${leaseId}` (`connection.ts:332`, `:441-453`, `:874`): reusable for views.
- **Only `serve` has a desktop port**; the worker and pod daemons pass none (`packages/daemon/src/desktop-port.ts:1-5`) — the pod-not-trusted rule holds with no new code.
- **`desktop_lease` is a `display` update** (`packages/protocol/src/updates.ts:685`) and the payloads are strip schemas: a new optional field is dropped by an older client.
- **The window list + `neverCapture` filter already exist as pure code:** `windowListView` (`packages/tools/src/desktop-window-view.ts:88`), `isNeverCapturedWindow` (`:43`), fed by `windowsNow` (`desktop.ts:1449-1453`); `neverCapture` is resolved from defaults ∪ the person's (`desktop.ts:247-248`; password managers in `packages/config/src/defaults.ts:123-139`). The classifier is TS's, never the helper's (`desktop.ts:1455-1457`).
- **The person's input stop reads only the acting latch:** `guard latch.isArmed else { return }; stopAll(reason: userInput)` (`Control.swift:721-722`).
- **The kill switch is one Carbon hotkey** → `stopAll(reason: hotkey)` (`Control.swift:727-762`); `stopAll` clears the latch and stops each token's stream (`Control.swift:537-549`).
- **The helper keeps the display awake while streaming** (`Stream.swift:307`, `:538`) and streams only on-screen windows (`Actions.swift:32`).
- **The cross-process indicator rule:** an armed helper always shows its icon (`IndicatorGroup.swift:23-31`); `armed` is the one-helper-holds-tokens lock (`IndicatorGroup.swift:1-17`).
- **The probe's additive facts** pattern (`stream: true`, `Probe.swift:36-55`, `:140`).
- **Old daemon reads as «update tentacle on the computer»** (`packages/client/src/remote-client.ts:540-541`).
- **The phone app has no i18n layer** (`docs/feat/mobile-file-view.md:146`; `apps/mobile/src/live-quality-view.ts:8` has an ad-hoc `"it" | "en"`): this feature adds the copy table it needs (decision O3).
- **The TUI consumes no `desktop_lease` today** (`packages/client/src/mapping.ts:464-466` routes it to `onSessionDesktopLease`; no consumer under `packages/tui/src`).

### Design

**The rule that changes, stated openly.** D4/LV1: a client can never point the capture at a window. Here a paired phone can — for **viewing only**. What replaces it, all enforced on the Mac side: (1) a paired device only; (2) `desktop.phoneView` on; (3) an id a **fresh** helper list still contains, on screen, for the **same app**; (4) `neverCapture` checked again at open over every name the window carries (`windowNames`); (5) the window fixed for the view's life (a new window = a new open); (6) the token lives in a latch no acting op reads.

#### Slice 1 — helper (`native/desktop-mac`), M · load-bearing

- `ArmedToken.kind` gains `"view"`; `armResult` accepts `lease|once|view` (`main.swift:355`). A `view` arm goes to `control.viewLatch` (a second `ActionLatch`), never to `control.latch`.
- The view arm's controls gate is **hotkey only** (`controls.hotkey == true`): the kill switch must work, the input tap is not needed (typing does not end a view). Locked screen → refused `locked` (`requireUsableDesktop`, `Probe.swift:155`).
- The view latch **does not take the group's `armed` lock**: the agent (this or another tentacle process) is never `busy` because of a view. One view per helper: a second view arm replaces the first (newest wins; the old token's stream stops with `superseded`).
- `LiveStreams.startStream`: looks up the token in `latch` (must be `isLease`) **or** `viewLatch` (must be `kind == "view"`); `stillLeased` reads the latch that owns it, same window (`LiveStreams.swift:168-185`).
- **Stops:** ⌃⌥⎋ and the menu's Stop clear **both** latches (reason `hotkey` / `menu`); a person's input clears **only** the acting latch (unchanged `Control.swift:721-722`); `controls-lost` clears both (fail closed: a dead kill switch must not leave a view running); `disarm` and expiry look in both. Each cleared view token emits `stopped{reason}` like a lease token.
- **Indicator (4b-A + 4a):** while a view is held the icon is ALWAYS shown (`indicatorShow(armed: armed || viewing, …)`) with its own shape (an eye glyph, never only a colour) and a text capsule «<device> · <app> mm:ss»; menu rows: «✓ Watched from <device>», «<app>», «<mm:ss> left», **«Stop watching ⌃⌥⎋»**. The «not controlling anything» early return (`StatusModel.swift:82-84`) is taken only when neither latch holds a token. Helper strings are English (the helper has no localisation; owner rule: English default).
- **Probe:** additive `view: true` when the helper accepts view arms (`Probe.swift:36-55` pattern). Without it the daemon never offers the feature.
- **Live use needs a rebuilt helper:** the owner re-grants Screen Recording + Accessibility (TCC) to the new build, or it ships after Developer ID signing — the Execution records which.

#### Slice 2 — protocol + tools + daemon + client, M · load-bearing

**Protocol (`packages/protocol/src/desktop.ts`, `methods.ts`) — additive, no `protocol.d` note:**

- `session/desktop_windows {sessionId}` → `{ok, windows?: [{id, app, title, width, height, focused}], hiddenCount?, notShownCount?, reason?: "disabled"|"unsupported"|"locked"|"failed"}` (reason `.catch(undefined)`-tolerant, open for newer daemons). Titles go only to the asking device, inside the E2E channel.
- `session/desktop_view_open {sessionId, windowId, app}` → `{ok, viewId?, expiresInMs?, reason?: "disabled"|"unsupported"|"locked"|"gone"|"not-shown"|"failed"}`.
- `DesktopLeaseState.phoneView?: { available: boolean; why?: string; view?: { viewId, device, app, expiresInMs, extensions, live?: DesktopBannerLive }; ended?: string }`. **No window title** (this state reaches every client of the session). `why` (open string): `off` | `no-helper` | `no-stream` | `old-helper`.
- `DesktopLiveStart/Stop/Ice/Report.leaseId`: doc comment becomes «a lease's or a person's view id»; shape unchanged. `desktop_lease_stop` / `desktop_lease_extend` accept a view id the same way.
- **Versioning (AGENTS §7):** two new methods + one optional field + a widened meaning of an id the daemon itself minted; nothing removed, no meaning an older peer relies on changes → no bump. An older daemon answers `MethodNotFound` (already read as `DESKTOP_OLD_DAEMON`); an older phone strips `phoneView`. `protocol.json` regenerates at merge.

**Tools (`packages/tools`):**

- New `desktop-views.ts`: the **person's view store**, beside `DesktopLeases`, never reachable from a tool: `{id, token, sessionId, window:{id, app}, deviceId, deviceName, owner, openedAt, expiresAt, extensions, streamedAt}`; one view per Mac (newest wins → old one ends `superseded`); expiry timer (30 min; extend +30, capped at 4 h ahead of now — the lease ceiling); **idle end** after 2 min with no running stream; `onHelperEvent(stopped{token})` ends the view with the helper's reason; `helperExited` ends all; `lastEnd(sessionId)`.
- `createDesktopToolset` API gains `windowsForPerson(sessionId)`, `viewOpen(sessionId, windowId, app, device, owner)`, `viewClose(viewId, owner, reason)`; `leaseView(sessionId)` adds `phoneView`.
- **Live records keyed by live id, not by session.** `liveRecord(sessionId)` (`desktop.ts:829-840`) becomes `liveTarget(sessionId, id)` → a lease record **or** a view (`{token, window}`); `streams`, `ended`, `ices`, `thumbs` are keyed by live id (`desktop.ts:876`, `:891`, `:1053`, `:1311`), so a lease stream and a view stream in one session never supersede each other; «latest start wins» stays per id. The watch at `:1290-1302` ends any stream whose id is neither a live lease nor a live view.
- Open checks (in order): config `phoneView` && `liveVideo` → else `disabled`; probe `stream && view` → else `unsupported`; fresh `windowsNow`; the id is in `windowListView(...).shown` with the same `app` → else `gone`; `isNeverCapturedWindow` over `windowNames` → `not-shown`; then `arm {kind:"view", token, window, app, title, session: "<device> · <app>", expiresInMs}` (helper `locked` → `locked`). The device name is capped and stripped of control characters before it reaches the helper or the state.
- Log lines (daemon log only): `desktop view open device=… app=…` / `desktop view end device=… app=… after=…s reason=…` — **never the title**.

**Config (`packages/config`):** `desktop.phoneView` (boolean, default `false`, file-only like `desktop.liveVideo`, read by `daemon` only, never carried to a pod; meaningful only with `desktop.liveVideo`) in `resolve.ts` + `key-docs.ts`.

**Daemon (`packages/daemon`):** `desktop-port.ts` gains `windows`, `viewOpen`, `viewClose`; `connection.ts` dispatches `DesktopWindows` / `DesktopViewOpen` behind `requireDesktopDevice` (device name from `principal.name`, fallback «a phone» from the copy layer on the phone side — the daemon sends `undefined`, never a literal); `Connection` remembers its open views and `close()` ends them `detached` (beside `liveStreams`, `connection.ts:441-453`); `hosted-session.ts` forwards. The `desktop_lease` update is re-sent to the view's session on every view change (existing `watch` path, `hosted-session.ts:1730-1731`).

**Client (`packages/client`):** `RemoteSession.desktopWindows()` / `desktopViewOpen(windowId, app)`; `phoneView` mapped through the existing `onSessionDesktopLease`; `MethodNotFound` → `DESKTOP_OLD_DAEMON`.

#### Slice 3 — phone (`apps/mobile`), M · cross-module

Pure modules first (AGENTS §7 «logic in pure modules»), components only render:

- `desktop-view-copy.ts` — **the localisation layer for this feature**: a keyed table, `en` (default) and `it`, chosen from the device locale (`Intl.DateTimeFormat().resolvedOptions().locale`, the app's existing source); every string of entry, picker, strip and end lines comes from here. No string literal in components; no keyword matching on any language.
- `desktop-view-model.ts` — entry state (1A/1B enabled, 1C dimmed with `why`), picker rows grouped by app, front window first, footer counts («N minimised or on other Spaces · M not shown»), strip view-model (app · countdown, quality, +30, Close; when the agent holds the same window, its action word + Stop as a separate control — Close ≠ Stop), end view-model (5A closed on the Mac → back to the list, no auto-reconnect; 5B time over / window closed → «Reopen»; 5C connection lost → «Reopen»).
- Entry: one function serves the hub's «More» row and the Tools sheet desktop row; badge promotes it into the fan while a view runs (`FAN_MAX`, `apps/mobile/src/hub-actions.ts:122`, `:292-295`).
- Live: reuses `desktop-live-page.ts` and the quality choice; full screen portrait + landscape (3C).
- After an ICE failure while the view is still open (not after a Mac stop), the phone restarts the stream **once** (new `desktop_live_ice` + `desktop_live_start`) — the long-relayed-view fallback.

#### Slice 4 — TUI row (4a), S · contained

A pure `packages/tui/src/desktop-view-row.ts` maps `phoneView.view` to «◉ <device> watching <app> · mm:ss», rendered as one status row; subscribed via the existing `onSessionDesktopLease`. English default; no title.

#### Orchestrator decisions (owner delegated the details)

- **O1 — the view arm requires the hotkey, not the input tap.** *Recommended:* the kill switch is the owner's Q3 safety; Input Monitoring only serves «typing stops the agent», which a view must not do. Not a §7 weakening: a view cannot act.
- **O2 — `controls-lost` ends views too.** *Recommended:* fail closed when the kill switch may be dead.
- **O3 — a per-feature copy table (`en` default + `it`) instead of a whole-app i18n layer.** *Recommended:* smallest shape that satisfies the owner rule; the app-wide layer is a follow-up (TODO).
- **O4 — `phoneView` inside `DesktopLeaseState`, not a new update kind.** *Recommended* (eval): an older phone silently strips a field but prints «unsupported» for a new kind.
- **O5 — reuse `desktop_lease_stop` / `_extend` with the view id**, the extend capped at 4 h ahead. *Recommended:* no new methods for actions that already exist; a `token` client may **stop** a view (stopping is always safe) but never open or extend it (extend stays device-only, `connection.ts:838`).
- **O6 — a view ends when its connection closes** (network loss, app killed). *Recommended:* a view never outlives the socket that opened it; reopening is one tap.
- **O7 — TUI row as its own S slice (4).** *Recommended:* honours mockup 4a without blocking slices 1–3.
- **O8 — the helper's Mac strings are English only.** *Recommended:* the helper has no localisation today; English default satisfies the owner rule; a localised helper is a follow-up.

No decision above weakens an AGENTS §7 trust rule: the single broker is untouched (no agent effect, no approval created or remembered); a pod has no desktop port; nothing persists; the model cannot open, extend or read a view (no tool reads `desktop-views.ts`).

### Files

In dependency order (smallest diff):

1. `native/desktop-mac/Sources/TentacleDesktop/Control.swift` (`kind: "view"`, `viewLatch`, stop paths), `main.swift` (`armResult`), `LiveStreams.swift` (lookup in both, `stillLeased`), `StatusModel.swift` + `StatusItem.swift` (capsule, menu rows), `IndicatorGroup.swift` (`viewing` shows), `Probe.swift` (`view: true`); tests in `native/desktop-mac/Tests/TentacleDesktopTests/ControlTests.swift`, `LiveStreamsTests.swift`, `IndicatorGroupTests.swift`, `ProtocolTests.swift`.
2. `packages/protocol/src/desktop.ts`, `methods.ts` (+ `test/desktop-live.test.ts`).
3. `packages/config/src/resolve.ts`, `key-docs.ts`.
4. `packages/tools/src/desktop-views.ts` (new), `desktop.ts`, `desktop-wire.ts` (probe `view`, arm kind), `index.ts` export (+ `test/desktop-views.test.ts` new, `test/desktop-live.test.ts`).
5. `packages/daemon/src/desktop-port.ts`, `connection.ts`, `hosted-session.ts`, `serve` wiring of `phoneView` (+ `test/desktop-view-journey.test.ts` new, `test/desktop-live-rpc.test.ts`).
6. `packages/client/src/remote-session.ts`, `remote-client.ts` (+ `test/desktop-lease.test.ts`).
7. `apps/mobile/src/desktop-view-copy.ts`, `desktop-view-model.ts` (new), `hub-actions.ts`, the Tools sheet row, `session-screen-controller.ts`, the picker + live screens under `apps/mobile/src/screens/`; `apps/mobile/test/desktop-view-model.test.ts` (new); `apps/mobile/e2e/flows/51c-desktop-view.yaml` (+ fixture in `e2e/desktop-fixture.ts`).
8. `packages/tui/src/desktop-view-row.ts` (new) + its render site; `packages/tui/test/desktop-view-row.test.ts`.
9. `changelog.d/desktop-live-view-manual.added.md`; `TODO.md` follow-ups (app-wide i18n, localised helper, phone control eval).

### Failure modes

| Failure | Convergence |
|---|---|
| `phoneView` off / `liveVideo` off | `phoneView.available=false, why=off`; open → `disabled`; entry 1C dimmed with the reason |
| Helper missing, no TCC grant, old helper (no `view` probe) | `why=no-helper|old-helper`; open → `unsupported` |
| Mac locked at open | `locked`, «the Mac is locked»; nothing unlocks it remotely |
| Locked / window hidden while watching | existing `hidden` state; resumes on unlock |
| Display already asleep at open | **not measured** — slice 1 measurement M1; if no frame comes, the stream ends `failed` and the strip says so (never a frozen black picture with no reason) |
| Window closed between list and open | `gone`; the picker refreshes |
| Window id reused by another app | app mismatch → `gone` |
| `neverCapture` app picked (stale list, crafted id) | `not-shown`; never armed, never streamed |
| Window closes while watching | helper `noSuchWindow`/stream stop → view ends `window-closed`; phone 5B |
| ⌃⌥⎋ / menu Stop on the Mac | both latches cleared; view ends `hotkey`/`menu`; phone 5A, back to the list, **no auto-reconnect** |
| Person types on the Mac | acting latch only: the agent stops, the view goes on |
| Agent holds a lease on the same window | separate latches and stream ids; two captures of one window — **measurement M2** |
| Agent starts acting on the watched window | its normal ask; the strip gains the action word + Stop (separate from Close) |
| Second phone opens a view | newest wins; old view ends `superseded`; old phone reads «Open on <device>» |
| Expiry (30 min, or extended) | daemon timer + helper expiry backstop → `expired`; phone 5B with «Reopen» |
| View open, no stream for 2 min | ends `idle` (no forgotten grant) |
| Connection closes (network, app killed, phone revoked → socket closed at next 1 s poll) | `Connection.close` ends its views `detached`; the helper token is disarmed |
| Helper or daemon restarts | views are memory-only → ended; nothing reopens by itself |
| Relayed view > ~15 min (TURN credential 600 s + allocation) | **measurement M3**; fallback: phone restarts the stream once on ICE failure while the view is open |
| Race: stop lands while `arm` in flight | existing `since`/`stopSeq` guard in `ActionLatch.arm` (`Control.swift:176`) applies to the view latch too |
| Race: open while the previous view's stop is in flight | ids differ; the store ends the old id first, then arms the new |
| Old phone, new daemon | strips `phoneView`; no entry; nothing breaks |
| New phone, old daemon | no `phoneView` → entry dimmed «update tentacle on the computer»; direct call → `MethodNotFound` → same text |
| `token` client / web client calls open or list | `Unauthorized` (`requireDesktopDevice`) |
| Windows PC helper | no `view` probe → `unsupported`, entry dimmed |

No silent drop: every end carries a reason to the phone (`phoneView.ended`) and one daemon log line.

### Tests

All **red before green** (§9), each with a mutation that turns it red.

Slice 1 (Swift, `swift test`):
- a `view` token is `not_armed` for **every** op that calls `actingToken` (input, focus, close, launch, clipboard, …) — mutation: store views in `latch` → red;
- a view arm does not make an agent `arm` `busy`, and does not take the group's `armed` lock;
- a person's input (`stopAll(userInput)` path) leaves the view token; ⌃⌥⎋ / menu / controls-lost clear it and emit `stopped{reason}`;
- `startStream` accepts a view token, `stillLeased` false after the view's disarm; a `once` token still refused;
- `statusMenu` with only a view shows «Watched from …» and «Stop watching ⌃⌥⎋», never «not controlling anything»; `indicatorShow` true while viewing;
- probe reports `view: true`.

Slice 2 (`bun test packages/tools/test/desktop-views.test.ts`, `packages/daemon/test/desktop-view-journey.test.ts`):
- `token` and web principals refused for `desktop_windows` and `desktop_view_open`;
- a `neverCapture` window is neither listed (counted in `notShownCount`) nor openable (`not-shown`), including under an alias name;
- a lease stream and a view stream in ONE session do not replace each other (mutation: key `streams` by session again → red);
- expiry at 30 min with an injected clock; +30 extends; capped at 4 h ahead;
- idle end after 2 min without a stream; connection close ends the view `detached`;
- `phoneView` never carries a title (asserted on the serialized update).

**Core journey test** (`packages/daemon/test/desktop-view-journey.test.ts`, the `desktop-live-hd-journey.test.ts` pattern: real `Connection` + `SessionHost` + real desktop toolset + a fake helper at its real `arm`/`windows`/`stream_start`/event boundary; the phone fake with its real `initialize` capabilities, **no turn running, no model call**):
1. phone lists windows → picks one → `desktop_view_open` ok → `desktop_live_ice` + `desktop_live_start` with the view id → answer; the fake helper got `arm{kind:"view"}` and `stream_start` on that token; `phoneView.view` shows device + app;
2. `desktop.phoneView` off → list and open refused `disabled`;
3. the fake helper emits `stopped{token, reason:"hotkey"}` (⌃⌥⎋) → `phoneView.ended = "hotkey"`, the stream ended, no restart;
4. injected clock +30 min → `expired`, helper `disarm` sent.
Cross-cutting rules it crosses: forward-compat (an older-client variant strips `phoneView` and the update stays `display`), permission routing (asserts the `PermissionBroker` spy saw **zero** asks), single broker untouched.

Slice 3: `apps/mobile/test/desktop-view-model.test.ts` (entry states, picker grouping/order/footer, strip Close ≠ Stop, end lines; every string from the copy table: a test fails if a component file contains a non-ASCII product literal). **Simulator e2e** `apps/mobile/e2e/flows/51c-desktop-view.yaml` against the desktop fixture: More → «Watch the Mac» → picker → live → Close; switch off → dimmed 1C; Mac stop → 5A. Screenshots (light + dark of picker and live, landscape 3C) pasted into Execution.

Slice 4: `desktop-view-row.ts` pure test + one `ink-testing-library` frame.

**Measurements (open; recorded in Execution, privacy rule: «the second Mac», «the test iPhone», no addresses):**
- **M1 display already asleep** (slice 1): on the second Mac, `pmset displaysleepnow`, then open a view from the phone; record first frame or the refusal.
- **M2 two captures of one window** (slice 1/2): agent lease stream + person's view on the same window together; record both pictures and helper/sidecar CPU.
- **M3 long relayed view** (slice 2): phone on cellular, 40 min; record whether the stream drops near 10–15 min and whether the one-shot restart recovers; and the TURN allowance used.
- **Live use** (AGENTS §10): one real open → watch → ⌃⌥⎋ on the owner's iPhone with the rebuilt, re-granted helper.

## Execution

*— claude-opus-5-5, 2026-12-18* · **Slices 1–2 DONE; slices 3 (phone) and 4 (TUI row) NOT STARTED** (this executor ran out of context budget; they are the Sonnet-suited slices of the plan).

**Load-bearing check re-run first (holds):** every acting op reaches `actingToken`, which reads `control.latch.lookup` only (`main.swift:244-251`; `tokenOnly`, `actingWindow` call it). Proven by `ViewLatchTests.testAViewTokenIsNotArmedForEveryActingOp`, which also pins the op list (`HelperOp.allCases` = acting ∪ not-acting), so a new op has to be classified.

**Slice 1 — helper (as built).**
- `Control.swift`: `ArmedToken.kind` `view` (+`isView`); `ActionLatch.armView` (hotkey only, one view per latch → replaced tokens returned, `since` guard as `arm`); `DesktopControl.viewLatch` (second `ActionLatch`, same clock, no `onIdle` → no group `armed` lock); `armView` emits `stopped{superseded}` for a replaced view; `stopAll(reason:views:)` clears both latches except on the person's input (`views: false` in `tapFired`); tap-lost (controls-lost) clears both and stops their streams; `tick` collects expiry from both; `disarm` reaches both; `refresh` paints `watching` and calls `group.setViewing`.
- `main.swift`: `arm` accepts `lease|once|view`; a `view` goes to `control.armView`, never `armOutcome`. **Drift:** `stream_start` no longer passes `actingToken` (it would refuse a view token); it takes the bare token and `LiveStreams.startStream` accepts only a `lease` in `latch` or a `view` in `viewLatch` (a `once` stays refused).
- `LiveStreams.swift`: `viewLatch` injected; `holder()` = lease-or-view; `stillLeased` uses it.
- `IndicatorGroup.swift`: `setViewing`; `evaluate` shows `armed || viewing`.
- `StatusModel.swift` / `StatusItem.swift`: `Watching` (device from the `<device> · <app>` label, fallback «a phone»), capsule «◉ <device> · <app> mm:ss» as the button title beside the icon, menu rows «✓ Watched from …», app, «mm:ss left», «Stop watching ⌃⌥⎋» (→ `stopAll(menu)`); «not controlling anything» only when neither latch holds a token. **Drift:** the capsule is the status button's text with the eye glyph «◉», not a custom-drawn inverted capsule (presentation only).
- `Probe.swift`: additive `view: true`.
- Tests: new `Tests/TentacleDesktopTests/ViewLatchTests.swift` (11 tests; plan named ControlTests/LiveStreamsTests/… — kept in one new file). `swift test`: **241 tests, 4 skipped (opt-in), 0 failures.**
- Mutations (all four in one run, then reverted): `actingToken` also reading `viewLatch` → the every-op test red (7 assertions); `tapFired` with `views: true` → person-input test red; `LiveStreams.holder` ignoring the view latch → stream test red; `indicatorShow(armed: armed)` → icon test red. Output: `Executed 11 tests, with 10 failures`.
- **Not done:** rebuilt helper + TCC re-grant, measurements M1/M2 (need the second Mac).

**Slice 2 — protocol + config + tools + daemon + client (as built).**
- Protocol: `DesktopPersonViewSchema`, `DesktopPhoneViewStateSchema`, `DesktopLeaseState.phoneView` (`.catch(undefined)`), `session/desktop_windows`, `session/desktop_view_open` (+ registry, JSON-schema fixtures, `protocol.json` regenerated). **Drift:** the `desktop_lease` UPDATE schema (`updates.ts:521`) lists its fields separately from `DesktopLeaseStateSchema`, so `phoneView` was added there too (found by the journey: without it the field was stripped on the wire). **Drift:** the result `reason`s are plain open strings (no `.catch`): the `.catch` made zod and the JSON Schema disagree (`json-schema.test.ts`). No `protocol.d` note (additive).
- Config: `desktop.phoneView` (schema, resolve + source, key-docs); `docs/guide/configuration.md` table regenerated (`bun run docs:config`).
- Tools: new `desktop-views.ts` (`DesktopViews`: 30 min, +30 capped 4 h ahead, idle 2 min, newest wins, `endOwned`, `endAll`, `cleanDeviceName`); `desktop.ts`: `phoneView` gate option, `viewEvery` timer seam, `windowsForPerson`, `viewOpen` (gate → fresh `windows` → `neverCapture` over every name → `not-shown`; not shown / app mismatch → `gone`; arm `kind:"view"`; `locked`/`unsupported`/`failed`), `viewClose`, view stop/extend through `stop`/`extend` with a `view-` id, helper `stopped` for a view token ends the view (no disarm back), `window-closed` stream stop ends it, log lines without title. **Drift (smaller diff than «keyed by live id»):** streams/ended/ices are keyed by a SLOT = the session for a lease (unchanged behaviour), `<session>\0<viewId>` for a view (`slotOf`); lease ids are UUIDs and view ids `view-…`, so they never collide. Thumbnails stay lease-only. `desktop-wire.ts`: probe `view`, offer `view`, arm kind `view`.
- Daemon: `DesktopPort.windowsForPerson/viewOpen/viewClose` (the toolset is the port); `Connection` dispatches both methods behind `requireDesktopDevice` (device name from `principal.name`), remembers sessions with views, `close()` ends them `detached`; `HostedSession.desktopWindows/desktopViewOpen/desktopViewClose`; an attaching client also gets a fresh `desktop_lease` when `phoneView` is present. `serve`: `phoneViewGate(config.desktop, desktopOffer)` (`off|no-stream|old-helper`).
- Client: `RemoteClient`/`RemoteSession` `desktopWindows()`, `desktopViewOpen()`; `MethodNotFound` → `DESKTOP_OLD_DAEMON`.
- **Gap vs plan:** `why=no-helper` is never sent — with no helper `serve` builds no desktop port, so no `phoneView` reaches the phone at all (the phone cannot tell that from an old daemon). Slice 3 must treat «no `phoneView`» as dimmed, with the old-daemon text only on `MethodNotFound`.
- Tests: `packages/protocol/test/desktop-view.test.ts` (4), `packages/tools/test/desktop-views.test.ts` (14), `packages/daemon/test/desktop-view-journey.test.ts` (7, the core journey: list → open → ICE → start; switch off; ⌃⌥⎋; 30 min; socket close; token refused; forward compat — zero permission asks, zero model calls), `packages/client/test/desktop-lease.test.ts` (+1, +2 assertions). Narrow runs: protocol dir 745/0 → 751/0 after the update schema; `packages/tools/test/desktop*` 317/0; journey + live-rpc + hd-journey 25/0; client 12/0; config 715/0.
- Red-before-green: on the base the two methods do not exist (`MethodNotFound` — see Repro) and `phoneView` is absent; non-vacuity by mutation: `slotOf` → session (lease/view coexistence test red); arm `kind:"lease"` (arm test red); `requireDesktopDevice` skipped on open (token test red); helper-stop branch disabled (⌃⌥⎋ journey step red). All reverted.
- **Not done:** M3 (long relayed view), live use on the owner's iPhone (needs slice 3).

Lint: `bunx biome check` on the 22 changed TS files — clean. Whole-repo gate left to the orchestrator.

### Fix round 1

*— claude-opus-5-5, 2026-12-18* · review round 1, findings 1–3.

1. **MEDIUM, FIXED — a view arms only once the icon is on the bar.** `DesktopControl.armView` (`Control.swift`) is now `async` and awaits `confirmIcon()` as `armOutcome` does; no icon → `not_armed` «the indicator could not be shown» (the phone reads `unsupported`), nothing armed. `since` is taken before the wait, so a stop or a disarm during it refuses the arm; the hotkey is read after it. `main.swift` awaits it.
   - Red before the fix: `testAViewIsRefusedWhenTheIconCannotBeShown` → `("armed(updated: false)") is not equal to ("refused(… "the indicator could not be shown")")`; `testAStopOrADisarmDuringTheIconWaitRefusesTheView` red too (`Executed 13 tests, with 3 failures`). That run is also the «no `confirmIcon`» mutation.
   - Mutation `since: since + 99` → the stop test red for `hotkey` and, run alone, for `disarm` (`Executed 1 test, with 2 failures`); reverted.
2. **MEDIUM, FIXED (record) — attribution.** The Execution signature is correct: the exec run's own usage record lists one model, `claude-opus-5-5`. The wrong part is the subject of commit `63648ebb7` («exec (deepseek)»), so slices 1–2 did run on the stronger model, as §10 asks. The commit is not rewritten; the label comes from the chain script (orchestrator's).
3. **LOW, FIXED — a socket closing during `desktop_view_open`.** Calling `viewClose` unconditionally in `close()`, as the review suggested, misses a close that lands during the helper's `windows` call (no view exists yet). So `Connection` remembers `closed`, and an open that returns after it ends the view `detached` (`connection.ts`, `DesktopViewOpen`; O6).
   - Red before the fix: both new journey cases (`windows`, `arm` held at the helper, then `connection.close()`) → `until: timed out … j.ops("disarm").length > 0` (`7 pass, 2 fail`). That run is also the «no closed check» mutation.

Runs after the fixes: `swift test` 243 tests, 4 skipped (opt-in), 0 failures; journey + live-rpc + hd-journey + `desktop-views` 41 pass / 0 fail; biome clean on the 2 changed TS files. **Not verified:** the refusal on a real Mac whose menu bar hides the icon. `confirmIcon` checks that the status item has a window, so an item macOS hides for lack of room may still count as shown (same limit as the lease path); check it in the live use.

### Merge of `main` (2026-12-18)

`main` (`21370657d`), which now has `feat/browser-person-pause`, was merged into the branch. Two files conflicted; both sides are kept.

- `packages/tools/src/desktop-wire.ts`: the offer of an acting helper carries `view` (here) and `watch` (`main`).
- `packages/tools/src/desktop.ts`: this branch moved the lease state into `leaseStateOf`, where `main` added `browserPause()` to the toolset. Both kept. The view store and the lease store stay apart: a view token never reaches the lease store, so it cannot act, pause or resume; a person's pause never reaches the view store.

**Where the two meet.** New journey test in `packages/daemon/test/desktop-view-journey.test.ts`, «a person's pause and an open view live side by side»: with a view open and streaming, the agent's browser act does not wait; the person's mouse pauses the agent while the picture goes on; the phone gets `paused` and `phoneView.view` together; Close, and ⌃⌥⎋ on a view's token, leave the pause in place; Resume leaves the view open; nobody is asked. Mutations, each reverted: a stop event ends the views → red; a paused state drops `phoneView` → red; Close answers the pause too → red.

**Not covered by this test:** the real ⌃⌥⎋ on the Mac stops everything by design; the native `watch` windows are not built yet (`feat/browser-person-pause` B4).

**Gate** on the merged tree: `typecheck` and `lint` clean; `bun run test` 28493 pass, 24 skip, 0 fail. A first run, with other suites on the same Mac (load 52), had 2 failures in files this branch does not touch (`tui/test/queue.test.tsx`, `cli/test/serve-autowake.test.ts`); alone they passed 3 times out of 3, and the second full run was green. No native source changed in the merge.

**Second merge** (`main` `724d7e5f8`, with `fix/desktop-sheet-dialog`): no conflict. Checked by meaning: a dialog's button is pressed only through `input`, which still passes `actingWindow`, so a view token stays `not_armed` for it. `swift test` on the merged helper: 290 run, 5 skipped, 0 fail. `typecheck` and `lint` clean; `bun run test` 28571 pass, 28 skip, 0 fail.

**For the merge with `feat/never-capture-origins`** (not on `main` yet): a view checks `desktop.neverCapture` by app name only. That branch adds the page rule, so `windowsForPerson`, `viewOpen` and `startStream` must then also refuse a browser window that shows a listed site.

*— claude-opus-5-5, 2026-12-18*

## Review

*— claude-opus-5-5, 2026-12-18* · fresh context; **same model family as the plan's author** (shared blind spots possible).

**Verdict: REQUEST-CHANGES** (slices 1–2 only; slices 3–4 and live use not started — the task stays `execution`).

**Findings**
1. **MEDIUM — a view arms without confirming the Mac shows it.** `Control.swift` `DesktopControl.armView` (≈`:589-603`) never calls `confirmIcon()`, while the lease path refuses «the indicator could not be shown» (`armOutcome`, `Control.swift:880-882`). Q3 drops the per-open confirmation *because* «the Mac always shows who watches»; here, if the status item cannot be shown (hidden/overflowed menu bar), `arm{kind:view}` succeeds and the phone streams with no visible capsule. Fix: `guard await confirmIcon()` in the view arm (+ a test with an injected `iconConfirm` returning false → refused).
2. **MEDIUM — executor attribution is inconsistent.** Commit `63648ebb7` says «exec (deepseek)»; the Execution section is signed `claude-opus-5-5`. The plan routes load-bearing slices 1–2 to a stronger model (AGENTS §10). Correct the signature to the model that actually ran, so routing can be audited.
3. LOW (not blocking) — `Connection.close()` racing an in-flight `desktop_view_open` (`connection.ts` `DesktopViewOpen`): the view is added to `viewSessions` after `close()` has drained it, so it lives until the 2-min idle end instead of ending `detached`. Calling `viewClose(owner)` unconditionally would close it.

**Gate:** `bun run test` 28458 pass / 24 skip / 0 fail (no new skip in the diff); `bun run lint` clean; `bun run typecheck` clean; touched TS files 77/0; `swift test --filter ViewLatchTests` 11/0.

**Mutations (reverted, tree byte-identical, `git status` clean):** `Connection.close` not ending views → journey «socket closing ends its view `detached`» RED; dropping the app-mismatch check in `viewOpen` → «app mismatch … is `gone`» RED.

**Premises spot-checked TRUE:** `actingToken` reads only `control.latch` (`main.swift:249-257`); `stream_start` now takes the bare token and `LiveStreams.startStream` accepts only a lease in `latch` or a view in `viewLatch`; `armResult` still runs `requireUsableDesktop` first (locked → refused); live start/ICE/stop stay `requireDesktopDevice`; view extend is device-only.

**Attacks tried:** (a) view token on acting ops — no path (front door + Swift every-op test); (b) person's input → only `views:false` path, hotkey/menu/controls-lost/`armedReplaced` clear both — holds; (c) title leak in `phoneView` / log lines — none; (d) privacy grep (IPs, user/host names, key paths) in the diff — none; (e) extend re-arm racing ⌃⌥⎋ can re-arm a view token in the helper after the stop (TS then ends it without disarm) — same fire-and-forget shape as the lease extend, no stream possible, shown on the Mac until expiry: noted, not blocking.

**Executor behaviour:** drifts declared honestly (slot keying, update schema, `stream_start` front door, `no-helper` gap); scope stopped at slices 1–2 and said so; attribution mismatch (finding 2).

### Round 2

*— claude-opus-5-5, 2026-12-18* · fresh context, same model family as the plan's author.

**Verdict: APPROVE** (slices 1–2; slices 3–4 and live use still open, the task stays `execution`).

- **F1 (icon confirm) — fixed, non-vacuous.** Mutation `confirmIcon() || true` in `armView` → `testAViewIsRefusedWhenTheIconCannotBeShown` RED (`Executed 13 tests, with 2 failures`); reverted.
- **F3 (close during open) — fixed, non-vacuous.** Mutation disabling the `this.closed` branch in `connection.ts` `DesktopViewOpen` → both new journey cases (`windows`, `arm` held) RED (`7 pass, 2 fail`); reverted. The `closed` flag also covers a close during `windows`, which an unconditional `viewClose` in `close()` would have missed.
- **F2 (attribution)** — the fix round says the exec run used `claude-opus-5-5` and that the «deepseek» commit label comes from the chain script. I cannot verify this from the repo, and this fix commit (`37838550b`) carries the same label. Left to the orchestrator to fix the label; not blocking.
- **Regressions:** `armView` now `async`, awaited at its only call site (`main.swift:381`); the `since` guard is taken before the icon wait (stop/disarm during the wait refuse, test pinned). `swift test` 243 / 4 skipped (opt-in) / 0 fail; journey + live-rpc + hd-journey + desktop-views 41/0; `bun run lint` clean; `bun run typecheck` clean. Tree clean after mutations.
- **Still unverified (carried):** a menu-bar item that macOS hides for lack of room may count as shown (same limit as the lease path); check it in the live use.

## Appendix — history

The eval (Context, §1–§6, Review verdict, owner Q1–Q5) is `docs/eval/desktop-live-view-manual.md` at commit `a7ec96980`; promoted 2026-12-18.
