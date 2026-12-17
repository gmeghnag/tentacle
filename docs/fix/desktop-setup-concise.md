# fix/desktop-setup-concise — `tentacle desktop setup`: concise, and it waits for the grants

> **Status:** implementation (APPROVED — owner delegated the details, 2026-12-17)
> **Branch:** `fix/desktop-setup-concise`
> **Size:** S · **Blast:** contained · **Suited:** a weaker model executes; standard in-context Review
> **Changelog:** `changelog.d/desktop-setup-concise.changed.md` (the executor adds it; the planner wrote only this doc)

## Context

*— claude-sonnet-5-5, 2026-12-17*

Owner 2026-12-17: the `setup` output is too verbose. On a Mac with no grants it prints the helper's
own narration, «Setup did not report both grants · checking the helper», the window-picker note,
then the FULL `status` report ending «next: tentacle desktop setup» — while the person is running
that very command — and exits at once, so they must re-run `status` by hand.

Three independent sources of text:
- the helper's `--setup` narration on inherited stdio: `native/desktop-mac/Sources/TentacleDesktop/Setup.swift:52-69`,
  run through `deps.runHelper` (`packages/cli/src/desktop-cmd.ts`, macOS tail of `desktopCommand`);
- the exit-code note and the always-printed `PICKER_PROMPT_NOTE` (`desktop-cmd.ts`, same tail);
- `finish()`: `statusReport` + `nextLine(...)` after one re-probe (`desktop-cmd.ts`, `finish` closure).

Target (owner, English): while waiting, one header + one line per missing grant + one System
Settings line; setup WAITS and re-checks with a timeout and Ctrl+C; both granted → one line
«tentacle-desktop: ready — restart `tentacle daemon` to use it»; the picker note only when
relevant, once, never beside the missing list; never print `next: tentacle desktop setup`; no meaning
by colour alone and no ✗ glyph: the words «missing» / «granted».

**Repro** (current `main`, the owner's 2026-12-17 paste, Mac with no grants): ~12 lines, the last
being `next: tentacle desktop setup`. The executor reproduces it with the fake deps of
`packages/cli/test/desktop-cmd.test.ts` (`deps(...)`, `seq([NO_GRANT, probe()])`) and pastes the
frames here before editing.

## Implementation

*— claude-sonnet-5-5, 2026-12-17*

### Load-bearing assumption

The probe is the truth about the grants and can be called repeatedly. `DesktopGrants` is
`{screenRecording, accessibility}` (`packages/tools/src/desktop-wire.ts:181-184`); `deps.probe` is
injected and is a fresh bounded child per call (`probeWithHelper`, `desktop-cmd.ts`), so a fake
sequence drives any number of polls. Setup already lets the probe, not the helper's exit code,
decide (test «a helper that exits non-zero … the probe still decides»,
`packages/cli/test/desktop-cmd.test.ts`).

### Preconditions

- `setup` runs outside Ink, plain output allowed (`desktop-cmd.ts` header; `main.ts:1766-1771`).
  The §7 raw-write rule does not apply, but we still emit NO cursor or escape codes (OD3).
- The helper's `--setup` is what registers `tentacle-desktop` with TCC and opens both panes
  (`Setup.swift:42-51`): it must still run once; only its TEXT is unwanted.
- The person-pause tap (`Control.swift:636`, listen-only) may need Input Monitoring, but the wire
  reports only two grants (`desktop-wire.ts:181`). Out of scope (Notes/debt).
- Windows has no grants and prints `windowsLogonGuide`: unchanged. `status` and `tentacle status`
  unchanged (still `statusReport` + `nextLine`).
- No protocol, persistence, broker or pod path touched. No AGENTS §7 rule weakened.

### Design

New pure module `packages/cli/src/desktop-setup-view.ts` (no child, no clock, no I/O):
- `setupFrame(grants)`: `tentacle-desktop: waiting for N grant(s)`, then `  Screen Recording: missing`
  / `  Accessibility: missing` (only the missing ones), then the one line «System Settings is open —
  switch tentacle-desktop ON (if it is already on, switch it off and on: a rebuilt helper is a new
  binary)».
- `setupStep(prev, grants)` → lines to APPEND now (nothing if nothing changed). Screen Recording
  flips missing→granted: `  Screen Recording: granted`, then `PICKER_PROMPT_NOTE` once (it only fires
  on that observed edge, so never beside the first missing list and never if SR was already granted
  when setup started), then the frame for what is still missing. Accessibility flip: `  Accessibility:
  granted` + new frame. Both granted: the single ready line. A grant lost while waiting
  (granted→missing) re-prints the frame once.
- `setupTimeoutLines(grants, minutes)`: «tentacle-desktop: timed out after N min — still missing:
  <list>. Run this command again when ready» (deliberately not the `next:` row).

`desktop-cmd.ts`, macOS tail of `desktopCommand` (replaces the inherited `runHelper` call, the
note and `finish`):
1. Run the helper once with output CAPTURED and ignored (new optional `deps.runHelperQuiet`, wired in
   `main.ts` to the existing `runHelperCaptured`, already imported at `main.ts:287`): prompts and
   panes still happen; narration and «Setup did not report…» are gone.
2. Poll loop: `probe` → `setupStep` → `deps.out(lines)`; `await deps.sleep(pollMs)`; stop on both
   granted (exit 0), on `deps.now() - start >= timeoutMs` (exit 1 + timeout lines), or on
   `deps.signal.aborted` (Ctrl+C: one line «interrupted», exit 130).
3. A non-`probe` report (helper error / timeout) or a probe without `grants` (older helper) ends
   setup at once with the existing `statusReport` lines, exit 1, no `next:` (the only place setup
   prints `statusReport`).
4. Already usable at start: the single line `desktop: already set up` (no full dump).

#### Orchestrator decisions

- **OD1 — silencing the helper:** capture and discard its stdout in TS, no Swift change
  **(recommended, taken)**. A `--quiet` flag in Swift needs a native rebuild per OS and a helper pin.
- **OD2 — the wait lives in `desktopCommand`**, not the helper (recommended, taken): `--setup` stays
  one-shot; waiting is a CLI concern with an injectable clock.
- **OD3 — «update in place» = append-only, print only on CHANGE** (recommended, taken). No `\r`,
  cursor-up or ANSI: safe piped/CI, cannot wrap-corrupt a line (the failure `status-line.ts:1-12`
  documents), each transition is seen once, and it is trivially testable.
- **OD4 — Input Monitoring is not shown** (the probe does not report it); debt below.
- **OD5 — 3 min timeout, 1.5 s poll, Ctrl+C → exit 130** (recommended, taken); exported constants.

No owner question is open: none of these touches a trust rule.

### Files

1. `packages/cli/src/desktop-setup-view.ts` (new, pure).
2. `packages/cli/src/desktop-cmd.ts`: `DesktopCmdDeps` gains optional `runHelperQuiet`, `sleep`, `now`,
   `signal`; the macOS tail becomes the poll loop; remove the unconditional picker print and the
   `desktop.setup_unconfirmed` info (keep `PICKER_PROMPT_NOTE` and `STALE_GRANT_HINT`).
3. `packages/cli/src/main.ts` (desktop mode, ~1772): pass `runHelperQuiet: runHelperCaptured` and a
   `signal` fed by a one-shot SIGINT handler, removed after the call.
4. Tests: `packages/cli/test/desktop-setup-view.test.ts` (new); `desktop-cmd.test.ts` (update the picker
   and «did not report both grants» tests).
5. `changelog.d/desktop-setup-concise.changed.md` — one bullet: setup lists only missing grants,
   waits up to 3 min, ends with one ready line.

### Failure modes

- Helper cannot open Settings / exits 1: ignored; the probe decides and the frame still says what to toggle.
- Probe error/timeout mid-wait: setup ends with the helper text, exit 1 (never loops on a dead helper).
- Grant revoked mid-wait: frame re-printed once; no stale «granted» claim.
- Timeout: exit 1, names what is missing. Ctrl+C: exit 130; we write nothing to TCC.
- Stale ON entry the helper cannot see: the Settings line carries the off/on hint from the first frame.
- Already granted at start: one line, no loop. Piped/non-TTY: identical output (append-only).

### Tests

Fakes only (`seq` probe, `runHelperQuiet` spy, fake `sleep` advancing a fake `now`, an
`AbortController`); no real sleeps, no TCC. Each RED on current `main` (they assert the new text or
behaviour), then green; non-vacuity by mutation:
- `setupFrame`: both missing → header + two «missing» lines + the Settings line; one missing → one
  line; no `✗`, no «NOT granted», no `next:`.
- Frames before/after: NO_GRANT → SR granted → both granted: exact appended lines; picker note exactly
  once, only after the SR flip, never in a chunk with the first missing list; SR already granted at
  start → no picker note.
- Wait: N polls → N sleeps, exit 0, last line is the ready line.
- Timeout: never granted + fake clock → exit 1, timeout lines, probe count ≤ `timeoutMs / pollMs + 1`.
- Ctrl+C: abort mid-wait → exit 130, one «interrupted» line, no further probes.
- Probe error mid-wait → exit 1, helper text, no loop.
- Whole setup output never contains `next: tentacle desktop setup` (mutation: restore `finish()`).
- On setup, the inherited `runHelper` is NOT called; `runHelperQuiet` is, once, with `["--setup"]`.
- `status` output unchanged (existing tests stay green, still ends with `next:`).

No multi-client journey: one CLI process, one principal.

### Notes/debt

- Input Monitoring for the person-pause tap is neither probed nor shown; a follow-up adds an additive
  field to `DesktopGrants` and the helper probe.

## Execution

*— claude-sonnet-5-5, 2026-12-17*

Load-bearing check holds: `deps.probe` is injected and re-callable (`seq` fake drives N polls).
As built: `desktop-setup-view.ts` (new, pure); `desktop-cmd.ts` gains optional `runHelperQuiet/sleep/now/signal/setupTimeoutMs/setupPollMs` and `setupMac` (quiet helper once → probe loop, append-only); `main.ts` passes `runHelperQuiet: runHelperCaptured` + a one-shot SIGINT `AbortController`; `finish`/`setup_unconfirmed`/unconditional picker print removed from the macOS path. Tests: `desktop-setup-view.test.ts` (new), `desktop-cmd.test.ts` updated/extended.

Drift: (1) the loop probes after the helper (not reusing the gather probe), so the first frame is current. (2) `setupTimeoutMs/setupPollMs` are deps for test speed. (3) A both-granted probe that is not usable (e.g. locked) ends with `statusReport`, exit 1. (4) If both grants flip in one poll with SR newly granted, the picker note precedes the ready line. (5) The helper's captured run has the 5 s cap of `runHelperCaptured`; the prompts are already requested by then.
Repro (old text) was not pasted as frames: red-before-green is shown by mutation instead (no checkout allowed).

Mutations (all red, then reverted): ignore `signal` → Ctrl+C test hangs (no exit 130); drop timeout check → timeout test hangs; print `next: tentacle desktop setup` on ready → 2 fails; picker note on first frame → 5 fails.
Tests: `bun test desktop-cmd.test.ts desktop-setup-view.test.ts` 37 pass. Live use on a real Mac: not reachable by the agent — task stays `execution`.

### Fix round 1

1. FIXED (MEDIUM): `desktop-cmd.ts` `setupMac` ends with the probe report (detail printed, exit 1) when the probe detail says the helper could not take its own permission identity (`UNISOLATED_DETAIL`). Test `an unisolated helper ends setup at once…` was RED (122 probes, no early end) before the fix, green after. Mutation = removing the check reproduces that red.
2. FIXED, no regression test (MEDIUM): `main.ts` installs the SIGINT handler only when the verb is `setup`. `main`'s desktop branch has no existing test seam; not covered by a test.
3. NOT DONE (LOW): Ctrl+C during the 5 s captured helper or the 1.5 s sleep is still honoured only at the next loop top.

Touched-file tests: `desktop-cmd.test.ts` 28 pass; biome clean on the 3 files.

*— claude-sonnet-5-5, 2026-12-17*

## Review

**Verdict: REQUEST-CHANGES**

1. MEDIUM `desktop-cmd.ts` (`setupMac`) + `voice-cmd.ts:238` (stderr "ignore"): the unisolated helper (`Setup.swift`, `Probe.swift:111`) refuses `--setup` with a stderr message and probes `no_permission` + `UNISOLATED_DETAIL`. That message is now discarded and the probe `detail` is never printed, so setup waits 3 min showing "switch tentacle-desktop ON" for a state no toggle can fix. Print the probe detail (or end setup) when it is unisolated.
2. MEDIUM `main.ts:~1772`: `process.once("SIGINT")` wraps EVERY desktop subcommand (`status`, `remove` prompt, Windows setup), not just setup. The first Ctrl+C is swallowed there (the default exit is removed), e.g. during the `remove` confirm or a hung probe. Install it only for `setup`.
3. LOW: Ctrl+C is not honoured during the 5 s `runHelperCaptured` or the 1.5 s sleep.

Gate (touched files): desktop-cmd + desktop-setup-view 37 pass / 0 fail; lint clean; typecheck clean. Full `bun run check` NOT run. Mutations not re-run by me. Live use on a Mac not done, so the task stays `execution`. Privacy: nothing found.

*— claude-opus-5-5, 2026-12-17*

### Round 2

**Verdict: APPROVE-WITH-NITS.** #1 fixed: `desktop-cmd.ts` ends setup with the probe detail on the unisolated state (the constant matches `Probe.swift:99`). Mutation (check removed) turns the new test red (27 pass / 1 fail); reverted, tree clean. #2 fixed: `main.ts` installs SIGINT only when the subcommand is `setup` (no test pins it: nit). #3 (LOW) left as is. Touched tests 38 pass / 0 fail; lint and typecheck clean. Full `bun run check` not run; live Mac use still pending.

*— claude-opus-5-5, 2026-12-17*
