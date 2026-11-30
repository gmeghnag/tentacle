# feat/desktop-control-d3b — desktop actions go live: helper link, Swift input + kill switch, menu-bar indicator (macOS)

> **Status:** implementation (APPROVED — S5's LOOK waits on the owner's mockup pick, D3 O7; its behaviour is built now)
> **Branch:** `feat/desktop-control-d3b`
> **Size:** M (slices S3–S6 of `docs/feat/desktop-control-d3.md`; S0–S2 merged in 236a1a19) · **Blast:** load-bearing (OS input on the owner's machine; the single broker; the agent loop's turn hook) · **Suited:** Opus executes S4–S5 (Swift + device); DeepSeek may execute S3 (TS + fake) under this plan; **mandatory fresh-context Opus Review** red-teaming AGENTS §7
> **Changelog:** `changelog.d/desktop-control-d3b.added.md` — `- **Desktop control can act (macOS).** With the \`desktop\` tools on, tentacle can type, press keys, click, focus, launch and close apps and use the clipboard on your Mac, each asked first; one OK lends ONE window for up to 10 minutes of this turn. A tentacle item in the menu bar shows when it is in control, with Stop and +10 min; ⌃⌥⎋ or any key, click or scroll of yours stops it at once.` (D3 wrote no fragment: S0–S2 were not user-visible.)

## Context

*— claude-opus-5-5, 2026-11-30*

**Why.** `feat/desktop-control-d3` merged only S0–S2 (236a1a19, review r2
APPROVE, `docs/feat/desktop-control-d3.md:533-584`): the pure core (turn id,
rule 5b, chord allowlist O10), the helper wire schemas and the lease store +
the seven acting tools in `@tentacle/tools`. Nothing reaches the OS yet: no
daemon builds a lease store, the link still kills the child on an event line
and retries every op, both ends still speak helper protocol 1, the Swift helper
has no input, latch, hotkey, tap or status item. This task ships the remaining
slices **S3–S6 exactly as D3's APPROVED Implementation says**
(`desktop-control-d3.md:42-332`, decisions O1–O10), plus the deltas below that
re-reading the merged code made necessary. No re-plan: D3's Design, Failure
modes and Tests stay the source of truth; this doc pins what changed since.

**Repro (the capability is missing), 2026-11-30, this worktree at 236a1a19:**
```
$ rg -n 'NSStatusItem|CGEvent|RegisterEventHotKey|HELPER_PROTOCOL_VERSION = |DESKTOP_HELPER_PROTOCOL = |new DesktopLeases|onTurnFinished:|parseDesktopEvent\(' packages/*/src native -g '*.ts' -g '*.swift'
native/desktop-mac/Sources/TentacleDesktop/Protocol.swift:15:let HELPER_PROTOCOL_VERSION = 1
packages/tools/src/desktop-wire.ts:30:export const DESKTOP_HELPER_PROTOCOL = 1;
packages/tools/src/desktop-wire.ts:415:export function parseDesktopEvent(line: string): DesktopHelperEvent | null {
```
`parseDesktopEvent` exists but no caller; no `DesktopLeases` is ever built; no
host passes `onTurnFinished`; no event tap, hotkey or status item exists.

## Implementation

*— claude-opus-5-5, 2026-11-30* — **APPROVED** (owner delegated the details;
every decision below is the recommended option and none weakens a §7 trust
rule — O11–O14 only tighten or sequence).

### Load-bearing assumption

Unchanged from D3 (`desktop-control-d3.md:47-69`): **every desktop action
reaches the OS only after the session's ONE broker approved it — directly, or
through a live lease that approval opened in the SAME turn — and nothing else
can answer that ask.** Re-verified on the merged code:
- the acting tools ask through `targetOf` → `gate` (`packages/tools/src/desktop.ts:316-335`)
  and arm only after it (`armFor`, `:347-376`); the host wires `ask` to the
  session broker (`packages/cli/src/wiring.ts:1551-1557`, single broker pinned
  by `packages/cli/test/desktop-tools-wiring.test.ts:221-243`);
- the lease compares the AGENT's turn id (`desktop.ts:227-232`), minted once per
  turn in `Agent.runMessages` (`packages/agent/src/agent.ts:1476-1481`); a child
  agent never receives `onTurnFinished` nor the desktop tools
  (`packages/agent/src/subagent.ts:565,614-641` builds its own config);
- only `onHelperEvent(extend)` lengthens a lease (`packages/tools/src/desktop-leases.ts:214-235`)
  and it is reachable only from the link's event stream — wired in S3.

What d3b must newly make true: **the helper side of that chain** — a token is
armed only by TS, the helper refuses every action op without it, and only a
person (hotkey, unmarked click on its own menu) can produce `stopped{menu}` or
`extend`. Proven by the fake-helper tests (S3) and Swift unit tests + the
opt-in device contract (S4–S5).

### Preconditions (verified on 236a1a19)

- **Wire already v2-shaped, numbered 1.** Ops `arm|disarm|input|focus|launch|close|clipboard_*`
  (`packages/tools/src/desktop-wire.ts:50-58,272-330`), events with no `id`
  (`:403-424`), `probe.controls` optional (`:149-168`), `controlsReady`
  (`:548-550`), `isReadOnlyDesktopOp` (`:64-66`); the number is 1 on purpose
  until the Swift helper reports controls (`:24-30`; D3 Fix round 1 #2).
- **The offer drops the probe.** `DesktopOffer` is `{offered:true}` only
  (`desktop-wire.ts:514-516`), so today the daemon cannot know `controls`.
- **The link kills on an event line and retries every op.** `onLine` →
  `parseDesktopReply` → kill on null (`packages/cli/src/desktop-link.ts:191-198`);
  `call` retries once on `STOPPED` for any op (`:422-441`); abort/timeout only
  forget the call locally (`:394-413`); a respawn re-probes and overwrites the
  verdict (`ensureChild`, `:361-380`) — a respawned helper holds NO token.
- **The toolset is daemon-wide and takes the store + the actions flag at
  creation** (`desktop.ts:134-157`, `tools()` returns 3 unless `actions`,
  `:1018`); `desktopToolsetOf` passes neither (`desktop-link.ts:68-77`). worker
  (`packages/cli/src/worker.ts:454-477`) and serve (`packages/cli/src/serve.ts:673-683`)
  build ONE link + toolset each — the store must be one per link (one helper).
- **Store API ready:** `open` awaits `arm` and stores nothing on a refusal
  (`desktop-leases.ts:125-150`); `armOnce`/`disarm` (`:157-178`);
  `turnFinished`, `helperExited`, `onHelperEvent` (`:197-235`); an `extend`
  RE-ARMS THE SAME TOKEN with a new expiry (`:230-232`) — the helper must treat
  `arm` of a token it already holds for the same session as an update.
- **The agent config is built in one place** (`wiring.ts:1613-1670`); no host
  passes `onTurnFinished` today (repro).
- **The helper serves ops concurrently** (`Task.detached` per op,
  `native/desktop-mac/Sources/TentacleDesktop/main.swift:106-117`) on a blocking
  main-thread reader (`:65-79`): the latch must be thread-safe, and the reader
  must move off the main thread for AppKit (D3 precondition).
- **The fake helper answers protocol 1 and its `mismatch` mode sends 2**
  (`packages/cli/test/fixtures/fake-desktop-helper.ts:72-96`).
- **`desktop status` prints the offer verdict only** (`packages/cli/src/desktop-cmd.ts:121-124`).
- **No RPC change** (D3 O9): no schema, update kind or `protocol.d/` note.
- **The lease allowlist covers every non-⌘ chord except ⌃⌥ combos**
  (`packages/core/src/desktop-keys.ts:175-183`) — including F-keys (D3 r2 "Low").

#### Orchestrator decisions (delegated; each the recommended option)

- **O11 — Bump the helper protocol to 2 on BOTH ends in ONE commit, in S3.**
  `DESKTOP_HELPER_PROTOCOL = 2`, Swift `HELPER_PROTOCOL_VERSION = 2` with the
  probe reporting `controls: {hotkey:false, inputTap:false}` until S4 lands, the
  fake at 2 and its `mismatch` at `DESKTOP_HELPER_PROTOCOL + 1`. Every cut point
  of the branch is then consistent: a v2 helper without controls keeps the
  read-only three (O4), so S3 is mergeable alone if S4 stalls (D3 r1 #2 never
  recurs). Recommended over "bump in S4" because it removes the only
  inter-slice coupling.
- **O12 — F-keys leave the lease (strengthening, D3 r2 Low).** `isLeaseCoveredChord`
  returns false for `f1…f20` with any modifiers (F11 = Show Desktop, ⌃F7 =
  keyboard navigation): a hard ask, never lease-covered. Allowlist stays an
  allowlist; table test.
- **O13 — The helper enforces O4 too (fail-closed, red-team result).** `arm` is
  refused `not_armed` ("kill switch unavailable") unless the hotkey AND the tap
  are live NOW; a tap disabled by the OS (`tapDisabledByTimeout`/`ByUserInput`)
  clears every token at once (`stopped{reason:"controls-lost"}` → store maps to
  `stop`) before re-enabling. Reason: a respawn (`desktop-link.ts:361-380`)
  can bring back a helper whose controls failed while the acting tools stay
  registered.
- **O14 — A failed lease op ends the lease in TS.** An action on a lease token
  that fails `not_armed`/`stopped`, times out, or is aborted → the toolset
  calls `leases.close(sessionId, "stop")`, and the link sends `disarm{token}`
  on abort/timeout. Without it a respawned helper (no token) leaves TS holding a
  `run` lease that fails every action until turn end. Next action asks again.
- **Session label** (store `labelOf`, `desktop-leases.ts:59`): `<basename(cwd)> · <first 8 of sessionId>`;
  the title arrives with D4's banner. Not a trust choice.
- **Merge gate for S4–S5 (device):** the agent process holds no TCC grants (D3
  Execution S0, `desktop-control-d3.md:338-343`), so the executor builds against
  pure Swift tests + the fake; the D3 S0 spike + opt-in contract
  (`TENTACLE_DESKTOP_HELPER`) + the ≤ 5-min owner checklist
  (`desktop-control-d3.md:324`) are run by the owner on the built helper BEFORE
  merge. If any S0 fact fails (hotkey, active tap with Accessibility only,
  marker read-back, `NSStatusItem` from the disclaimed CLI): **STOP and revise**,
  merge S3 alone (O11 makes that safe).

### Design

D3 Design (`desktop-control-d3.md:194-259`) as written, with these concrete seams:

**S3 — link + wiring + fake (TS).**
- `desktop-wire.ts`: protocol 2 (O11); `DesktopOffer` offered branch gains
  `actions: boolean` + `actionsReason?: string` from `controlsReady`
  (`offerVerdict`, `:523-545`); a `STOP_REASONS`-compatible `controls-lost`.
- `desktop-link.ts`: `onLine` tries `parseDesktopEvent` first and fans out to
  `onEvent` listeners (never kills); `onExit(listener)` fired from `onExit` and
  `killChild` (every armed token died with the child); `call` retries ONLY
  `isReadOnlyDesktopOp(op)`; for an actor op other than `arm`/`disarm`, abort
  and timeout send `disarm{token: args.token}` (fire-and-forget) before
  rejecting; actor-op timeout `DESKTOP_ACTION_TIMEOUT_MS = 30_000`.
- `desktopToolsetOf(link, neverCapture, {actions, cwd})`: builds ONE
  `DesktopLeases` (`now: Date.now`, `arm: a => link.call("arm", a)`,
  `disarm: t => void link.call("disarm",{token:t}).catch(()=>{})`, `labelOf`),
  subscribes `link.onEvent → toolset.onHelperEvent`, `link.onExit →
  toolset.helperExited`; passes `leases` and `actions`.
- `desktop.ts`: O14 (catch around each lease-token backend call); O12 lives in core.
- `worker.ts` / `serve.ts`: pass `actions: offer.actions`.
- `wiring.ts` `agentConfig`: `onTurnFinished: (s, t) => options.desktop?.toolset.turnFinished(s, t)`
  only when `options.desktop` is set (a pod/one-shot host passes nothing).
- `desktop-cmd.ts`: a second line `desktop actions: ready` or
  `desktop actions: off — kill switch unavailable (hotkey|event tap)`.
- fake helper: protocol 2; `controls` true unless `FAKE_DESKTOP=no-controls`;
  a token SET with session owner (`busy` for another session's arm, re-arm of an
  owned token = update); every actor op checks the token (`not_armed`); an op
  log on stderr-as-file or a `FAKE_DESKTOP_LOG` path so tests assert "no
  `input` sent"; modes `stop-after-arm` (emits `stopped{hotkey}`), `extend-after-arm`,
  `crash-on-input`, `hang-input`.
- Swift: only `HELPER_PROTOCOL_VERSION = 2` + `controls:{false,false}` in
  `Probe.swift:32` (O11).

**S4 — Swift input + control.** D3's `Control.swift` / `Input.swift` /
`Actions.swift`, plus: the latch is a lock-guarded class (ops run on detached
Tasks); `arm` refused unless controls live (O13), `busy` across sessions,
same-session re-arm = expiry update; monotonic backstop per token →
`stopped{expired}`; the reader thread + `NSApplication.shared.run()` with
`.accessory` on main; EOF → `exit(0)` unchanged; `extend`/`Stop` emitted only
from the menu handlers and only when `NSApp.currentEvent` is NOT marked (a
marked event → close the menu + `stopped{menu}`); every action handler
validates `token`, frontmost/focused window, hit-test (`covered`), `expect`
(`moved`), Secure Event Input / `AXSecureTextField` (`secure_input`/`password_field`)
before posting, and re-checks the latch before EVERY posted event. Pure parts
(latch, human-vs-marked, keycode table incl. O12's F-keys, hit-test/moved
predicates, status view-model) in testable files.

**S5 — status item.** Behaviour now with a plain text title: idle `tentacle`;
active `▶ tentacle · <app> · m:ss` (text + glyph, never hue — owner
colour-blind); menu: session label, window title, time left, **Stop**,
**+10 min** (lease tokens only). The view-model (`StatusModel`: tokens → title +
items) is a pure Swift struct, unit-tested; `StatusItem.swift` only renders it.
The chosen mockup's look is swapped in before Review if the pick exists; else
Review proceeds on the text look and the swap is a follow-up S (no logic).

**S6.** Gate, changelog fragment, the D3 doc's Status line pointing here, TODO
status mark.

### Files (dependency order)

1. `packages/core/src/desktop-keys.ts` — O12 (F-keys not lease-covered).
2. `packages/tools/src/desktop-wire.ts` — protocol 2, offer `actions`, action timeout const.
3. `packages/tools/src/desktop.ts` — O14.
4. `packages/cli/src/desktop-link.ts` — events, `onExit`, read-only retry, disarm on abort/timeout, `desktopToolsetOf` builds the store.
5. `packages/cli/src/worker.ts`, `packages/cli/src/serve.ts` — pass `actions`.
6. `packages/cli/src/wiring.ts` — `onTurnFinished` in `agentConfig`.
7. `packages/cli/src/desktop-cmd.ts` — actions line.
8. `packages/cli/test/fixtures/fake-desktop-helper.ts` — v2 behaviour + modes.
9. `native/desktop-mac/Sources/TentacleDesktop/{Protocol,Probe,main}.swift` + new `Control.swift`, `Input.swift`, `Actions.swift`, `StatusModel.swift`, `StatusItem.swift`; `Tests/TentacleDesktopTests/*`.
10. `changelog.d/desktop-control-d3b.added.md`; this doc; `docs/feat/desktop-control-d3.md` Status line (S6 only).

### Failure modes

D3's table (`desktop-control-d3.md:291-310`) holds; d3b adds:

| Case | Converges to |
|---|---|
| Helper crashes mid-`type` and the next call respawns it | no retry of the `input`; `onExit` → `helperExited` → every lease ended; the new helper has no token → next action asks (O14 if raced) |
| Respawned helper's tap/hotkey fail | its `arm` refused (O13) → action fails "kill switch unavailable"; nothing posted |
| OS disables the event tap (timeout) | helper clears all tokens, `stopped{controls-lost}` → leases ended `stop` |
| Model clicks the status item / its menu | hit-test `covered` (not the leased window) refuses; a marked event in the menu closes it + `stopped{menu}`, never `extend` |
| `extend` arrives for a one-shot or unknown token | `rowOfToken` miss → ignored (`desktop-leases.ts:215-216`) |
| Same-session `extend` re-arm races a `stopped` | store closes on `stopped`; the re-arm's `.catch` closes again (idempotent, first reason wins, `:184-190`) |
| Action times out (30 s) or the turn is aborted | link sends `disarm{token}`; O14 closes the lease; abort also hits `turnFinished` |
| Event line with an unknown `event` kind | not an event, not a reply → child killed (exact-match protocol, as today) |
| D2 (v1) helper with this build, or v3 fake | not offered, `helper protocol 1, tentacle speaks 2` |
| v2 helper before S4 (controls false) | read-only three only; `desktop status` says why |
| Worker exits / daemon dies | helper stdin EOF → exit, indicator gone (`main.swift:70`) |

### Tests (red before green; mutation-check each)

- `core/test/desktop-keys.test.ts`: `f11`, `ctrl+f7`, `shift+f1` → `hard`; arrows/plain text still covered (red on `desktop-keys.ts:175-183`).
- `tools/test/desktop-wire.test.ts`: offer `actions` true only with both controls; `mismatch` at `DESKTOP_HELPER_PROTOCOL + 1`.
- `tools/test/desktop-actions.test.ts`: O14 — a lease action failing `not_armed` → `lookup` null, next action asks (asks = 2); timeout/abort likewise.
- `cli/test/desktop-link.test.ts`: an event line is delivered and the child lives; **an `input` is NOT retried after `crash-on-input`** (red on `:431-440`); a `windows` still is; abort and timeout of `input` write `disarm{token}` (op log); `onExit` fires on crash and on kill.
- `cli/test/desktop-tools-wiring.test.ts`: with `controls` → ten tools registered OFF on worker/serve; `no-controls` → three; pod host → none; a `desktop_type` ask reaches the SESSION's broker (separate spy, as `:221`), declined → no `arm`/`input` in the op log; `onTurnFinished` set only with a toolset.
- `cli/test/desktop-actions-e2e.test.ts` (new, fake helper through the real link + store + toolset): grant → second `type` unasked, one `arm`; `stop-after-arm` → lease ended, next asks; `extend-after-arm` → `expiresAt + 10 min` and one re-`arm` of the SAME token; turn end → `disarm`; another session → `busy`, nothing stored.
- `cli/test/desktop-cmd.test.ts`: the actions line for both fake modes.
- Swift `swift test` (run by the executor in `native/desktop-mac`): v2 decode of every op; latch (arm refused without controls, busy, same-session update, disarm, backstop, `controls-lost` clears all); human-vs-marked; keycode table incl. F-keys; `covered`/`moved` predicates; `StatusModel` (idle/active title has text not only colour, +10 min only for lease tokens, Stop always).
- Mutations: retry action ops again → no-retry test red; drop the fake's token check → latch e2e red; drop O13 in the Swift latch → its unit test red; `onEvent` not subscribed → stop/extend e2e red; O14 catch removed → its test red.
- Device: D3 S0 + `desktop-helper-contract.test.ts` with `TENTACLE_DESKTOP_HELPER` + the owner checklist (merge gate above).

## Execution

*— deepseek (S3–S5 bulk, stopped by the watchdog at 254 tool calls) + claude-opus-5-5 (verification, missing O14 test, mutations, S6), 2026-11-30*

**Load-bearing check (re-run).** The ask → `gate` → `armFor` chain and the
single-broker pin hold: `desktop-tools-wiring.test.ts` (separate daemon-side
spy) passes; a `desktop_type` declined → no `arm`/`input` in the fake's op log.
Repro of the missing capability is the Context's (236a1a19).

**As-built, per slice.**
- **S3 — DONE.** `desktop-keys.ts` O12 (`f1…f20` never lease-covered);
  `desktop-wire.ts:29` protocol 2, `:39` `DESKTOP_ACTION_TIMEOUT_MS`, offer
  `actions`/`actionsReason` (`:539,572`), `controls-lost`; `desktop.ts` `act` +
  `endsLease` (O14, `:398-430`); `desktop-link.ts` events → listeners (never
  kill), `onExit`, read-only-only retry (`:524-529`), `disarm{token}` on
  abort/timeout of an actor op (`:458-465`), `desktopToolsetOf` builds ONE
  `DesktopLeases` and subscribes `onEvent`/`onExit` (`:63-84`); worker/serve
  pass `actions`; `wiring.ts:1665` `onTurnFinished` only with a toolset;
  `desktop-cmd.ts:127` the actions line; fake helper v2 (token set, `busy`,
  re-arm = update, op log, modes). New `desktop-actions-e2e.test.ts`.
- **S4 — DONE (unit level).** `Control.swift` (lock-guarded `ActionLatch`, O13
  refusal, `busy`, same-session update, monotonic backstop → `stopped{expired}`,
  tap-disabled → `clearAll` + `stopped{controls-lost}`, hotkey, human-vs-marked),
  `Input.swift` (keycodes incl. F-keys, marked events), `Actions.swift`
  (`moved`/`covered`/secure-input checks), reader `Thread` +
  `NSApplication.run()` `.accessory` (`main.swift:72-79`).
- **S5 — DONE (text look).** `StatusModel.swift` pure view-model (tests: idle,
  active title with glyph + app + clock, +10 min only for lease tokens, Stop
  always), `StatusItem.swift` renders; menu actions go through
  `menuActed(currentEvent:)` (marked → close + `stopped{menu}`). Mockup look not
  swapped (no pick yet) → follow-up S.
- **S6 — DONE.** Fragment `changelog.d/desktop-control-d3b.added.md`; D3 doc
  Status points here. `TODO.md` untouched (orchestrator's).

**Drift.** One gap closed by Opus: the plan's O14 test "timeout/abort likewise"
was missing — added (`desktop-actions.test.ts`, loop over
`DESKTOP_TIMEOUT_MESSAGE`/`DESKTOP_ABORTED_MESSAGE`), red when `endsLease`
drops them (2 fail), green after. No other deviation found; no RPC/schema
change, no `protocol.d/` note (D3 O9).

**Mutations (each reverted, suite green after).**
| Mutation | Result |
|---|---|
| link retries actor ops (`!isReadOnlyDesktopOp` → `false`) | red: `an input is NEVER retried after a crash` |
| O14 close removed in `act` | red: `a lease action the helper no longer holds ends the lease` |
| O14 timeout/abort dropped from `endsLease` | red: both new timeout/abort tests |
| `link.onEvent` not subscribed | red: `+10 minutes re-arms the SAME token` (the stop e2e stays green: the fake also drops the token, so O14 ends the lease anyway — defence in depth, noted) |
| fake's token check dropped | red: `stop ends the lease`, `refuses an action with no token` |
| Swift O13 removed from `ActionLatch.arm` | red: `testArmIsRefusedWithoutLiveControls` |

**Verification run by the executor.** 8 desktop TS test files: all pass
(123 incl. the 2 new); `swift test` in `native/desktop-mac`: 44 pass; `biome
check` on the 19 changed TS files: clean. Full gate (typecheck/lint/test) left
to the orchestrator's script.

**Unverified (device, merge gate):** the D3 S0 facts (hotkey, active tap with
Accessibility only, marker read-back, `NSStatusItem` from the disclaimed CLI)
and `desktop-helper-contract.test.ts` with `TENTACLE_DESKTOP_HELPER` + the
owner checklist — the agent process holds no TCC grants; the owner runs them
on the built helper before merge.

### Fix round 1

*— claude-opus-5-5, 2026-11-30 (executor)*

All three MEDIUMs fixed, all in the Swift helper. No TS, no wire, no schema change
(so no `protocol.d/` note, no `PROTOCOL_VERSION` edit).

1. **FIXED — `covered` sees every layer, own windows included.** `windowFrames`
   (`Actions.swift:63-81`) reads `CGWindowListCopyWindowInfo(.optionOnScreenOnly)`
   instead of the layer-0 `windowFacts`: every on-screen window, front to back,
   any layer, the helper's own included. `windowAt` (`Control.swift:219-224`)
   drops its layer filter, so the first match IS what a click reaches. A drag is
   hit-tested at both ends (`mouseReach`, `Control.swift:226-234`), and
   `requireUncovered` (`main.swift:277-284`) refuses on any point whose topmost
   window is not the leased one. Which windows a lease can name is unchanged
   (`windowsResult` still reports layer 0 only), so this errs closed.
2. **FIXED — `arm` reads the controls live.** `refreshFacts`
   (`Control.swift:349-358`) re-reads `CGEvent.tapIsEnabled(tap: port)` on the
   port the helper created (injectable, so a test can revoke it), stores the
   answer and returns it; `note` (`:338`) is the single writer, used by `start()`.
   `armOutcome` (`Control.swift:564-566`) arms against `refreshFacts()`, never
   `start()`'s snapshot, and the re-enable path records its answer too
   (`Control.swift:505`), so a tap the OS will not give back refuses every later
   arm. `armResult` (`main.swift:286`) goes through it.
3. **FIXED — a stop mid-gesture releases what was pressed.** The latch is checked
   once per pair — before a chord's down (`Input.swift:279`), a unicode chunk's
   (`:239`), a click's (`:326`), a drag's (`:341`) — and the down's up is posted
   unconditionally (`post` = no check, `postChecked` = check first,
   `Input.swift:289-361`). A stop between pairs is still honoured, and nothing is
   ever left held. `EventPoster` (`postToHID` by default) lets the tests pin this
   without posting into the frontmost app.

**Drift from the Implementation.** The Design's "re-checks the latch before EVERY
posted event" becomes "before every down" — finding 3 requires exactly that (its
up can never be skipped). Nothing else changed shape: an op still posts nothing
after a stop; only the pair already down completes.

**Red before green.** Seams landed first, behaviour-neutral (injectable poster,
injectable live-tap read, pure `mouseReach`), then the tests: 7 failures across
the three properties —
`testWindowAtPicksTheFrontmostWindowWhateverItsLayer`,
`testArmReadsTheControlsLiveNotTheStartupSnapshot`,
`testAStopMidChordStillReleasesTheKey`, `testAStopMidTypingStillReleasesTheKey`,
`testAStopMidDragStillReleasesTheButton` (`testADragIsHitTestedAtBothEnds` is a new
pure fn, so it was green from the start and is pinned by mutation instead). Green
after the fixes.

**Mutations** (`swift test` after each, each reverted from a backup copy — never
git — and `git status` shows only my edits):
| Mutation | Result |
|---|---|
| `windowAt` filters `layer == 0` again | red: `…WhateverItsLayer` (2 asserts) |
| `mouseReach` returns the start point only | red: `testADragIsHitTestedAtBothEnds` |
| `armOutcome` uses `control.facts` (the snapshot) | red: `…LiveNotTheStartupSnapshot` (2 asserts) |
| a latch check before every posted event (the pre-fix shape) | red: all three `testAStopMid…` tests |

**Gate.** `swift test` in `native/desktop-mac`: 49 XCTest, 0 failures, 0 warnings
(44 before; +5). No TS/Biome surface touched, so `bun run check` is the
orchestrator's. Unverified here: the real hit test against real overlays, and the
tap-revoke/re-enable path — both need a TCC grant; the owner's
`desktop-helper-contract` run covers them. Residual risk taken knowingly: a
transparent full-window overlay from another app now refuses the click (`covered`,
errs closed) rather than being filtered as "invisible".

## Review

*— claude-opus-5-5, 2026-11-30* — fresh context. Same model family as the plan's author (not as the executor, DeepSeek). Scope: `git diff main...HEAD`.

**Verdict: REQUEST-CHANGES** (3 MEDIUM, all in the Swift helper; the TS half holds).

1. **MEDIUM — `covered` ignores everything above layer 0.** `windowFacts` keeps only `layer == 0` and drops the helper's own pid (`Actions.swift:37-40`), and `windowFrames` feeds the hit test with those windows only (`:58-59`, `main.swift` `inputResult`). As a result a notification banner, another app's floating panel, the Dock, or the indicator's own open menu over the leased window never reads as `covered`, and the click lands on it. The plan's failure-mode row "model clicks the status item / its menu → hit-test `covered`" is not met: only the marked-click menu guard remains, and that guard covers only the helper's own menu. Fix: hit-test against every on-screen layer, own windows included, with `top == fact.id` required. The drag's `to` point is not hit-tested either.
2. **MEDIUM — O13 "controls live NOW" is a start-time snapshot.** `facts` is set once in `start()` (`Control.swift:316-321`) and never updated. The tap re-enable result is not checked (`:459`), and `armResult` arms against that snapshot. So a tap the OS revoked or failed to re-enable still says `inputTap:true`, and `arm` succeeds with "any input of yours stops it" dead. Fix: check `CGEvent.tapIsEnabled` at arm time and after a re-enable, and update `facts`.
3. **MEDIUM — a stop mid-gesture leaves a synthetic key or button held down.** `requireArmed` runs between down and up (`Input.swift:236-249`, `:279-293`). So a hotkey or person stop after a posted `leftMouseDown` (click or drag) or a `keyDown` never posts the matching up. The OS keeps the button down, and the person's next mouse move becomes a drag in the leased window. Fix: once a down is posted, always post its up, without the latch check.

**Gate:** I did not run the full `bun run check`. Touched files: 8 TS test files, 123 pass / 9 skip (all 9 are the opt-in `TENTACLE_DESKTOP_HELPER` contract) / 0 fail. `bun run typecheck` clean; `bun run lint` clean (2951 files). `swift test`: 44 XCTest, 0 failures.

**Mutation:** every mutation turned its tests red, and every one was reverted (`git status` clean after each):
- read-only retry check removed → the no-retry test failed;
- the O14 `leases.close` in `act` removed → 3 tests failed;
- `link.onEvent` not subscribed → the stop and extend e2e tests failed;
- Swift O13 guard disabled → `testArmIsRefusedWithoutLiveControls` failed.

**Attacks tried, with results:**
- Single broker: `onTurnFinished` is only added in `wiring.ts`, and the ask path is unchanged. Holds.
- Pod: `options.desktop` absent → no `onTurnFinished`, no tools. Holds.
- Peer not serialized: the link adds no lock; events fan out synchronously. Holds.
- Abort or timeout of an action → `disarm{token}` plus the store closes. Holds.
- `arm` failing → the store disarms (`desktop-leases.ts:135-141`). Holds.
- Model-driven `extend`: the marked-click guard plus the `lookup` check hold.
- Out-of-window point: TS bounds every point to the shot (`desktop.ts:453-462`), so only overlays matter, which is finding 1.

**Unverified:** two workers mean two helpers, each with its own latch and hotkey registration, so the one-session rule does not hold across helpers. The second hotkey registration probably fails closed, but I have not checked. The S0 device facts are still the owner's merge gate.

*— deepseek, 2026-11-30* — **gate fix round 2.** The full gate failed on
`scripts/test/desktop-helper-readonly.test.ts`, D2's read-only pin: it walked all
of `native/desktop-mac/Sources` and now saw S4's legitimate `Control.swift`
(`CGEvent`), `Input.swift` (`CGEventFlags`) and `Actions.swift`
(`AXUIElementPerformAction`, `AXUIElementSetAttributeValue`, `NSPasteboard`).
The pin's intent (D2 §"Read-only pin") is the FACT files, so it was re-scoped
rather than weakened: test 1 exempts exactly those three names and still requires
≥ 8 fact files with no hit; a new test 2 asserts the files that DO call a
forbidden API are exactly those three — so input can neither creep into a fact
file nor gain a fourth acting file. In-test mutation (a planted `CGEventPost` in
`Probe.swift` is reported and not exempt) keeps it non-vacuous. Red evidence: the
old wording failed on the three files above; green after (3 pass). No production
code changed.

### Round 2

*— claude-opus-5-5, 2026-11-30* — fresh context. Scope: `0b3c86f1..HEAD` (12d592c0 = the round-1 fixes; b285a7c7 = the read-only source pin).

**Verdict: PASS** for code review. Merge is still gated on the owner's device checks (S0, the opt-in contract, the checklist).

- **#1 covered: FIXED.** `windowFrames` now keeps every layer, the helper's own windows included. `requireUncovered` requires `windowAt == leased` at every point the op touches (`mouseReach`: start, plus the end of a drag). Mutation: putting the layer-0 filter back failed `testWindowAtPicksTheFrontmostWindowWhateverItsLayer`.
- **#2 O13 checked at arm time: FIXED.** `armOutcome` → `refreshFacts()` reads `CGEvent.tapIsEnabled` on each arm and after a re-enable. Mutation: arming against `control.facts` failed `testArmReadsTheControlsLiveNotTheStartupSnapshot`.
- **#3 down/up pairing: FIXED.** The latch is checked once per pair (text chunk, chord, click) and before a drag's down; a down that went out is always followed by its up. Mutation: checking again before each up failed all 3 mid-gesture tests (chord, typing, drag).
- **Script pin** (`scripts/test/desktop-helper-readonly.test.ts`): the forbidden input APIs are now allowed in only `Actions/Control/Input.swift`. It is test-only and sound.

**Regressions:** none found. One LOW, not checked on a device: a full-screen transparent overlay on screen would make every click `covered`. That fails closed (the click is refused), so it costs availability, not safety.

**Gate:** `swift test` 49/0. Touched TS tests 71 pass / 0 fail. `bun run typecheck` clean; `bun run lint` clean. After every mutation was reverted, `git status` was clean.
