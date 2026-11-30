# feat/desktop-control-d3 — desktop actions, the control lease, the menu-bar indicator and the kill switch (macOS)

> **Status:** S0–S2 merged (236a1a19); S3–S6 continue in `docs/feat/desktop-control-d3b.md` (branch `feat/desktop-control-d3b`). S5's visuals still wait on the owner's mockup pick (O7)
> **Branch:** `feat/desktop-control-d3`
> **Size:** L (split into slices S0–S6 on one branch; if it overruns, cut at S3|S4 into d3a = TS + fake helper and d3b = the Swift helper) · **Blast:** load-bearing (OS input on the owner's machine; the single broker; the agent loop's tool context) · **Suited:** Opus executes S0 and S4–S5 (Swift + device), DeepSeek may execute S1–S3 (TS, fake helper) under an Opus plan; **mandatory fresh-context Opus Review** that red-teams §7
> **Changelog:** `changelog.d/desktop-control-d3.added.md` — `- **Desktop control can act (macOS).** With the \`desktop\` tools on, tentacle can type, press keys, click, focus, launch and close apps and use the clipboard on your Mac, each asked first; one OK lends ONE window for up to 10 minutes of this turn. A tentacle item in the menu bar shows when it is in control, with Stop and +10 min; ⌃⌥⎋ or any key, click or scroll of yours stops it at once.`

## Context

*— claude-opus-5-5, 2026-11-30*

**Why.** Row D3 of `docs/feat/desktop-control.md:280`: after D0 (88bb8c76: the
`desktop_action` ask kind + the pure lease module), D1 (1d488a71: helper wire,
fake helper, read-only `desktop_windows/shot/tree`, OFF by default, worker and
`serve` only) and D2 (8991ad7e: the real Swift helper, `tentacle desktop
setup/status`), tentacle can SEE the owner's desktop but not ACT on it. D3 adds
the acting tools, the lease that makes them usable without 20 prompts per form,
the menu-bar indicator, the kill switch and the OS refusals — macOS first;
Windows is D5, the phone banner + live thumbnail are D4.

**Owner decisions this task implements** (`docs/feat/desktop-control.md:260-267`):
- Q1: the per-window control lease — one ask → ≤ 10 min on ONE window, within
  the turn; launch / close / clipboard / other window / full screen asked every time.
- Q2: OS-agnostic core + macOS helper first.
- Q4: window-only captures, `desktop.neverCapture` refused.
- Indicator: a persistent tentacle item in the menu bar while the helper runs,
  visibly ACTIVE (mascot + state, never colour alone) while a lease is held or
  an action runs, showing which session, which window, time left, **Stop** and
  **+10 min** (same window and session; a local click is the person's answer;
  the model can never extend). Mockups (≥ 2 variants) before D3.
- Phone parity (banner, +10 min from the phone, live thumbnail) → **D4, not here.**

**Repro (the capability is missing), 2026-11-30, this worktree at fd5f1d81:**
```
$ rg -n 'desktop_type|desktop_keys|desktop_mouse|NSStatusItem|CGEventTap|RegisterEventHotKey|HELPER_PROTOCOL_VERSION = |DESKTOP_HELPER_PROTOCOL = ' packages native -g '*.ts' -g '*.swift'
native/desktop-mac/Sources/TentacleDesktop/Protocol.swift:15:let HELPER_PROTOCOL_VERSION = 1
packages/tools/src/desktop-wire.ts:21:export const DESKTOP_HELPER_PROTOCOL = 1;
```
No action tool, no indicator, no event tap, no hotkey exist; both ends speak
helper protocol 1 (read-only ops `probe|windows|shot|tree`, `desktop-wire.ts:30`).

## Implementation

*— claude-opus-5-5, 2026-11-30* — **APPROVED** (orchestrator decisions delegated
by the owner, below; S5's look waits on the mockup pick, O7).

### Load-bearing assumption

**Every desktop action reaches the OS only after the session's ONE broker
approved it — directly, or through a live lease that such an approval opened
in the SAME turn — and nothing else can answer that ask.** Proven:
- the toolset asks through `ask(request, …)` and acts only on `answer.allowed`
  (`packages/tools/src/desktop.ts:172-195`); the host wires `ask` to the
  session's broker `permissions.request` (`packages/cli/src/wiring.ts:1551-1557`),
  the same broker the agent's gate uses (single broker, pinned by
  `packages/cli/test/desktop-tools-wiring.test.ts:214`);
- `desktop_action` is never answered by the session's auto-accept
  (`packages/core/src/permission.ts:452-454`), never offers "always"
  (`:484-492`, `onceOnlyAsk`), and is `owner-only` for external callers
  (`:174`) — so no pod-, A2A-, MCP- or model-originated lasting rule answers it;
- a lease is live only for its own session AND turn, and a clock going
  backwards never lengthens it (`packages/core/src/desktop-lease.ts:148-156`);
  only `extendLease` lengthens it and it validates a person origin at runtime
  (`:235-277`); no tool path calls it (D0).

What is NEW and must hold in D3: the turn identity the lease compares
(`desktop.ts:148` passes `found?.turnId ?? ""` today — there is no turn id in
`ToolContext`, `packages/core/src/tool.ts:170-221`), and the helper-side latch
that stops input without a round-trip (designed below, proven by S0 + tests).

### Preconditions (verified)

- **One tool context per turn.** `Agent.runMessages` drives ONE turn
  (`packages/agent/src/agent.ts:1447-1464`) and builds its `toolContext` once,
  inside it (`:1508-1519`) — the place to mint a per-turn id.
- **Worker and `serve` only, never a pod or a sub-agent.** The toolset is
  created only by `worker.ts:370-397` and `serve.ts:673-683`; a pod daemon's
  host offers none (`desktop-tools-wiring.test.ts:164,172`); sub-agents drop
  every `DESKTOP_TOOL_NAMES` tool (`packages/agent/src/subagent.ts:565`). New
  tools only need adding to `DESKTOP_TOOL_NAMES` (`desktop.ts:59-63`) and to
  `TOOL_GROUPS.desktop` (`packages/core/src/tool-groups.ts:45`, default-off via
  `desktopDefaultOff` `:65-70`; drift pinned by
  `packages/config/test/tool-groups.test.ts`).
- **The helper is long-lived and owned by the daemon.** Spawned by `ready()`
  and kept only when offered (`packages/cli/src/desktop-link.ts:300-303`); its
  stderr goes to a log file, never the terminal (`:58-61`, `:265-275`) — so an
  indicator living in the helper never touches Ink's terminal (§7). It exits on
  stdin EOF (`native/desktop-mac/Sources/TentacleDesktop/main.swift:70`) and
  when its parent dies (`:57`).
- **The helper's main thread is the blocking stdin loop today**
  (`main.swift:65-79`), so an `NSStatusItem` (which needs the AppKit run loop on
  the main thread) requires moving the reader to a thread.
- **The link kills the child on any line that is not a reply**
  (`desktop-link.ts:191-198`, `parseDesktopReply` `desktop-wire.ts:196-212`),
  so unsolicited helper events need their own frame, parsed first.
- **The link retries a call ONCE after a helper crash, "every op here is
  read-only"** (`desktop-link.ts:426-439`). False for input: a retried `type`
  could type twice. Must change.
- **An aborted/timed-out call is only forgotten locally** (`desktop-link.ts:392-411`):
  the helper keeps going. For input that must become an explicit `disarm`.
- **Refusals already probed:** not on console (another user's session via
  fast user switching, ssh) → `no_desktop`; locked → `locked`
  (`Probe.swift:69-74`); `requireUsableDesktop` refuses an op on the same facts
  (`Probe.swift:121-136`). The wire already names `secure_desktop`
  (`desktop-wire.ts:33-38`, Swift `FailureCode.secureDesktop`
  `Protocol.swift:137`); nothing checks macOS Secure Event Input yet.
- **Helper ↔ tentacle protocol is exact-match, ship-together**
  (`desktop-wire.ts:20-21`, `offerVerdict` `:293-298`): bumping it refuses a
  D2 helper cleanly ("helper protocol 1, tentacle speaks 2").
- **No RPC protocol change:** the ask kind and its wire mapping exist since D0
  (`permission.ts:44-48`, `desktopAskRequest` `desktop-lease.ts:285-301`); D3
  adds no update kind (the phone banner is D4). No `protocol.d/` note.

### Orchestrator decisions (delegated; each the recommended option)

- **O1 — Turn identity.** `Agent.runMessages` mints `turnId = randomUUID()`
  and puts it in `ToolContext.turnId` (new optional field); in a `finally` it
  calls the new optional `AgentConfig.onTurnFinished?.(sessionId, turnId)`.
  The lease compares `ctx.turnId` (fail-closed: a missed callback still leaves
  the next turn with another id → `turn-end`, `desktop-lease.ts:148`). Absent
  `turnId` (outside the loop) → no lease is ever granted (every action asks).
- **O2 — Helper protocol 2**, one shared number (TS + Swift + fake). New ops
  `arm`, `disarm`, `input`, `focus`, `launch`, `close`, `clipboard_read`,
  `clipboard_write`; new unsolicited **event** lines
  `{"event":"stopped"|"extend","token":…,"reason"?:…}` (no `id` → never
  confused with a reply). `probe` gains `controls: {hotkey, inputTap}`.
- **O3 — The helper's latch: no input without an armed token.** TS `arm`s a
  token (lease or one-shot) naming window, session label and expiry before any
  action; every action op carries it; the helper refuses an op whose token is
  not the armed one (`not_armed`). The kill switch, physical input, the menu's
  Stop, focus loss, the window closing and the helper's own expiry backstop
  clear the armed token **synchronously in the helper** (in-flight `type`/`keys`
  loops check it before every posted event) and emit `stopped{token, reason}`.
  TS ends the lease (`endLease`) on that event. This is what makes "stops at
  once" true without a round-trip. The helper never extends or re-arms by
  itself: TS decides (eval §5).
- **O4 — The action tools are offered only with a working kill switch.** The
  acting tools register only when `probe.controls.hotkey && .inputTap`; the
  read-only three keep D1's rule. Otherwise `tentacle desktop status` says
  "actions off: kill switch unavailable (…)". Fail closed.
- **O5 — What counts as "physical input"**: every human key down, flags
  change, mouse button down/up, drag and scroll — told from ours by a per-run
  random marker the helper sets in `eventSourceUserData` on every event it
  posts — EXCEPT (a) events on tentacle's own menu-bar item / its open menu and
  (b) plain pointer moves. (b) is the one narrowing of "any physical input":
  reaching the menu bar to press +10 min IS a pointer move, so counting moves
  would make the owner's extend unreachable; a move changes nothing on screen,
  and the first click, key or scroll still stops at once. **Flagged for the
  owner in the Review** (one line to revert: count moves too, and drop +10 min
  from the icon).
- **O6 — Self-approval and escape guards (strengthening; red-team result):**
  - **Terminals and IDEs are never leased** (`hard`, "a terminal can answer
    tentacle's own prompts"): a lease on the window showing a TUI permission
    prompt would let the model type `y` to its own hard ask. A TS list
    `TERMINAL_APP_NAMES` beside `BROWSER_APP_NAMES` (`desktop-wire.ts:315`):
    Terminal, iTerm2, Ghostty, WezTerm, kitty, Alacritty, Warp, Hyper, Tabby,
    Visual Studio Code, Cursor, Windsurf, Zed, and JetBrains IDEs; D0 gets a
    rule 5b (`terminal: true` → hard, never grants). Every hard input ask shows
    its payload (the text, capped at 200 chars, or the chord) in `detail`.
  - **All acting tools share one exclusive concurrency key** `desktop:input`
    (vs D1's per-window read keys, `desktop.ts:123-128`), so a hard ask and a
    lease-covered keystroke never run side by side in one session.
  - **Key chords are classified in a pure module** (`core/src/desktop-keys.ts`):
    `window` (sent), `close` (⌘Q/⌘W → op `close`, hard), `system` (⌘⇥, ⌘`,
    ⌘Space, ⌃Space, ⌃F2/F3/F8, ⌃arrows, ⌘⌥Esc, ⌃⌘Q, ⇧⌘Q, ⌥⇧⌘Q, ⌘⌥D, fn/globe
    → refused, never sent). Unknown key names are refused, not guessed.
  - **The helper re-checks every event batch**: the leased window is frontmost
    and focused (else `stopped{focus-lost}`), the click point's topmost window is
    the leased one (else refuse `covered`), the window frame equals the bounds
    the coordinates were computed from (else refuse `moved`: "take a new
    screenshot"), no input while its own menu is open, and a menu opened by an
    injected event (marker present) is closed at once and counts as `stopped`.
  - **macOS typing into a password field is refused** (Secure Event Input on,
    `IsSecureEventInputEnabled`, or the focused element is `AXSecureTextField`)
    — stricter than D0 rule 6's hard ask; that rule stays for D5.
- **O7 — Indicator visuals wait on the mockups.** No mockup exists
  (`.tentacle/mockups/` has no desktop entry, 2026-11-30). The orchestrator
  commissions ≥ 2 variants (`docs/MOCKUP-BRIEF.md`, menu-bar item idle/active
  + its open menu, light/dark, not hue-only); the executor builds S0–S4 and S5's
  behaviour with a plain text title and swaps in the chosen look before Review.
- **O8 — "Detach of the granting device" ends a lease in D4**, which brings the
  answering device's id. In D3 a worker's lease dies with its TUI (worker exit →
  helper EOF, `main.swift:70`); a `serve` lease lives at most its turn and
  10 min with the PC indicator showing Stop.
- **O9 — Helper protocol, not `PROTOCOL_VERSION`.** D3 changes no RPC schema.
- **O10 — Review r1 finding #5, decided STRICTER by the orchestrator (2026-11-30 20:40; owner away, strengthening only — the owner may relax it later):**
  a lease covers ONLY plain typing and navigation keys. Every chord with ⌘ (and ⌃⌥ combos) is a HARD ask (never
  lease-covered) unless it is on a short allowlist: ⌘A, ⌘Z, ⇧⌘Z, ⌘S, ⌘F, ⌘G, ⇧⌘G, arrow/Home/End/PageUp/PageDown
  with ⌘/⌥/⇧. In particular hard ask for: every paste chord (⌘V, ⇧⌘V, ⌥⇧⌘V — the clipboard is "never lease-covered"),
  ⌘C/⌘X (they write the clipboard), ⌘Q, ⌘W, ⌥⌘W, ⌘H, ⌥⌘H, ⌘M, ⇧⌘Q, ⌥⇧⌘Q, ⌃⌘Q, ⌥⌘Esc, ⌘Tab, ⌘Space, ⌃⌘F.
  Implement as an allowlist in `packages/core/src/desktop-keys.ts` (pure, table-tested), never a denylist; `isCloseChord`
  becomes one case of "not allowlisted → hard ask". Tests: every chord above → hard ask; the allowlist → lease-covered.

### Design

**Tools** (all in the `desktop` group, OFF by default, `permission: "none"`
with their own ask as D1, untrusted frame on every text):

| Tool | Input | D0 op | Lease-covered |
|---|---|---|---|
| `desktop_type` | `window`, `text` (≤ 2000 chars) | `type` | yes |
| `desktop_keys` | `window`, `keys` (`"cmd+s"`, `"down down enter"`) | `keys` (or `close` for ⌘Q/⌘W) | yes / hard |
| `desktop_mouse` | `window`, `action` (move/click/double/right/drag/scroll), `at` = `{x,y}` in the LAST `desktop_shot` pixels of that window, or `node` = an index of the LAST `desktop_tree` | `mouse` | yes |
| `desktop_focus` | `window` | `focus` | yes |
| `desktop_launch` | `app` (bundle id or name), `args?: string[]` | `launch` | never (hard) |
| `desktop_close` | `window` | `close` | never (hard) |
| `desktop_clipboard` | `read` \| `write` + `text` | `clipboard_read/write` | never (hard) |

**Flow of one action** (`tools/src/desktop.ts`, reusing `targetOf`/`gate`,
`desktop.ts:198-245`):
1. list windows now; the target must be listed (stale id → refused);
2. `decideDesktopAction(lease, action, ctx)` with `ctx.turnId` (O1) →
   `refuse` / `run` / `ask`;
3. `ask` → the ONE broker (`gate`, now passing `grants` through when
   `ctx.turnId` is set — D1's forced `grants: false`, `desktop.ts:178`, is
   removed); approved + `grants` → `grantLease` → store;
4. `arm{token, window, app, title, session label, kind: lease|once,
   expiresInMs}` → `input`/`focus`/… with the token → for a one-shot,
   `disarm`; for a lease the token stays armed until the lease ends;
5. mouse coordinates: `global = bounds.xy + at · bounds.wh / shot.wh` from the
   cached `{bounds, width, height}` of the last shot of that window in this
   session (no shot → refused "take a screenshot first"); `node` → centre of the
   cached tree node's bounds; `expect: bounds` rides the op (helper `moved`).

**Lease store** (`tools/src/desktop-leases.ts`, stateful, timers injected;
every decision stays in the pure `desktop-lease.ts`): `sessionId → {lease,
token}`; `lookup(sessionId)` for the toolset's existing seam
(`desktop.ts:96-111`); `turnFinished(sessionId, turnId)` → `endLease(turn-end)`
+ `disarm`; `onHelperEvent(stopped)` → `endLease(reason)`; `onHelperEvent(extend)`
→ `extendLease(lease, {kind:"indicator"}, ctx)` → on ok re-`arm` with the new
expiry, else ignore (stale token); an expiry timer → `endLease(expiry)` +
`disarm`; helper exit → every lease `endLease(stop)`. Reasons map
`hotkey|menu → stop`, `user-input → user-input`, `focus-lost`, `window-closed`,
`expired → expiry`. The model's tools have NO path into `extend` (only the
link's event stream does).

**Link** (`cli/src/desktop-link.ts`): an `onEvent(listener)` fed by
`parseDesktopEvent` before `parseDesktopReply`; action ops are never retried
(`retryable(op)` = read-only ops only); an aborted or timed-out action sends
`disarm{token}` (the helper may still be typing); action timeout 30 s; helper
exit → an `exited` event to the store.

**Helper** (`native/desktop-mac`): `main.swift` runs `NSApplication` with
`.accessory` policy on the main thread and the stdin reader on a thread (EOF →
`exit(0)`, as today). `Control.swift`: the latch (pure state machine:
`armed(token, window, until)` ⇄ `idle`, stop reasons), a session-level active
`CGEventTap` (pass-through; Accessibility is already required by D2) that
classifies human vs marked events, and the ⌃⌥⎋ hotkey via
`RegisterEventHotKey` (needs no TCC grant). `Input.swift`: `CGEventSource
(.privateState)` + marker; unicode text by `CGEventKeyboardSetUnicodeString`;
chords by keycode table; mouse by `CGEventCreateMouseEvent`/scroll; per-event
latch check; secure-input and password refusal. `Actions.swift`: `AXRaise` +
`NSRunningApplication.activate` (focus), `NSWorkspace.openApplication` with an
argv array (launch, never a shell string), `AXPress` on the close button,
`NSPasteboard` (clipboard). `StatusItem.swift`: idle = mascot glyph; active =
mascot + "Controlling <app> · m:ss" text (never colour alone); menu: session
label, window title, time left, **Stop**, **+10 min** (lease only) → `stopped
{menu}` / `extend`; Stop also on ⌃⌥⎋. The status item is excluded from captures
(it is not a window `shot` targets; D1 shots are per window).

### Files (dependency order)

1. `packages/core/src/tool.ts` — `ToolContext.turnId?`.
2. `packages/core/src/desktop-lease.ts` — `DesktopWindow.terminal?`, rule 5b.
3. `packages/core/src/desktop-keys.ts` (new) + `index.ts` export — chord parse/classify.
4. `packages/core/src/tool-groups.ts` — the seven new names.
5. `packages/agent/src/agent.ts` — mint `turnId`, `AgentConfig.onTurnFinished`, `finally`.
6. `packages/tools/src/desktop-wire.ts` — protocol 2, op/arg/event schemas,
   `TERMINAL_APP_NAMES`/`isTerminalApp`, codes `not_armed|stopped|moved|covered|secure_input|password_field`
   with `desktopFailureReason` clauses.
7. `packages/tools/src/desktop-leases.ts` (new), `desktop.ts` — the seven tools,
   shot/tree caches, `DESKTOP_TOOL_NAMES`, toolset gains `turnFinished`/`onHelperEvent`.
8. `packages/cli/src/desktop-link.ts` — events, no action retry, disarm on
   abort/timeout, `controls` in the offer; `desktopToolsetOf` subscribes the store.
9. `packages/cli/src/wiring.ts` — register action tools when offered + controls
   ok; pass `onTurnFinished` → `toolset.turnFinished`.
10. `packages/cli/src/desktop-cmd.ts` — status line for `controls`.
11. `packages/cli/test/fixtures/fake-desktop-helper.ts` — v2 ops, events,
    modes; its `mismatch` mode moves to protocol 3.
12. `native/desktop-mac/Sources/TentacleDesktop/{main,Protocol,Probe}.swift` +
    new `Control.swift`, `Input.swift`, `Actions.swift`, `StatusItem.swift`;
    `Tests/TentacleDesktopTests/*`.
13. `changelog.d/desktop-control-d3.added.md`; this doc.

Slices: **S0** device spike (below) → **S1** core (1–5) → **S2** wire + store +
tools (6–7) → **S3** link + wiring + fake (8–11) → **S4** Swift input/control
(12 minus StatusItem) → **S5** StatusItem (look after O7) → **S6** gate + doc.

### Failure modes

| Case | Converges to |
|---|---|
| Ask declined / no broker / external caller | nothing armed, no `input` sent (asserted on the fake's op log) |
| Turn ends (normal, error, cancel) | `onTurnFinished` → lease ended + `disarm`; missed → next turn's id differs → asks again |
| Hotkey / human click, key, scroll / menu Stop | helper clears the token before the next event, in-flight op fails `stopped` ("stopped by the user"), event → lease ended; next action asks |
| Stale `extend` (old token) or extend of an ended lease | ignored by TS (`extendLease` → `not-live`), helper re-disarmed |
| Model clicks/keys toward the menu bar (⌃F8, fullscreen top edge) | `system` chord refused in TS; helper: menu opened by a marked event → closed + `stopped`; no input while the menu is open |
| Model types into a TUI's prompt | terminal/IDE windows never leased (hard, payload shown); exclusive `desktop:input` key |
| Focus moves off the leased window (⌘H, a dialog) | helper refuses + `stopped{focus-lost}` → lease ended |
| Window moved/resized since the shot; another window covers the point | `moved` / `covered` refused, nothing posted; "take a new screenshot" |
| Window closed / id reused | listed-now check (`desktop.ts:224-232`); helper `stopped{window-closed}` |
| Locked screen, other user's session, ssh | probe `locked`/`no_desktop` → refused before the OS (`Probe.swift:121`) |
| Secure Event Input / password field | `secure_input` / `password_field` refused |
| Helper crash mid-`type` | no retry for action ops; every lease ended; the indicator dies with it |
| Abort or 30 s timeout while typing | `disarm{token}` → helper latch stops the loop |
| Daemon / worker dies | helper stdin EOF → exit (`main.swift:70`, parent watch `:57`) → no input, indicator gone |
| D2 helper with D3 tentacle (or the reverse) | protocol mismatch → not offered, reason in `desktop status` |
| Tap or hotkey cannot be created | `controls` false → acting tools not offered (O4) |
| Clock backwards | `desktop-lease.ts:153` expiry; helper backstop on its monotonic clock |
| Two sessions, one helper | one armed token at a time: a second session's `arm` while another lease is live is refused `busy` ("another session controls the desktop") |

### Tests (red before green; fakes, never real input outside the opt-in contract)

- `core/test/desktop-lease.test.ts`: rule 5b table (terminal → hard, never grants, even inside a lease).
- `core/test/desktop-keys.test.ts` (new): chord table window/close/system/unknown.
- `agent/test/…`: two turns get different `ctx.turnId`; `onTurnFinished` fires once on normal end, thrown error and abort.
- `tools/test/desktop-wire.test.ts`: event vs reply discrimination; protocol 1 helper → not offered; new failure reasons.
- `tools/test/desktop-actions.test.ts` (new, scripted backend + a spy requester): grant → second action unasked (asks = 1, `arm` once); hard ops ask every time inside a lease; decline → no `input` call; new turn id → asks again; `stopped` mid-type → call fails "stopped by the user", next action asks; `extend` with live token → `expiresAt + 10 min`, stale token → unchanged; **no tool input can extend** (unknown field stripped, `extend` reachable only from the event stream); mouse mapping + `moved` → nothing sent; system chord refused before the backend; no shot cached → refused; `busy`.
- `cli/test/desktop-link.test.ts`: events delivered and do not kill the child; **an action op is NOT retried after a crash** (red on current `desktop-link.ts:429-439`); abort/timeout of an action sends `disarm`.
- `cli/test/desktop-tools-wiring.test.ts`: the seven tools registered OFF on worker/serve, none on a pod host, none when `controls` false; a `desktop_type` ask reaches the SESSION's broker (separate spy, as `:214`).
- `agent/test/subagent-desktop.test.ts`: the new names are filtered.
- Mutation checks (§9): drop the token check in the fake → the latch test fails; restore D1's forced `grants:false` → the lease test fails; re-enable the retry → the no-retry test fails.
- Swift `swift test`: protocol v2 decode, latch state machine, human-vs-marked classification, chord→keycode table, hit-test/moved decisions (pure functions).
- **S0 device spike + opt-in contract** (`desktop-helper-contract.test.ts`, `TENTACLE_DESKTOP_HELPER`): on the owner's Mac, from the disclaimed child: `RegisterEventHotKey` fires, an active `CGEventTap` is created with Accessibility only, a posted event's marker is read back by the tap, an `NSStatusItem` appears from a non-bundled CLI; then `input` without `arm` → `not_armed`; `arm` + `type` into a TextEdit document the test opens, read back via `tree`; `disarm` → `not_armed`. **If any S0 fact fails: STOP and revise this plan.** Plus a ≤ 5-min owner checklist: ⌃⌥⎋ stops, a click stops, +10 min from the menu, Stop from the menu, the indicator text is readable without colour.

### Notes / debt

- Phone banner, +10 min from the phone, live thumbnail, per-device detach: D4.
- Windows (UIPI, secure desktop, `LLKHF_INJECTED`): D5; the wire is OS-neutral.
- Between D3 and D4 a phone can grant a lease from the existing ask card
  without a thumbnail; the PC indicator is always on. Accepted (owner Q3/parity).
- O5 (pointer moves) is flagged for the owner.

## Execution

*— deepseek (executor), 2026-11-30* — S1 and S2 done; S3–S6 open.

**S0 (device spike): BLOCKED, unverified.** This process holds no TCC grants
(`AXIsProcessTrusted=false`, `postEventAccess=false`,
`listenEventAccess=false`), so `RegisterEventHotKey`, the event tap, the marker
round-trip and `NSStatusItem` from a non-bundled CLI cannot be checked here.
Needs the owner (`tentacle desktop setup`); the opt-in
`TENTACLE_DESKTOP_HELPER` contract test is the gate's skip for it.

**S1 (core) — done.** `ToolContext.turnId?`; `DesktopWindow.terminal?` + rule
5b; `core/src/desktop-keys.ts` (`decideDesktopKeys`, `spellChord`); the 10-name
`TOOL_GROUPS.desktop`; `Agent.runMessages` mints `turnId` and reports it through
`onTurnFinished` in a `finally`. Tests: `core/test/desktop-keys.test.ts` (new),
lease rule 5b, `agent/test/turn-id.test.ts` (new), the group table.

**S2 (wire + store + tools) — done.** Helper protocol **2**; ops
`arm|disarm|input|focus|launch|close|clipboard_read|clipboard_write`; event lines
`{"event":"stopped"|"extend","token":…}` with `parseDesktopEvent` disjoint from
replies; `probe.controls` + `controlsReady` (O4); the seven new failure codes
with their clauses; `TERMINAL_APP_NAMES`/`isTerminalApp`; the seven tools, the
shot/tree caches and `DesktopLeases`. Tests: `tools/test/desktop-actions.test.ts`
(new, 24 cases) plus additions to `desktop-wire.test.ts`; 91 pass in the four
touched files.

**Drift from the plan (and why):**
- **One `input` op with a `kind` discriminator** (`type|keys|mouse`) instead of
  three op names: one latch check, one token, one schema union (O2's own list).
- **The helper holds a SET of armed tokens, not one.** A hard op inside a live
  lease must not disarm the lease's token; `busy` therefore means *another
  session's* arm, as O2's failure-mode row says.
- **D1's `lease` seam is gone**, replaced by `leases?: DesktopLeases`. The old
  seam returned `{lease, turnId}` and the toolset compared the lease's own
  `turnId` with itself — a vacuous check. O1 needs `ctx.turnId`; the two D1
  lease tests now seed a real store and pass `ctx.turnId` (a stronger pin).
- **`desktopAskRequest` takes an optional `payload`** (O6: a hard input ask
  shows the text, capped at 200 chars and netted, or the chords).
- **The shot cache records the DELIVERED image's dims** (`put.high.width/height`,
  not the pre-store encode): that is the space `desktop_mouse`'s `at` is read in.
- **`desktop_mouse` gained `to` (a drag's end) and `delta` (a scroll's amount)** —
  `at` alone cannot express either. Both in the last screenshot's pixels.
- **`tools()` returns 3 or 10** (`options.actions`, set from `controlsReady` by
  S3's wiring), so O4 is one flag, not a filter at the call site.

**Mutations run (each red, then reverted):** never open a lease → "one OK lends"
fails; drop the `turnId` guard in `armFor` → "outside a turn" fails (it caught
this for real); force `grants:false` in `gate` (D1's rule) → the same test fails;
ignore the `stopped` event → "a stop ends the lease" fails; cache the pre-store
dims → "maps onto the window" fails; drop lease rule 5b → 2 lease tests fail;
blank `ToolContext.turnId` → 2 turn-id tests fail.

**Gate round 1 (test-only fix, `packages/agent/test/subagent.test.ts`):** the
`turnId` wrapper (`Agent.runMessages` delegating to `runTurn`) added one
microtask tick to the turn's unwinding, which pushed T9d's late push out of the
close window (`closeIfEmpty` saw an empty inbox → one pass, not two). The seam
is now deterministic instead of a fixed tick count (`8` was inside a 5-tick
window, `9..13`): a test `AgentInbox` subclasses `closeIfEmpty` and pushes the
late text there, before the decision — the real `push`/`closeIfEmpty` still run.
T8 keeps the tick seam (green; same fragility, left as is).

### Fix round 1

*— claude-sonnet-4-5, 2026-11-30* — every Review r1 HIGH/MEDIUM addressed; gate
deferred to the orchestrator (not run here).

1. **HIGH (gate red) — FIXED.** Evidence first: the four cli files were run on
   the branch as left: **17 fail / 28 pass**, exactly the Review's list.
2. **HIGH (field break) — FIXED by reverting the number.** `DESKTOP_HELPER_PROTOCOL`
   is back to **1** (`packages/tools/src/desktop-wire.ts:27`) with the reason
   in the comment: S2's additions (`probe.controls`, the event lines, the new
   ops) are all gated on `controls`, which a v1 helper never reports — the
   design's own "an older helper simply omits it, so no bump is due" rule, and
   the D2 Swift helper still speaks 1. The bump belongs to S4, where the helper
   gains the controls. `desktop-wire.test.ts` no longer hardcodes a number: it
   interpolates `DESKTOP_HELPER_PROTOCOL`, so the next bump is one edit.
3. **MEDIUM (no `moved` guard for a node click) — FIXED.** `expectOf` takes the
   frame it belongs to (`"shot" | "tree"`): a `node` click now rides the
   **tree's** bounds, so a screenshot taken later (after the person moved the
   window) no longer checks the wrong snapshot, and a tree-only click carries an
   `expect` at all. Two tests: the existing node test now asserts `expect` =
   the tree frame; a new one takes a tree, MOVES the window, takes a shot at the
   new place, and pins `expect` = the old tree frame.
4. **MEDIUM (vacuous stale-extend test) — FIXED.** New case: a held lease at its
   cap (the expiry timer is the store's and is not fired in the test) receives
   an `extend` on its LIVE token → the lease is ended `expiry`, no second `arm`,
   the token is disarmed. Red under the mutation the Review used.
5. **MEDIUM (lease-covered chords reaching hard ops) — FIXED as O10 (STRICTER).**
   O10 landed in this doc after the Review, so it is not a plan gap: an
   **allowlist**, never a denylist. `isLeaseCoveredChord` in
   `packages/core/src/desktop-keys.ts` (plain typing/navigation, `⌃`-only,
   plus ⌘A/Z/⇧Z/S/F/G and ⌘/⌥/⇧ with arrows/Home/End/PageUp/PageDown); the
   `keys` verdict carries `hard` = any chord outside it, and
   `DesktopAction.hard` + lease rule 6b turn that into a **hard ask that opens
   no lease** (`grants:false`), so a paste/copy/hide/close-all chord is asked
   every time and gets its own one-shot token even inside a live lease. This
   covers both of the Review's examples (⌘V, ⌥⌘W/⌥⌘H) and, by construction,
   anything else off the allowlist. The system chords (⌘⇥, ⌘Space, ⌃⌘F, ⌥⌘⎋…)
   are still refused outright, before any helper call.
- **Nit — FIXED**: the dead second `if (window === undefined)` block in
  `armFor` is gone.

**Mutations run (each red, then reverted; `git status` clean after):**
`DESKTOP_HELPER_PROTOCOL` back to 2 → **15 fail** (link/cmd/contract);
the mouse's `from` forced to `"shot"` → the 2 node tests fail;
`isLeaseCoveredChord` → always true → 4 fail (keys + the tool's live-lease
test); lease rule 6b disabled → 2 fail (core + tool); an expired lease re-armed
on `extend` → 1 fail.

**Implied follow-ups for S4/S5:** the Swift helper must report `controls` AND
`DESKTOP_HELPER_PROTOCOL` moves to 2 in the same slice (both sides, plus the
fake helper's mismatch mode, which is already a different number).

## Review

*— claude-opus-5-5, 2026-11-30* (fresh context; different family from the DeepSeek executor; scope = S1+S2 as built)

**Verdict: REQUEST-CHANGES.**

Gate: typecheck clean, lint clean (2937 files), touched files 160/160. Full
`bun run test`: **22661 pass / 24 fail / 14 skip / 2 errors**. 17 of the
failures are deterministic and caused by this branch. The rest (ssh-dialer, W1)
changed between two runs, so they are flaky.

1. **HIGH: the gate is red.** `DESKTOP_HELPER_PROTOCOL = 2` (`packages/tools/src/desktop-wire.ts:27`).
   The fake helper still answers `protocol: 1` (`packages/cli/test/fixtures/fake-desktop-helper.ts:77,87,96`),
   and its `mismatch` mode now sends the MATCHING 2 (`:73`). `desktop-tools-wiring` expects 3 names,
   but `DESKTOP_TOOL_NAMES` now has 10. As a result `desktop-link`, `desktop-cmd`, `desktop-tools-wiring`
   and the fake block of `desktop-helper-contract` fail (17 tests).
   Execution's "gate failures fixed" claim is false.
2. **HIGH: merging now would break D2 in the field.** The Swift helper still speaks
   `HELPER_PROTOCOL_VERSION = 1` (`native/desktop-mac/Sources/TentacleDesktop/Protocol.swift:15`).
   With this branch merged at S2, every real helper is refused as
   "helper protocol 1, tentacle speaks 2", and the owner's read-only desktop
   tools vanish. Either do not merge before S4, or bump the protocol only in S4.
3. **MEDIUM: a click by `node` has no `moved` guard.** `expectOf` reads only
   `shotCache` (`packages/tools/src/desktop.ts:388-391`). The tree's frame is
   cached (`:578-581`) but never sent with the op. With no shot, a node click
   carries no `expect` at all. With a shot taken at another moment, `expect`
   checks the wrong snapshot. Scenario: run `desktop_tree`, the user moves the
   window, take `desktop_shot`, then `desktop_mouse{node}`. The click lands at
   the stale global point of the old tree.
4. **MEDIUM: the stale-extend test is vacuous.** Mutating `desktop-leases.ts:223`
   (`!extended.ok` → never) leaves `desktop-actions.test.ts` at 24/24 green. The
   "stale token" case (`desktop-actions.test.ts:303-306`) sends an already
   unknown token, so the store returns before `extendLease` runs. The plan's
   failure-mode row "Stale extend … ignored by TS" is not pinned. Needed: a
   test where a held lease, past its expiry or cap, receives an `extend`.
5. **MEDIUM (plan gap, owner decides): lease-covered keys reach hard ops.**
   - `desktop_keys cmd+v` in a leased editor, then `desktop_tree` (rule 7 `run`),
     reads the clipboard with no hard ask, although `clipboard_read` is "never
     lease-covered".
   - ⌥⌘W closes every window of the app, and ⌥⌘H hides other apps; both are sent
     as plain `keys`. `isCloseChord` (`packages/core/src/desktop-keys.ts:205-211`)
     matches only ⌘Q and ⌘W.
   This follows O6's list as written, so it is a plan-level question.
- Nit: in `armFor` the block `if (window === undefined)` is duplicated and the
  second copy is dead (`desktop.ts:369-373`).

**Mutations** (each reverted; the tree was confirmed clean afterwards):
- `turnFinished` made a no-op: red.
- the `onTurnFinished` call removed: 4 tests red.
- `extend` validation removed: **green**, i.e. vacuous (finding 4).

**Attacks tried:**
- A missed or duplicated turn-end. Fails closed: the lease compares `ctx.turnId`, and a new turn mints a new id.
- A model-supplied `extend` field. The strip schema drops it, and no tool path reaches `extendLease`.
- An arm refused `busy`. Nothing is stored and nothing is sent.
- A terminal or IDE window. Rule 5b makes it hard, and it never grants a lease.
- The subagent T9d rewrite. It is now deterministic, not weakened.

**What holds:** the single broker (every ask goes through `limits.ask`); pure
decisions stay in core; there is no RPC protocol change.

**Executor:** good design notes and honest drift. It reported a green gate that is red.

### Gate, round 2 — W1 (`session-log-store`), unrelated to this task's code

*— deepseek, 2026-11-30* — the orchestrator's gate failed on
`packages/cli/test/session-log-store.test.ts` ("W1 … mid-turn it is a prefix"),
deterministically at its `turn 4 after the reset` probe (4/4 runs). Evidence,
before any code was read: the file's last segment was the pre-reset one
(`base#41 … call_started#51`) while the daemon's current segment was
`base#52 … call_started#60`, and `runtime.flushed()` mid-turn did not move it.
Root cause: a mid-turn `context_reset` starts a NEW daemon segment
(`hosted-session.ts:4434-4439`, written before the event is emitted) but was not
a client save point — `saved()` (`local-runtime.ts:774-798`) flushed only on
`tool_result`, so the laptop's file stayed on the superseded segment until the
next round's save. A crash in that window left the file on the old segment.

Fix: `local-runtime.ts:789-797` — `context_reset` flushes like a compaction's
(the store's read is what moves its writer onto the new segment). Test: the
probe now waits on `flushed()` (the read-back in flight) instead of a 30 ms
sleep. Non-vacuity: with that `if` disabled the test goes red; with it, green
3/3. Neighbours re-run green: `local-runtime` (81), `local-runtime-persist`,
`clear-fork-controller`, `context-reset-e2e`, `session-saver`.

### Round 2

*— claude-opus-5-5, 2026-11-30* (fresh-context reviewer, same one as round 1)

**Verdict: APPROVE.** The scope is the commits from `175bab35` to `HEAD`.

Gate: typecheck clean, lint clean (2937 files). Full `bun run test`: **22693
pass / 0 fail / 14 skip**. The skips are the same as round 1's, all opt-in.

**Round-1 findings, re-checked by mutation** (every mutation reverted, and the
tree confirmed clean afterwards):

1. **Gate red: fixed.**
   - The red desktop CLI tests are green again.
   - The wiring test now pins the three read-only tools and that none of the
     seven acting tools is registered (O4).
2. **The protocol bump would refuse the shipped helper: fixed.**
   - `DESKTOP_HELPER_PROTOCOL` is back to 1 (`packages/tools/src/desktop-wire.ts:30`).
   - `probe.controls` is an optional, additive field, so a D2 helper keeps the
     read-only three and never receives an acting op.
   - The bump moves to S4, together with the Swift change.
3. **A click by `node` had no `moved` guard: fixed.** `expectOf(…, "tree")`
   now sends the tree's frame. Mutating it to read only the shot cache turns
   2 mouse tests red.
4. **The stale-extend test was vacuous: fixed.** The new case sends an
   `extend` to a lease that is still held but past its cap. Removing the
   `!extended.ok` check turns that test red.
5. **Lease-covered keys reached hard ops: fixed (O10).**
   - `isLeaseCoveredChord` uses an allowlist: ⌘A/Z/⇧Z/S/F/G, and ⌘ with
     navigation keys. Every other ⌘ chord and every ⌃⌥ combo becomes a hard
     ask with no grant (rule 6b), on its own one-shot token, and the lease
     itself is untouched.
   - Making the function always return `true` turns 4 tests red (1 in tools,
     3 in core).

**Regressions checked on the diff:**
- A hard chord can no longer open a lease: rule 6b runs before rule 7 and sets
  `grants: false`.
- The duplicated dead `armFor` block is gone.

**The `local-runtime.ts:789-797` change (a flush on `context_reset`):**
- It touches §7 persistence, but it only adds one more save point, just as a
  compaction triggers one. It writes no new data and takes no new lock.
- Disabling the new `if` turns W1 red, so the change is not vacuous.
- It is out of this task's scope. The orchestrator should note it in the merge
  message or split it into its own `fix`.

**Low, not blocking:**
- The lease still covers plain F-keys and ⌃F-keys other than ⌃F2/F3/F8; for
  example F11 (Show Desktop) and ⌃F7 (keyboard navigation). The helper's
  focus-lost check limits F11, so these belong in S4's keycode table.

**Executor:** fixed every finding, with a red→green mutation for each, and
documented the W1 fix with evidence.

- **O7 RESOLVED (owner 30/11 21:15):** menu-bar indicator = mockup variant **C «anello del tempo»** (.tentacle/mockups/desktop-indicator/): icon only, 20 pt — the mascot inside a ring that empties with the lease time left, a dot orbits while an action runs (Reduce Motion: shape only), stopped = mascot struck through; app, holder, time left, Extend 10 min, Stop now and recent actions live in the menu.
