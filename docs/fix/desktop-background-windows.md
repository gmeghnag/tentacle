# fix/desktop-background-windows — a background window never stops desktop control

> **Status:** implementation (APPROVED)
> **Branch:** `fix/desktop-background-windows`
> **Type:** fix · **Size:** L · **Blast:** load-bearing (desktop safety semantics: what counts as the person's stop; native Mac + Windows helpers) · **Suited:** Opus plan + exec, mandatory fresh-context review
> **Changelog:** `changelog.d/desktop-background-windows.changed.md`

## Context

*— claude-opus-5-5, 2026-12-16*

**Owner, 2026-12-16**, answering Q1 of `docs/fix/desktop-app-grant-repeat.md:242`: «non potrebbe
lavorare anche con finestre non in primo piano? il fatto che non lo sia non deve bloccare nulla,
cosa diversa invece è se è stata chiusa». Then «Sì, pianifica e parti» to: a window that is not
frontmost no longer blocks anything; tentacle acts on it through accessibility WITHOUT touching the
person's mouse/focus where it can, otherwise brings it to the front itself and proceeds (no stop, no
re-ask); a CLOSED window stays a clear error; the person's own key/mouse input still stops it
(unchanged); Mac and Windows. Fold in debt OD2 of desktop-app-grant-repeat (`:235`): launch by bundle
id, then the window by name, asks twice.

**The defect (the «asks continuously» trigger), verified in source:**

- Mac: before EVERY `input` op (type, keys, mouse) the helper checks the keyboard reaches the window
  (`native/desktop-mac/Sources/TentacleDesktop/main.swift:363` → `requireFocus` `:284-299`); a miss
  calls `control.stopAll(reason: StopReason.focusLost)` (`:296`) — every token cleared — and throws
  `stopped` (`:297`).
- Windows: a WinEvent hook on `EVENT_SYSTEM_FOREGROUND` (`native/desktop-win/src/controls.rs:198`)
  stops every token with `focus-lost` whenever ANY window other than the armed one comes to the
  front (`controls.rs:430-437`), even with no action running — e.g. the model's own `desktop_launch`
  opening a window. Typing/keys into a window without the keyboard are refused `covered`
  (`native/desktop-win/src/wire.rs:262,273` → `require_keyboard` `:430-441`).
- TS: `focus-lost` is a PERSON's stop (`packages/tools/src/desktop-leases.ts:89,99`); a person's stop
  revokes the turn's lend AND drops that app's session grant (`desktop-leases.ts:412-415`); `act`
  closes the lease as `"stop"` on any helper `stopped` error (`packages/tools/src/desktop.ts:1198-1227`).
  A one-shot token's `stopped` event revokes the turn and drops the app for ANY reason, even
  `window-closed` (`desktop-leases.ts:455-461`).
- Net: targeting a window that is merely not frontmost costs the app's grant and the turn's lend; the
  next action asks again. Pinned today by `packages/tools/test/desktop-actions.test.ts:1067-1090`
  (T3d: a `stopped` «the window lost the focus» drops TextEdit's grant and revokes the turn).

**Repro** (2026-12-16, on this branch = `main` d4eb7b7ef): the existing test that pins the
behaviour this task changes —

```
$ bun test packages/tools/test/desktop-actions.test.ts -t "T3d"
 1 pass
 50 filtered out
 0 fail
 8 expect() calls
```

The executor's first RED test (Tests, R1) is the end-to-end form of it: a fake helper whose target
is not frontmost → today `stopped` + revoked grant + a second ask.

**OD2 evidence:** a launch's ask remembers the grant under `action.app` = the string the model passed
(`desktop.ts:973-976`, `remember` keys by `appKey(app)`, `desktop-leases.ts:198-206`); a window's
grant is checked against `window.app` (`packages/core/src/desktop-lease.ts:417-422`). `com.apple.Safari`
≠ `Safari` → a second ask. The Mac helper's launch reply only echoes the input
(`Actions.swift:252-266`: `["app": app, "pid": …]`); Windows replies `{}` (`wire.rs:304-309`), and
`launched()` cannot find a bundle id's windows (`desktop.ts:1729-1730`).

## Implementation

*— claude-opus-5-5, 2026-12-16*

**APPROVED** — the owner delegated the details; the recommended options are taken under
«Orchestrator decisions». No choice weakens an AGENTS §7 trust rule (the change is local to the
desktop helpers and the desktop tools; no pod, broker, persistence or session-protocol path moves).

### Load-bearing assumption

**The person's own input is detected by the input tap, independently of focus — so removing the
focus-based stop loses no person stop that a key or click would have caused.**

- Mac: a session event tap on keyDown/keyUp/flagsChanged/left|right|otherMouseDown/scrollWheel
  (`Control.swift:604-608`); any event NOT carrying the helper's marker is the person, and while
  anything is armed it stops all with `user-input` (`Control.swift:663-668`). Focus plays no part.
- Windows: `WH_KEYBOARD_LL` + `WH_MOUSE_LL` (`controls.rs:191-193`); any event without
  `LL*HF_INJECTED` stops with `user-input` (`controls.rs:397-415`).
- Kill switches are separate and unchanged: ⌃⌥⎋ hot key (`Control.swift:673-708`), Ctrl+Alt+End on
  Windows (`controls.rs:138,176`).
- The helper raising a window itself is not «the person»: Mac `AXRaise` + `NSRunningApplication.activate`
  (`Actions.swift:166-173`) post no CGEvent of the tapped types; Windows `focus` uses a TAGGED,
  injected ALT tap (`actions.rs:16-31`, `input.rs:134`) that the hooks skip (`controls.rs:400,410`).
  **Unproven on the Mac half** (no event is documented, but not measured): the live run L3 proves it.

What a person could do to change focus WITHOUT a key/click and so is no longer a stop: a trackpad
gesture (Mac: gesture events are not in the tap mask; Windows precision-touchpad gestures do not
reach LL hooks), an input injected by other software (Windows only: `controls.rs:400` skips every
injected event, not just ours). Decision OD3 closes both on Mac and the second on Windows; the
Windows touchpad-gesture case is the one documented residual (a gesture alone switches apps; the
next tentacle action re-raises the leased window; any key or click still stops).

### Preconditions

- A window-scoped token is armed for ONE window id and app (`main.swift:259-280`, Windows
  `state::take(&token, Some(window))` `wire.rs:256`); every background op stays inside the SAME
  `input` request on the SAME token, so it acts only where the person's OK already reaches.
- Every permission decision is taken in TS BEFORE any helper call: `targetOf` → `decideDesktopAction`
  (`desktop.ts:1077-1102`); a `neverCapture` window is refused there (`desktop-lease.ts:253`,
  `desktop.ts:17`), terminals/IDEs/browsers keep their every-time ask (core rules, untouched). The
  background path adds no new op and no new decision input — it is a different way the helper carries
  out an already-decided `input`.
- A closed window: TS `targetOf` already answers `no such window` / `vanished` with no stop
  (`desktop.ts:1090-1094`); Mac `actingWindow` throws `no_such_window` with no stop (`main.swift:270-272`);
  Windows `target()` first `stop_all(STOP_WINDOW_CLOSED)` (`wire.rs:417-425`) and the destroy hook
  stops on the armed window's destruction (`controls.rs:441-445`). `window-closed` is not a person
  stop (`desktop-leases.ts:99`) — except the one-shot path (`:455-461`).
- Node indices: `desktop_tree` is a deterministic pre-order walk capped at `maxNodes` on both helpers
  (`Tree.swift:121-140`, `tree.rs:45-104`); TS caches only each node's bounds
  (`desktop.ts:432-435`, filled at `:1434-1437`). No helper caches elements.
- The helper wire (`packages/tools/src/desktop-wire.ts`) is NOT the session protocol: no
  `@tentacle/protocol` change, no `protocol.d/` note. Helper and CLI ship as one version (the version
  is the handshake, `scripts/desktop-win-build.ts:15`), so no compat shim for an older helper.
- Lease end records are in-memory only (`desktop-leases.ts:132,548-551`): `focus-lost` stays a
  `LeaseEndReason` member (`packages/core/src/desktop-lease.ts:111`) harmlessly.

### Design

**D1 — a focus miss is never a stop (both helpers).**
- Mac: `requireFocus` → `ensureFocus(fact)`: if `keyboardReaches` already holds, nothing; else run
  the `focusResult` body (AXRaise + kAXMain + activate, factored out of `Actions.swift:142-175`), then
  poll `keyboardReaches` up to 500 ms (25 ms steps, on the request's task, not the main run loop).
  Still not reached → throw the NEW refusal `not_focused` («could not bring the window to the front»),
  NO `stopAll`. `StopReason.focusLost` is deleted from the helper.
- Windows: delete the `EVENT_SYSTEM_FOREGROUND` hook and `STOP_CODE_FOCUS_LOST` (`controls.rs:53,72,198-206,431-438`);
  `require_keyboard` → `ensure_keyboard`: `has_keyboard` or `actions::focus(window)` (already
  verifies, `actions.rs:16-31`) then re-check; failure → `not_focused` (not `covered`).
- The latch still gates every posted event (`Input.swift:217-229` checks the token per chunk): a
  person's key or click between the auto-focus and the post clears the token and the post refuses
  `stopped` — the safety race is unchanged.

**D2 — background actions by node (accessibility first, else front + proceed).** Wire, additive:
`DesktopMouseArgs` and `DesktopTypeArgs` gain an optional `node: { i, role, bounds, maxNodes }`
(the tree's index, its role and bounds from the last `desktop_tree`, and that tree's cap). The helper
re-walks the window's tree with the same cap, takes node `i`, and requires the same role and
`closeEnough` bounds — else refuses `moved` («take a new desktop_tree»). Then:

| Tool / input | Background path (no pointer, no focus change) | Fallback |
|---|---|---|
| `desktop_mouse` `node`, `click` | Mac `AXPress`; Win UIA Invoke → Toggle → SelectionItem.Select → ExpandCollapse | front + pixel click at the node centre (today's path) |
| `desktop_mouse` `node`, other actions | — | front + pixel op |
| `desktop_mouse` `at` / `drag` / `scroll` | — | front, then hit test (`covered` still refused), then post |
| `desktop_type` with `node` (NEW) | SET the field's value: Mac `AXValue`; Win `ValuePattern.SetValue` (replaces the content) | none: refuse `not_settable` («click it with desktop_mouse node, then desktop_type without node») |
| `desktop_type` without `node`, `desktop_keys` | — (CGEventPostToPid: not used, see OD4) | front, then post |
| `desktop_focus`, `close`, `launch`, clipboard | unchanged | — |

The reply says which path ran: `{ window, app, path: "background" | "front" }`; the tool text ends
«(in the background)» or «(brought it to the front first)». Refusals for the node path, checked in
the helper before acting: the node is a password/secure field (`AXSecureTextField`, UIA
`IsPassword`) → `password_field`; Secure Event Input on (Mac) → `secure_input` (today's rule,
`main.swift:367-378`, kept for every textual op). Apps where the background path falls back or
silently does nothing: games and canvas/GL apps (no nodes or no actions), Java/Qt apps without AX,
Electron/Chromium until their AX tree is on (an `AXPress` may report success yet do nothing — the
model verifies with a new shot, said in the description), menus that steal focus on Invoke (Windows).

**D3 — a closed window: `no_such_window`, never a stop.** Windows `target()` stops nothing
(`wire.rs:419` deleted); the destroy hook still ends the armed LEASE with `window-closed`
(not a person stop: the app grant stays). TS: a one-shot's `stopped` event revokes the turn and drops
the app ONLY for `PERSON_STOPS` reasons (`desktop-leases.ts:455-461`), like `close` does (`:412`).
`focus-lost` leaves `PERSON_STOPS` (`:99`; no helper emits it any more). `act` keeps closing the
lease on `stopped`/`not_armed` (`desktop.ts:1198-1227`): after D1 a helper `stopped` only means the
latch was really cleared (person input, kill switch, tap lost).

**D4 — the model is told.** Descriptions of `desktop_mouse`, `desktop_type`, `desktop_keys`,
`desktop_focus` (`desktop.ts:1475,1514,1569,1677`): «the window need not be frontmost: a `node`
click/fill runs in the background; otherwise tentacle brings the window to the front itself — no
desktop_focus needed first. A closed window is an error; the user's own key or click stops
everything.» `desktopFailureReason` (`desktop-wire.ts:491-529`) gains `not_focused` and
`not_settable`; `DESKTOP_FAILURE_CODES` (`:102`) gains both. Neither ends the lease (`endsLease`
`desktop.ts:1198-1208` is unchanged).

**D5 — grants unchanged.** No new ask, no skipped ask: same `targetOf` → `decideDesktopAction` →
`armFor` chain; the `payload` string shown in an ask (`desktop.ts:1642`) gains «node N (role)» /
«fill node N» so the person sees what a background action does.

**D6 (OD2) — launch names the app.** Helper launch reply: Mac `{ app, pid, name: running.localizedName }`;
Windows `{ app, pid, name: app_of(pid) }` (`actions.rs:54-89` keeps `info.dwProcessId`, name via
`windows.rs:179`). TS parses `name` (new `DesktopLaunchResult` schema) and calls a new
`leases.aliasApp(session, from: input.app, to: name)`: it adds `to` ONLY if `from` is already a
session grant (it can never create a grant from nothing; a terminal launch remembers nothing, so it
aliases nothing), and never for a `neverCapture` name. `launched()` lists windows by `name` when given.

#### Orchestrator decisions

- **OD1 — what replaces the focus stop:** auto-focus + `not_focused` refusal (D1). Recommended over
  «refuse and ask the model to desktop_focus» (still blocks; the owner said «non deve bloccare nulla»).
- **OD2 — `desktop_type` with `node` = set the value (replace).** Uniform on both OSes (Windows has no
  insert-at-caret pattern); no fallback (a silent insert-vs-replace switch would surprise). Rejected:
  `AXSelectedText` insert (Mac-only semantics).
- **OD3 — keep the person-input detection at least as strong:** Mac adds the gesture/swipe event types
  (NSEvent gesture/magnify/swipe/rotate/smart-magnify raw types) to the tap mask; Windows hooks treat
  an injected event as the person unless it carries `INJECT_TAG` (`sys.rs:385`; the struct already
  has `extra_info`, `controls.rs:394`) — aligning with Mac's «not ours ⇒ person» (`Control.swift:664`).
  Safe direction (more stops, never fewer). Residual: Windows precision-touchpad gestures.
- **OD4 — no `CGEventPostToPid` in v1:** undocumented delivery semantics across app kinds; keys/typing
  without a node take the front path. Follow-up only if L-runs show the front path hurts.
- **OD5 — no new ask for auto-focus:** it is the same window under the same token; `desktop_focus` is
  already «covered by the same lease as desktop_type» (`desktop.ts:1677`).

### Files

1. `packages/tools/src/desktop-wire.ts` — `node` on type/mouse args, `DesktopLaunchResult`, input
   reply `path`, codes `not_focused`/`not_settable` + reasons.
2. `native/desktop-mac/Sources/TentacleDesktop/` — `main.swift` (ensureFocus, node dispatch),
   `Actions.swift` (factored raise, launch `name`), `Tree.swift` (find node by index + fingerprint,
   press, set value), `Control.swift` (drop `focusLost`, gesture mask), `Protocol.swift` (codes, args);
   tests in `Tests/TentacleDesktopTests/` (`ProtocolTests`, `ControlTests`, `InputTests`).
3. `native/desktop-win/src/` — `controls.rs` (drop foreground hook, tag rule), `wire.rs`
   (ensure_keyboard, no stop in `target`, node dispatch, launch `name`), `tree.rs` (find node,
   patterns), `actions.rs` (launch pid), `protocol.rs` (codes, args); tests `tests/pure.rs` + unit tests.
4. `packages/tools/src/desktop-leases.ts` — `PERSON_STOPS`, one-shot reason gate, `aliasApp`.
5. `packages/tools/src/desktop.ts` — tree cache keeps role, node args, `type` `node`, path in text,
   descriptions, launch alias.
6. `changelog.d/desktop-background-windows.changed.md`.

### Failure modes

- **Person clicks/types during auto-focus** → tap/hook clears the latch → the post refuses `stopped`
  → lease closes as a person stop (as today). Test R3.
- **Auto-focus refused** (Windows foreground lock, a Mac app that will not activate) → `not_focused`,
  lease kept, no re-ask; the model may retry or use a node. Test R4.
- **Tree stale** (node index now another element) → `moved`; the model re-runs desktop_tree. Never
  acts on a mismatched node. Helper unit test.
- **AX action unsupported** → front fallback (click) / `not_settable` (type); **AX reports success but
  nothing happens** (some Electron) → undetectable; the description tells the model to re-check.
- **Window closed mid-op** → `no_such_window`, no stop; destroy hook ends that lease only. Test R2.
- **Window covered after raise** (an always-on-top panel) → `covered` as today.
- **Helper/CLI version skew** → impossible by construction (one version, the handshake).
- **Race: model's own launch steals the front** → no longer a stop (Windows hook gone); the next action
  re-raises. Test R1 covers the Windows-shaped event too (fake helper emits no stop).

### Tests

Red before green on `main`'s code; non-vacuity by mutation where noted. TS in
`packages/tools/test/desktop-actions.test.ts` (its `harness`, `inputError`, `arms`, `asked`):

- **R1** fake helper: target not frontmost, `input` succeeds with `path: "front"` → result ok, no
  lease close, `grantView` keeps the app, second action asks nothing. RED today on the helper's
  `stopped` («the window lost the focus») the fake returns for a non-front target. Rewrite T3d: a
  `stopped` op error still drops the grant (the real person stop) — kept as the mutation guard.
- **R2** closed window: fake answers `no_such_window` → «no such window…», lease and grants intact;
  a one-shot `stopped` event with reason `window-closed` → turn NOT revoked, app kept (RED today,
  `desktop-leases.ts:455-461`).
- **R3** person input still stops: helper event `stopped`/`user-input` → turn revoked, app dropped.
  Mutation: drop `user-input` from `PERSON_STOPS` → must go red.
- **R4** `not_focused` → error text, `endsLease` false, no re-ask.
- **R5** `neverCapture` + `node` click and `desktop_type` `node` → refused, zero helper calls (the
  fake records calls).
- **R6** launch `com.apple.Safari` (asked, allowed) → reply `name: "Safari"` → `desktop_type` into a
  Safari window → ONE ask total. Mutation: skip `aliasApp` → two asks. Plus: a terminal launch
  aliases nothing; an un-granted `from` aliases nothing.
- **R7** node args on the wire: `desktop_mouse {node}` sends `node {i, role, bounds, maxNodes}`;
  `desktop_type {node}` likewise; ask payload names the node.
- Swift (`swift test` in `native/desktop-mac`): pure `ensureFocus` decision with injected
  raise/reached closures (reached after raise → ok, never → `not_focused`, and `stopAll` NEVER
  called — mutation: re-add it); node fingerprint match/mismatch; tap mask contains the gesture
  types; event origin unchanged (`ControlTests`).
- Rust (`bun run desktop:test:win`, Windows only): `reason_of` has no focus-lost; hook predicate
  `is_person(flags, extra)` pure fn (not injected → person; injected+tag → not; injected+other → person);
  `target` on a gone window returns `NO_SUCH_WINDOW` with nothing stopped (existing serial test style,
  `wire.rs:488-560`).
- Gate: `bun run check`; `swift test`; Windows `cargo test` — not runnable on a Mac: CI job
  `desktop-windows` (`.github/workflows/build.yml`) or the Windows test PC (owner's call).

**Live use (L-runs).** On the second test Mac (owner 2026-12-16: usable for live desktop runs), never
on the orchestrating Mac. Build the helper there (`swift build` in `native/desktop-mac`), run
`TENTACLE_DESKTOP_HELPER=<path> bun test <real-helper contract file>` plus a script driving the helper
wire directly. If Screen Recording / Accessibility are missing for the helper: STOP, owner step
«on the second Mac: System Settings › Privacy & Security › Accessibility and Screen Recording → enable
tentacle-desktop». Runs:
- **L1** TextEdit open but behind Finder: arm a lease, `desktop_mouse node click` on a button →
  `path: background`, Finder stays frontmost, pointer not moved.
- **L2** same, `desktop_type node` into the text field → value set, focus unchanged.
- **L3** `desktop_type` without node while Finder is front → TextEdit raised by the helper, text typed,
  NO `stopped` event (proves the raise is not «the person»).
- **L4** during an armed lease, a scripted HID click is NOT ours → `stopped user-input` (or the owner's
  one real click if synthetic HID cannot be made human-origin — then it is the owner's step).
- **L5** close the window, then act → `no_such_window`, no `stopped` event.
Windows: the same five on the Windows test PC — the owner's call; the task stays in `execution` until
either is recorded.

## Execution

*— claude-opus-5-5, 2026-12-16*

**Load-bearing check (re-run first): HOLDS.** Mac tap mask = keyDown/keyUp/flagsChanged/
left|right|otherMouseDown/scrollWheel, and `tapFired` stops `user-input` on any event not carrying our
marker while armed — no focus input (`Control.swift`, `installEventTap`/`tapFired`). Windows LL hooks
stop `user-input` on any event without `LL*HF_INJECTED` (`controls.rs` `keyboard_hook`/`mouse_hook`).

**Red first** (TS, `bun test packages/tools/test/desktop-actions.test.ts -t "background windows"` on
the unchanged code): 9 fail / 4 pass — R1 ×2 (no path text), R2 one-shot `window-closed` (revoked),
R3 `focus-lost` (revoked), R4 ×2 (unknown codes), R6 (2 asks), R7 ×2 (no node on the wire / no
refusal). The 4 green ones are guards by design: R2 lease `no_such_window`, R3 `user-input`
one-shot, R5 never-capture, R6 negatives.

**As built, in order:**
1. `packages/tools/src/desktop-wire.ts` — `DesktopNodeRef`; `node?` on `DesktopTypeArgs` and
   `DesktopMouseArgs`; `DesktopInputResult {path}` and `DesktopLaunchResult {name}` (tolerant
   `.catch`); codes `not_focused`, `not_settable` + reasons; event-doc no longer lists `focus-lost`.
2. `packages/tools/src/desktop-leases.ts` — `PERSON_STOPS = {stop, user-input}`; `stopReasonOf`;
   a one-shot's `stopped` revokes/drops ONLY for a person stop; `aliasApp(session, from, to)` adds
   `to` only when `from` is already a session grant.
3. `packages/tools/src/desktop.ts` — tree cache keeps `role` + `maxNodes`; `nodeRefOf`; mouse sends
   `node`; `desktop_type` gains `node` (fill = replace, `expect` from the tree's frame); ask payload
   «node N (role)» / «fill node N (role) with …»; tool text ends «(in the background)» /
   «(brought it to the front first)» (`pathNote`); D4 clause `DESKTOP_BACKGROUND` in mouse/type/keys
   descriptions, a line in focus's; launch parses `name`, aliases it unless never-capture/terminal,
   and lists windows by it.
4. Mac helper — `main.swift`: `requireFocus` → `ensureFocus` (raise, poll 20×25 ms, `not_focused`,
   no `stopAll`); node path in `inputResult` (fill: secure-input → password → still armed →
   `AXValue` or `not_settable`; click: `AXPress` else falls through to the front path);
   `requireStillArmed`. `Input.swift`: pure `focusOutcome`. `Actions.swift`: `raiseWindow` factored
   out of `focusResult`; launch reply `name`. `Tree.swift`: `NodeRef`, `nodeRef`, `nodeMatches`,
   `preorderNth` (generic, same pre-order as `walk`), `nodeElement`, `isPasswordElement`
   (finding only); `pressElement`/`setElementValue` live in `Input.swift` — gate fix: the
   read-only source test keeps AX actions to the D3 input surface (Actions/Control/Input). `Control.swift`: `StopReason.focusLost` deleted;
   `personEventMask()` adds the NSEvent gesture types. `Protocol.swift`: `inputNode`, codes.
5. Windows helper — `controls.rs`: foreground WinEvent hook + `STOP_CODE_FOCUS_LOST` deleted; hooks
   use `latch::is_person(injected, extra, INJECT_TAG)`. `latch.rs`: pure `is_person`.
   `protocol.rs`: `NodeRef`, `node` on `Request::Input`, `node_of`, pure `node_matches`, codes;
   `STOP_FOCUS_LOST` deleted. `tree.rs`: `Walk.elements`; `node_element` (same walk + cap +
   fingerprint), `press` (Invoke → Toggle → SelectionItem → ExpandCollapse), `set_value`
   (ValuePattern, read-only → false). `actions.rs`: `launch` returns the pid. `wire.rs`: `target`
   stops nothing; `require_keyboard` → `ensure_keyboard` (`actions::focus` then verify →
   `not_focused`); node dispatch; integrity + `expect` checks hoisted BEFORE any raise; reply
   `path`; launch reply `{app, pid, name}`.
6. `changelog.d/desktop-background-windows.changed.md`.

**Drift from the Implementation (and why):**
- R6 uses TextEdit (`com.apple.TextEdit`), not Safari: a browser window is asked every time by core
  rule (`desktop_type` description), so «one ask total» cannot hold for Safari by design.
- The helper reply carries `path` only when it says something: `background` (node path) or `front`
  (it had to raise the window). A window already in front gets no `path` — «background» would be
  false there (the pointer moved) and «front first» too.
- Windows mouse ops now also bring the window forward first (before: only typing/keys checked the
  keyboard; a mouse op on a covered window was refused `covered`). This is the Design's table row
  «`at`/`drag`/`scroll` → front, then hit test».
- Windows background ops re-check the token only for a LEASE: a one-shot was consumed by its
  `take`, exactly as the existing front path posts on it (the Windows input path has no per-chunk
  re-check; the Mac one does).
- Swift tests went into a NEW `BackgroundTests.swift` (plus `ControlTests`) instead of
  `ProtocolTests`/`InputTests`: one file per this task's pure functions.
- The Swift «`stopAll` NEVER called» mutation is structural, not behavioural: `focusOutcome` holds no
  control/latch, and `StopReason.focusLost` no longer exists (re-adding `stopAll(focusLost)` does not
  compile). `rg focusLost native/desktop-mac/Sources` → no hit.

**Mutations (each reverted; script in `.tentacle/tmp/desktop-background-windows/`):**
```
M1 focus-lost back in PERSON_STOPS: RED   (R3: a focus-lost stop … is not the person's)
M2 user-input out of PERSON_STOPS: RED    (R3: the person's input on a one-shot …)
M3 one-shot revokes on any stop: RED      (R2: a one-shot's window-closed stop …)
M4 skip aliasApp: RED                     (R6: a launch by bundle id … one ask total)
M5 drop node from mouse input: RED        (R7: node click and node fill carry the node …)
M6 not_focused ends the lease: RED        (R4: not_focused is an error in words …)
M7 no path note: RED                      (R1: a window not in front is typed into …)
S1 gesture types out of the tap mask: RED (ControlTests testTheTapHears…TrackpadGestures)
S2 notFocused right after the raise: RED  (BackgroundTests …RaisedOnceAndThenReached, …NotFocusedNotStopped)
S3 node fingerprint by role only: RED     (BackgroundTests testANodeIsTheSameOnlyWithItsRoleAndPlace)
```

**Narrow results:** TS `desktop-actions`, `desktop-wire`, `desktop`, `desktop-leases-d4`,
`core/desktop-lease` tests: 202 pass / 0 fail; biome clean on the 4 changed TS files. `swift build`
OK; `swift test` (whole Mac package): 192 tests, 0 failures, 1 skip (pre-existing opt-in).
No `@tentacle/protocol` schema changed (the helper wire is not the session protocol): no
`protocol.json` regen, no `protocol.d/` note.

**Not verified here:**
- **Rust is uncompiled**: no `cargo` on this Mac. The Windows half (`controls.rs`, `wire.rs`,
  `tree.rs`, `protocol.rs`, `latch.rs`, `actions.rs`, `tests/pure.rs`) must pass the CI job
  `desktop-windows` or `bun run desktop:test:win` on the Windows test PC. The likeliest compile risk
  is the `windows` 0.58 UIA signatures in `tree.rs` (`ValuePattern::SetValue(&BSTR)`,
  `CurrentIsReadOnly`, the Invoke/Toggle/SelectionItem/ExpandCollapse pattern methods). Rust
  mutation checks (`is_person` flag-only, `stop_all` back in `target`) are written into the tests'
  comments but not run.
- **Live L-runs L1–L5 not done** (this agent has no access to the second Mac or the Windows test
  PC). L3 is the one that proves the unproven half of the load-bearing assumption (the helper's own
  `AXRaise`/`activate` posts no tapped event). The task stays in `execution` until the owner records
  them.

## Review

*— claude-opus-5-5, 2026-12-16* (fresh context; same model family as the planner — shared blind
spots possible; the executor was deepseek)

**Verdict: APPROVE-WITH-NITS** (code sound; two MEDIUM verification gaps carried into the L-runs).

**Gate (re-run):** `desktop-actions.test.ts` 64 pass / 0 fail; `desktop-helper-readonly.test.ts`
3/0; `swift test` 192 executed, 1 skipped, 0 fail; `bun run lint` clean; `bun run typecheck` clean.
Rust NOT compiled (no cargo here) — CI `desktop-windows` remains a hard precondition.

**Mutation (all reverted, `cmp` byte-identical):** one-shot gate forced true → R2 red; `user-input`
dropped from `PERSON_STOPS` → R3, T3, T3c red; `isTerminalApp` guard dropped from the launch alias →
R6 red. Swift/Rust mutations not run.

**Premises checked:** Mac `lookup` is non-consuming, so `requireStillArmed` is right for one-shots;
`preorderNth` mirrors `walk` (Tree.swift:121) node-for-node; Windows `node_element` re-walks with
`elements` aligned to `nodes`; every `SendInput` carries `INJECT_TAG` (input.rs:25,40,56), so
`is_person` never stops on our own input; `aliasApp` only extends an existing grant and rule 5b
(terminal) is decided on the window regardless of grants. Privacy scan of the diff: clean.

**Findings**
1. MEDIUM — `Control.swift` `GESTURE_EVENT_TYPES` (`.gesture`/`.beginGesture`/`.endGesture`): these
   raw types are emitted on ordinary trackpad touches, plausibly including a plain one-finger
   pointer move, which was never a stop. If so, any MacBook user touching the trackpad ends every
   lease (safe direction, but may make the feature unusable). The test only pins the mask. L4 must
   also record: a plain trackpad pointer move with no click → NOT stopped; else keep only
   swipe/magnify/rotate/smartMagnify.
2. MEDIUM — `controls.rs` (foreground hook removed): touchscreen/pen input on Windows is not seen by
   `WH_MOUSE_LL`, so a person tapping another app on a touch device no longer stops anything (before,
   the foreground hook did). Not in the documented residuals (only precision-touchpad gestures). Add
   it to the residual list and to the Windows L-runs.

**Attacks tried (no finding):** person input during the 500 ms auto-focus poll (latch per chunk
refuses); Windows `target` on a replaced HWND (error only, destroy hook still ends the lease);
never-capture + node (R5, zero helper calls); stale node with same role/bounds (fingerprint +
same walk → `moved`); launch reply naming a terminal (not aliased).

**Executor behaviour:** stayed inside the plan; honest about uncompiled Rust and pending L1–L5.
