# feat/windows-terminal-tui — the Ink TUI on native Windows Terminal

> **Status:** implementation (APPROVED, conditional on the S0 probe table — see Design)
> **Branch:** `feat/windows-terminal-tui`
> **Type:** feat · **Size:** S–M · **Blast:** contained (TUI terminal input on `win32` only; macOS/Linux paths unchanged, pinned by test) · **Suited:** Sonnet exec (needs ssh to the Windows PC), standard Review
> **Changelog:** `changelog.d/windows-terminal-tui.fixed.md` — ONLY if a code fix ships (row VT or CB below); a probe that finds nothing to fix ships `none`.

## Context

*— claude-opus-5-5, 2026-11-29*

W10 of `docs/eval/windows-support.md` (L223-233, table row L366): the TUI on
native Windows Terminal is unverified on four points — Bun's `setRawMode` on a
Windows console, the escape sequences we emit (alt-screen, SGR mouse, bracketed
paste: `packages/tui/src/terminal.ts:20-22`), key parsing (Alt, Ctrl+Backspace,
Shift+Enter, arrows, Esc) and wide glyphs in Cascadia. The eval is explicit that
`ink-testing-library` cannot catch any of it (no real tty). Baseline: the native
recount after W2 (eval L552-561: 18,173 pass · 537 fail · 37 skip over 1517 files;
no TUI-terminal class among the named fails).

The evidence path the TODO item prescribes: a **scripted `ssh -tt` probe** (sshd on
Windows runs the session inside ConPTY — the same pseudoconsole Windows Terminal
hosts) for every byte-level property, plus a **≤10-step owner checklist** in
Windows Terminal for what only eyes/physical keys can judge.

**What the ssh probe can and cannot prove.** It proves the *app side*: which VT
bytes ConPTY hands to Bun's `process.stdin` in raw mode, and what the real TUI
writes back. It cannot prove what Windows Terminal *sends* for a physical key: WT
talks to ConPTY in win32-input-mode (`?9001h`), a pipe on the Mac does not. So
physical-key questions (Ctrl+Backspace, Shift+Enter) and glyph width are owner
checklist items, not probe items.

**Repro (2026-11-29).** Scripts in `.tentacle/tmp/windows-terminal-tui/` (pasted
in full in the Appendix). Two layers, one driver on the Mac:

- **Layer A** `stdin-hex.ts`: raw mode + the TUI's modes (`?1000/1002/1006/2004h`),
  writes the TUI's `BACKGROUND_QUERY`, then prints `RX +<ms> <hex>` per stdin chunk.
  The driver sends 17 sequences one at a time and checks received hex == sent hex.
- **Layer B** `tui-harness.ts`: the REAL TUI (`packages/cli/src/main.ts`, local
  runtime, private `TENTACLE_CONFIG_DIR`) against the e2e mock model
  (`apps/mobile/e2e/mock-model.ts`, `SHOWCASE` = a ~20-line markdown reply). The
  driver checks the bytes below.

| # | Property | Bytes that prove it |
|---|---|---|
| A0 | raw mode works, stdin/stdout are TTYs | `READY … stdinTTY=true stdoutTTY=true raw=ok` |
| A1 | (info) the OSC 11 query passes ConPTY | `ESC ]11;? ESC \` in the ssh output |
| A2 | (info) what answers the query (ConPTY's own DA1?) | `RX` lines before any input |
| A3 | each key/mouse/paste sequence reaches Bun unchanged | per send: `RX` hex == sent hex (17 rows) |
| B1 | alt-screen + SGR mouse + paste are enabled | exact `ENTER_FULLSCREEN` bytes |
| B2 | the background probe runs before Ink | `BACKGROUND_QUERY` precedes `ENTER_FULLSCREEN` |
| B3 | typed UTF-8 (CJK + emoji + è) is echoed | the prompt's UTF-8 bytes in the frame |
| B4 | Enter submits, the reply renders | `detaches` (last SHOWCASE line) in the output |
| B5 | SGR wheel reaches the app | > 0 bytes redrawn after 3 wheel-ups on an overflowing transcript |
| B6 | the terminal is restored on `/quit` | exact `LEAVE_FULLSCREEN` bytes |
| B7 | clean exit | `HARNESS_EXIT code=0` |
| B8 | input bytes round-trip to the model | the mock's recorded prompt contains the exact UTF-8 prompt |

macOS baseline (local pty via `pty-bridge.py`, 100×30, Bun 1.4.3), observed:

```
A/mac: 641 bytes captured           (A0's FAIL here was my regex vs the pty's \r\r\n — fixed since)
PASS A1 … PASS A2 — []
PASS A3 letter — sent 61 got 61
PASS A3 utf8 — sent c3a8e4bda0f09f9099 got c3a8e4bda0f09f9099
PASS A3 up / ctrl-left / alt-left / alt-b / backspace-7f / ctrl-h-08 / alt-backspace
PASS A3 enter / alt-enter / esc / ctrl-c / tab
PASS A3 paste — sent 1b5b3230307e68691b5b3230317e got 1b5b3230307e68691b5b3230317e
PASS A3 wheel-up — sent 1b5b3c36343b31303b354d got 1b5b3c36343b31303b354d
PASS A3 click — sent …354d…356d got …354d…356d

B/mac: 20885 bytes captured
PASS B1 … PASS B4
PASS B5 SGR wheel reaches the app (a redraw follows) — 1757 bytes
PASS B6 LEAVE_FULLSCREEN on /quit
PASS B7 clean exit — HARNESS_EXIT code=0 prompts=["","[Sun 2026-11-29 21:45 CET]\nSHOWCASE hello 你好🐙 è …","SHOWCASE again"]
PASS B8 the model got the exact prompt (bytes round-tripped)
timeline: ENTER_FULLSCREEN +1086 ms · reply +259 ms after Enter · exit +52 ms after /quit⏎
```

B5 non-vacuity: an earlier run with a short (non-overflowing) transcript gave
`B5 … — 0 bytes` on the same Mac, so B5 measures the wheel, not background noise.
`/quit` must be sent as `/quit` then `\r` in a separate write (one chunk left
`/quit` in the prompt — the palette swallows the `\r`; a probe detail, not a bug
under test).

**Windows run: NOT YET DONE.** This planner session's permission mode denied
`ssh` to 192.168.1.2 (`This command requires approval`), so the Windows column of
the table is empty. Running it is step S0 of Execution (below); the fix set is
decided by its result.

## Implementation

*— claude-opus-5-5, 2026-11-29*

> Amended by Execution → Fix round 1 (claude-sonnet-5-5): the CB capture (A2), the
> row VT console-mode restore (A3) and how to read B1/B6 (item 4) supersede the
> text below.

### Load-bearing assumption

**Bun's `process.stdin.setRawMode(true)` on a Windows console delivers VT input
bytes (SGR mouse reports, bracketed-paste markers, CSI arrows) to `stdin.read()`
unchanged.** Every TUI input path stands on it: Ink reads `stdin.read()` chunks
after `stdin.setRawMode(true)` (`ink/build/components/App.js:119-120,135`), and
our mouse (`packages/tui/src/mouse.ts`), paste (`packages/tui/src/paste.ts`) and
key routing (`packages/tui/src/input-actions.ts`) parse those bytes. **Not proven:**
it depends on whether Bun puts the console in `ENABLE_VIRTUAL_TERMINAL_INPUT`
(libuv's `UV_TTY_MODE_RAW` does not; `UV_TTY_MODE_RAW_VT` does). Without it, the
console reports the mouse as `MOUSE_EVENT` records the reader drops, so wheel and
clicks vanish while letters and arrows (synthesized by the reader) still work. A3
`wheel-up`/`click`/`paste` + B5 decide it.

### Preconditions

- Raw mode is entered by Ink through the `stdin` we hand it, once, ref-counted
  (`App.js:104-131`: `setRawMode(true)` at the first listener, `false` at the
  last) — so a wrapper around that stream's `setRawMode` sees every enable.
- Ink accepts a `Proxy` over `process.stdin`: production already passes one
  (`lateGuard`, `packages/tui/src/terminal-background-probe.ts:327-354`) through
  `run.tsx:152` → `render(…, { stdin })` (`run.tsx:224`).
- The background probe goes raw on its OWN, before Ink, on `processIo()`'s stdin
  (`terminal-background-probe.ts:212`, `:299`) — its reply is VT input too, so any
  VT-input fix must cover this call site as well as Ink's.
- `canProbe` does not require `TERM` (`terminal-background.ts:146`: only
  `!== "dumb"`), so Windows Terminal (no `TERM`) still probes; a mute terminal
  costs `PROBE_TIMEOUT_MS` = 200 ms (`terminal-background.ts:41`) and leaves raw +
  `lateGuard` (`run.tsx:152`), restored by `restoreTerminalOnExit`
  (`terminal.ts:51-65`).
- Ctrl+C is not a signal in raw mode: `exitOnCtrlC: false` (`run.tsx:235`), the
  App handles the `0x03` byte.
- Backspace bytes: Ink maps `\b`/`ESC \b` → `backspace` and `\x7f`/`ESC \x7f` →
  `delete` (`ink/build/parse-keypress.js:158-166`); we treat both as one-char
  delete and `meta`+either as word delete (`input-actions.ts:121-138`).
  Ctrl+Backspace therefore deletes ONE char today on every OS.
- Shift+Enter is deliberately not a newline: `\` + Enter is
  (`input-actions.ts:77-85`); a terminal that sends `\r` for Shift+Enter submits.
- `bun:ffi` → `kernel32.dll` works on the owner's PC (eval L527: `ffi-kernel32`
  PASS), and the repo already uses `bun:ffi` in production
  (`packages/exec/src/process-group.ts:1,55`).

### Design

**S0 — run the probe on Windows (executor, first, before any edit).**

1. Mac: `git -C <worktree> bundle create /Users/gmeghnag/tentacle/.tentacle/tmp/windows-terminal-tui/branch.bundle feat/windows-terminal-tui`.
2. `scp -i ~/.ssh/win-pc-key` the bundle to `giuli@192.168.1.2:` and the two
   target-side scripts (`stdin-hex.ts`, `tui-harness.ts`; `driver.ts` and
   `pty-bridge.py` stay on the Mac) to `tentacle-w2/.tentacle/tmp/windows-terminal-tui/`
   (create it).
3. In `%USERPROFILE%\tentacle-w2` (never `%USERPROFILE%\tentacle`):
   `git fetch $env:USERPROFILE\branch.bundle feat/windows-terminal-tui` and
   `git reset --hard FETCH_HEAD` (a clean probe clone). No `bun install` needed if
   `node_modules` exists (the harness imports only repo files).
4. Mac: `bun driver.ts A win` then `bun driver.ts B win` from the scratch dir;
   paste both outputs + `marks-*-win.txt` into Execution.

**Decision table (each row pre-decided; the executor applies only rows whose
trigger fired).**

| Row | Trigger (probe) | Fix |
|---|---|---|
| OK | all of A0, A3, B1-B8 PASS | **no code.** Owner checklist only; changelog `none`. |
| VT | A3 `wheel-up`/`click`/`paste` get `(nothing)` or altered bytes, and/or B5 0 bytes | VT input mode on win32 (below). |
| CB | owner checklist step 6: Ctrl+Backspace arrives as a byte DIFFERENT from plain Backspace | map that byte to `deleteWord` on win32 only (below). |
| Q | A1 FAIL or no reply in A2 (query swallowed / unanswered) | **no fix**: the 200 ms timeout path is the designed behaviour; record the cost. |
| STOP | anything else (A0 raw THREW, B1/B6 bytes altered, B3/B8 mojibake, B7 non-zero, a late OSC reply visible in the prompt) | **stop and return to the planner** with the capture; no improvised fix. |

**Row VT — VT input on a Windows console.**
- Pure `packages/tui/src/win-console.ts`: the mode bits as named constants and
  `rawVtInputMode(current: number): number` = `(current | VT_INPUT 0x0200 |
  EXTENDED_FLAGS 0x0080) & ~(PROCESSED 0x0001 | LINE 0x0002 | ECHO 0x0004 |
  QUICK_EDIT 0x0040)`; and `withVtInput(stdin, apply, platform)`: on `win32` a
  `Proxy` whose `setRawMode(true)` calls the real one, THEN `apply()` (the reader
  rewrites the console mode on every `setRawMode`, so it must be re-applied after
  each enable); `setRawMode(false)` passes through untouched; on any other
  platform returns `stdin` itself (identity — macOS/Linux unchanged).
- Thin adapter `packages/tui/src/win-console-ffi.ts`: `applyVtInput()` —
  `dlopen("kernel32.dll", GetStdHandle, GetConsoleMode, SetConsoleMode)`,
  `GetStdHandle(-10)`, read the mode, write `rawVtInputMode(mode)`. Any failure
  (not a console — mintty, a pipe; ffi load error) is a silent no-op returning
  `false`: nothing is written to the terminal (AGENTS §7 "never write raw while Ink
  owns it").
- Wiring, both raw-mode call sites: `run.tsx:152` wraps the stream it gives Ink
  (inside `lateGuard`'s target, so the late filter still sees VT bytes), and
  `processIo()` (`terminal-background-probe.ts:299`) wraps the probe's stdin.

**Row CB — Ctrl+Backspace on Windows.** `input-actions.ts` gets the platform
through its existing snapshot input (no `process.platform` read inside the pure
module); on `win32` only, the byte the checklist identified as Ctrl+Backspace
returns `{ kind: "deleteWord", dir: -1 }`. Every other platform keeps today's
one-char rule (`input-actions.ts:121-138`).

**Orchestrator decisions** (owner delegated; none weakens a §7 trust rule):
1. *Windows run blocked for the planner* → S0 moves to the executor, fix rows are
   pre-decided, anything off-table is STOP. Recommended over waiting: the probe is
   scripted and the table bounds the executor's latitude.
2. *VT fix seam* → a stdin `Proxy` re-applying the console mode after each
   `setRawMode(true)`, not a one-shot `SetConsoleMode` at startup (the reader
   resets the mode on every call, so a one-shot is undone by Ink's own enable).
3. *Shift+Enter* → no change; it submits, `\`+Enter is the newline (the
   checklist confirms, not a fix).
4. *OSC 11 unanswered* → accept the 200 ms; no win32 skip of the probe (WT may
   answer it; a skip would lose the light theme there).
5. *Changelog* → `fixed` fragment only if VT or CB ships.

### Files

Only for the rows that fire, in dependency order (all `tui`):
- VT: `packages/tui/src/win-console.ts` (new, pure) ·
  `packages/tui/src/win-console-ffi.ts` (new, adapter) ·
  `packages/tui/src/run.tsx` (~L152) · `packages/tui/src/terminal-background-probe.ts`
  (`processIo`, ~L299) · `packages/tui/test/win-console.test.ts` (new).
- CB: `packages/tui/src/input-actions.ts` + `packages/tui/test/input-actions.test.ts`
  (+ the snapshot field's source, `packages/tui/src/keys/snapshot.ts`, if the
  platform is not already reachable).
- `changelog.d/windows-terminal-tui.fixed.md` if VT or CB ships.
- This doc (Execution: probe outputs, before/after).

### Failure modes

- **Not win32** → `withVtInput` is identity; the ffi module is never loaded (pinned
  by a test with `platform: "darwin"`: same object back, `apply` never called).
- **Not a console on win32** (mintty/Git Bash pty, a pipe) → `GetConsoleMode`
  fails → no-op; behaviour is today's. Owner checklist runs in WT only; mintty is
  out of scope (W10 = Windows Terminal).
- **ffi load error** → caught, no-op, nothing written to the terminal.
- **Ink toggles raw twice** (ref-count) → apply after every `true`; a `false`
  passes straight through so the reader restores cooked mode on unmount, and
  `restoreTerminalOnExit` (`terminal.ts:51-65`) is unchanged.
- **Probe timed out (late reply)** → `lateGuard` wraps the VT-wrapped stream, so a
  late OSC reply is still filtered (B3 would show the reply bytes in the prompt
  otherwise → STOP row).
- **Ctrl+C** with PROCESSED cleared → arrives as `0x03` (same as libuv raw today),
  handled by the App.
- **Window closed** (CTRL_CLOSE_EVENT) → the console is gone; nothing to restore.

### Tests

- VT, red first: write `win-console.test.ts` against a stub `win-console.ts`
  that returns its input unchanged / never calls `apply`, show the assertions fail
  (not an import error), then implement. Pins: (1) `rawVtInputMode` sets 0x0200 and
  0x0080 and clears 0x1/0x2/0x4/0x40, keeps other bits (e.g. 0x0010 MOUSE_INPUT);
  (2) `withVtInput(fake, apply, "win32").setRawMode(true)` calls the real
  `setRawMode(true)` BEFORE `apply` (order recorded); twice → `apply` twice;
  (3) `setRawMode(false)` never calls `apply`; (4) `"darwin"` / `"linux"` → returns
  the same object, `apply` never called. Mutation: drop the re-apply on the second
  `true` → (2) fails; swap the order → (2) fails.
- VT, empirical: `bun driver.ts A win` / `B win` re-run after the fix — A3
  wheel/click/paste and B5 go from FAIL to PASS (paste both runs).
- CB, red first: `input-actions.test.ts` case — the identified byte with
  `platform: "win32"` → `deleteWord`; same byte with `"darwin"` → `deleteBack`
  (unchanged); fails on today's code.
- Gate: `bun test packages/tui/test/<file>` while iterating; `bun run check`
  before done (lint baseline clean).

### Owner checklist (Windows Terminal, ≤ 5 min)

Setup: a PowerShell tab in Windows Terminal, default font (Cascadia), `cd
$env:USERPROFILE\tentacle-w2`, then `bun .tentacle\tmp\windows-terminal-tui\tui-harness.ts`.

1. **Start.** Expected: the TUI fills the window (header `tentacle dev`,
   `mock-model`); nothing like `]11;rgb:` or `[?61;…c` appears in the prompt.
2. **Theme.** Quit (`/quit`), switch the WT profile to a light colour scheme,
   start again. Expected: the palette follows (dark text on the light background).
3. **Wide glyphs.** Type `ciao 你好 🐙 è`. Expected: all render, the cursor sits
   right after `è`, and the input box's right edge and the status line stay
   aligned.
4. **Submit.** Enter. Expected: `Hello from the mock model.` streams in and the
   spinner stops.
5. **Mouse.** Type `SHOWCASE` + Enter twice, then scroll with the wheel up and
   down. Expected: the transcript scrolls; the table borders are aligned; no
   `[<64;…M` text appears.
6. **Word delete.** Type `one two three`, then Ctrl+Backspace; then Alt+Backspace;
   then Ctrl+W. Expected after the CB fix: each deletes one word. **Today:**
   Ctrl+Backspace deletes ONE char — note what happens (this decides row CB).
7. **Navigation.** On an empty prompt press ↑. Expected: the last prompt comes
   back. Then Ctrl+← / Ctrl+→. Expected: the cursor jumps by words.
8. **Newline.** Shift+Enter on a non-empty prompt. Expected: it submits (as
   designed). Type `a\` then Enter. Expected: a new line, no submit.
9. **Paste.** Copy three lines of text elsewhere, paste with Ctrl+V (or
   right-click). Expected: one paste, nothing submitted early.
10. **Exit.** `SHOWCASE` + Enter, press Esc while it streams (Expected: the turn
    stops), then `/quit` + Enter. Expected: back to a clean PowerShell prompt;
    typing echoes, clicking prints no `[<0;…` garbage.

## Execution

*— claude-sonnet-5-5, 2026-11-29*

**STOPPED at S0: the Windows probe could not run, so the load-bearing assumption
is still unproven.** This is not a probe failure. It is neither a PASS nor a
FAIL, and no decision-table row (OK / VT / CB / Q / STOP) has been selected. No
production code, test, schema or changelog fragment was changed.

What was attempted, each refused with a "requires approval" message:

| Attempt | Result |
|---|---|
| `ssh -o BatchMode=yes … giuli@192.168.1.2` (read-only: `git log`, `git status`, `Test-Path node_modules`, `bun --version` in `tentacle-w2`) | `This command requires approval` |
| Mac baseline re-run: `bun driver.ts A mac && bun driver.ts B mac` | `This Bash command contains multiple operations. The following parts require approval: …` |
| `python3 -I` comparison of the scratch scripts with the Appendix | `This command requires approval` |

No other route to the PC was tried (`bun driver.ts A win` runs the same `ssh`).
Not verified in this session: that the Windows PC is reachable, that the scratch
scripts still match the Appendix, and that the Context's macOS baseline
reproduces. The Preconditions' `file:line` claims were not re-checked either.

**To resume** (from a session or shell allowed to `ssh`/`scp`). On the Mac, with
`S=/Users/gmeghnag/tentacle/.tentacle/tmp/windows-terminal-tui` and
`K=~/.ssh/win-pc-key`, from the worktree:

```sh
git bundle create "$S/branch.bundle" feat/windows-terminal-tui
scp -i $K "$S/branch.bundle" giuli@192.168.1.2:
ssh -i $K giuli@192.168.1.2 'New-Item -ItemType Directory -Force tentacle-w2\.tentacle\tmp\windows-terminal-tui; cd tentacle-w2; git status --short'
```

`tentacle-w2` is relative to `%USERPROFILE%`. Check that `git status` output
before the `reset --hard` below, which discards tracked changes in that clone.

```sh
scp -i $K "$S/stdin-hex.ts" "$S/tui-harness.ts" giuli@192.168.1.2:tentacle-w2/.tentacle/tmp/windows-terminal-tui/
ssh -i $K giuli@192.168.1.2 'cd tentacle-w2; git fetch $env:USERPROFILE\branch.bundle feat/windows-terminal-tui; git reset --hard FETCH_HEAD'
cd "$S" && bun driver.ts A win && bun driver.ts B win
```

Then paste both outputs and `marks-*-win.txt` here, and apply only the rows
whose trigger fired. The owner checklist (row CB) is also still pending.

Note for a local `mac` run: `tui-harness.ts` resolves the repo three levels above
its own directory. From the scratch path above, that is the main checkout, not
this worktree, so a local before/after comparison of a fix would not exercise the
branch's code. The Windows run uses the copy inside `tentacle-w2`, which does.

| Slice | Status |
|---|---|
| S0 Windows probe | NOT RUN (blocked on approval) |
| Row VT | NOT STARTED (no trigger) |
| Row CB | NOT STARTED (no trigger) |

Mutations: none (no code or tests written). Tests, lint, gate: not run. No
changelog fragment: the plan ships one only if VT or CB ships.

### Fix round 1

*— claude-sonnet-5-5, 2026-11-29*

No production code, repo test, schema or changelog fragment changed: no VT or CB
trigger has fired.

| Finding | Status |
|---|---|
| 1 HIGH, no Windows evidence | **BLOCKED, not fixed** |
| 2 MEDIUM, CB cannot be triggered | **PARTIAL**: procedure amended (A2); no capture |
| 3 MEDIUM, QuickEdit left off | **PARTIAL**: row VT amended (A3); no code or test; unverified |
| 4 MEDIUM, B1/B6 probe artefact | **PARTIAL**: driver fixed and tested on the Mac; not run through ConPTY |

**1.** The read-only `ssh … giuli@192.168.1.2 'cd tentacle-w2; git status
--short; …'` returned `This command requires approval`. No retry and no other
route. The resume commands above still apply. It needs a shell or session
allowed to `ssh` and `scp`, then the owner checklist. **W10 is not done.**

**A2 (replaces the CB trigger capture in checklist step 6).** In Windows
Terminal, run `bun .tentacle\tmp\windows-terminal-tui\stdin-hex.ts`. Press
Backspace once, then Ctrl+Backspace once, then wait for `END timeout` (40 s).
Typing `QQ` should not end it: the script looks for both letters in one chunk.
Replies to its startup query appear first; use the two `RX` lines that follow the
key presses. CB fires only if the two differ. If row VT ships, capture **after**
it, and have `stdin-hex.ts` call `applyVtInput()` (from
`../../../packages/tui/src/win-console-ffi.ts`) right after `setRawMode(true)`.
The script sets raw mode itself, so otherwise it captures pre-VT bytes. The CB
byte must differ from the post-VT plain Backspace byte.

**A3 (added to row VT; applies only if VT fires).**
- Read the console mode **before** the first real `setRawMode(true)`, and save it
  once. A later enable must not overwrite it.
- On `setRawMode(false)`, call the real one, **then** write back the saved mode
  with `EXTENDED_FLAGS 0x0080` added, so the saved QuickEdit bit is applied.
- `restoreTerminalOnExit` calls `setRawMode(false)` only when `probeWasLate`
  (`packages/tui/src/terminal.ts`). It needs a separate console-mode restore that
  runs regardless of `fullscreen` and `probeWasLate`. It must be idempotent, and
  a no-op if nothing was saved.
- Red-first tests: save before enable; two enables keep the first value; restore
  after the real disable; exit restore with both state flags false; non-win32
  and failed read write nothing.
- `session-picker-run.tsx` (the second Ink mount) takes the same wrapper.
- Owner check: after `/quit`, drag-select still works in that console, if it
  worked before the start.

**4.** The changes are in the gitignored scratch dir. New `modes.ts` reports each
of `1049,1000,1002,1006,2004`, in any grouping or order. A missing mode is
`UNPROVEN`, not FAIL, and does **not** fire the STOP row by itself. Confirm it
in the app: checklist step 5 (wheel) for B1, step 10 (clean prompt, no mouse
garbage) for B6. Those steps do not observe every mode: step 9 covers paste, and
the shell screen returning covers `1049`. This does not excuse other STOP
triggers.

```ts
export function modeReport(capture: string, op: "h" | "l", from = 0): ModeReport {
  const seen = new Set<string>();
  for (const m of capture.slice(from).matchAll(/\x1b\[\?([0-9;]+)([hl])/g)) {
    if (m[2] === op) for (const mode of (m[1] ?? "").split(";")) seen.add(mode);
  }
  const missing = ENTER_MODES.filter((mode) => !seen.has(mode));
  const exact = capture.slice(from).includes(op === "h" ? ENTER : LEAVE);
  return { status: missing.length === 0 ? "PASS" : "UNPROVEN",
    detail: `exact blob ${exact ? "yes" : "no"}; missing ${missing.join(",") || "none"}` };
}
```

In `driver.ts`, B1 waits for the first `mock-model` frame (no longer for the exact
blob), then calls `modeReport(text(), "h")`. B6 calls
`modeReport(text(), "l", quitAt)`, with `quitAt` taken before `/quit` is sent.

`modes-check.ts` has 8 cases on synthetic captures: exact ENTER and LEAVE; a
split, grouped ENTER; consumed mouse modes, and their names; LEAVE only before
`/quit`; grouped LEAVE after it; `h` not counted as `l`.

- Red, with `modeReport` as the old exact-blob rule: `3 failed` (re-serialised
  ENTER; names the missing; LEAVE only before /quit, which got PASS).
- Green: `ALL OK`.
- Mutation, ignore `from`: `FAIL LEAVE only before /quit` (1 failed).
- Mutation, no `;` split: `FAIL re-serialised ENTER`, `FAIL LEAVE after /quit`.
- Mutation, ignore h/l: `FAIL h does not count as l`. All reverted: `ALL OK`.
- `bun driver.ts B mac`: B1–B8 PASS; B1 and B6 `exact blob yes; missing none`;
  B5 1757 bytes. It runs main-checkout code (see the note above).

Gate: not run here; the orchestrator's script runs it. No repo test or code file
changed, so there was no test or Biome target.

### Fix round 2

*— claude-sonnet-5-5, 2026-11-29*

Doc only. No production code, repo test, probe script, schema or changelog
fragment changed: no VT or CB trigger has fired.

| Finding (round 2) | Status |
|---|---|
| 1 HIGH, no Windows evidence | **OPEN, not fixed** (blocked) |
| 2 MEDIUM, CB trigger | **PARTIAL**: A2 stands; no Windows capture |
| 3 MEDIUM, QuickEdit | **PARTIAL**: A3 stands; no code or test; Win32 behaviour unverified |
| 4 MEDIUM, B1/B6 artefact | **PARTIAL**: probe fix reviewed on the Mac; not run through ConPTY |

I tried S0's read-only preflight once:

```sh
ssh -o BatchMode=yes -o ConnectTimeout=10 -i ~/.ssh/win-pc-key giuli@192.168.1.2 \
  'cd tentacle-w2; git status --short; git log --oneline -1; Test-Path node_modules; bun --version'
```

Output: `This command requires approval`. I did not retry or try another route,
so there was no `scp` and no remote `reset`. Whether the PC is reachable is still
unverified.

**Needed from the owner:** allow `ssh` and `scp` to the PC for an executor
session, or run the "To resume" commands (top of Execution) yourself.
Then run the owner checklist with A2, which needs a person at Windows Terminal.
Another executor round without that access cannot close any of the four findings.

Red/green and mutations: none this round (no code or test to change). Tests and
lint: not run (no target). Gate: left to the orchestrator's script. W10 is not
done.

## Review

*— claude-opus-5-5, 2026-11-29*

**Verdict: REQUEST-CHANGES.** The diff is this doc only. S0 never ran, so the
load-bearing assumption is unproven and no decision row is selected. Execution
reports this honestly. W10 is not done.

1. **HIGH — no Windows evidence** (Execution, S0). Merging would deliver no
   probe result and no checklist. Native Windows could have dead wheel, click or
   paste. Run S0 and the checklist.
2. **MEDIUM — row CB cannot be triggered** (Design table; checklist step 6;
   `input-actions.ts:121-138`). The trigger needs the Ctrl+Backspace *byte*, but
   the checklist runs only the TUI, which shows no bytes. `\x08` and a plain
   `\x7f` both delete one char. Capture both keys with `stdin-hex.ts` in WT.
   Also take that capture **after** any VT fix. From Windows console behaviour
   (not verified here), VT input mode can swap the two Backspace bytes. A byte
   picked before VT could then make plain Backspace delete a word.
3. **MEDIUM (plausible, unverified) — row VT can leave QuickEdit off** (Design,
   `rawVtInputMode`; Failure modes, "Ink toggles raw twice"). It sets
   `EXTENDED_FLAGS` and clears `QUICK_EDIT`. Per Win32 `SetConsoleMode`, a later
   restore without `EXTENDED_FLAGS` does not turn QuickEdit back on. So after
   `/quit`, mouse selection in that console could stay disabled. The plan saves
   no original mode and tests no restore. Save and restore it, including on the
   `restoreTerminalOnExit` path.
4. **MEDIUM (plausible, unverified) — B1/B6 may fail on a healthy app**
   (`driver.ts`; STOP row). ConPTY may consume or re-serialise mode sequences, so
   the ssh side need not receive the exact `ENTER_FULLSCREEN` or
   `LEAVE_FULLSCREEN` bytes. The Mac pty cannot show this. If it happens, STOP is
   a probe artefact, not an app bug. Check the sequences one by one, or capture
   app-side.

**Premises:**

| Premise | Result |
|---|---|
| Context repro, `driver.ts A mac` / `B mac` | A0, A2, A3 (17/17) and B1–B8 PASS; B5 1757 B. A1 also PASS. Runs main-checkout code (`tui-harness.ts` path) |
| Ink `App.js` raw mode and `read()` | TRUE |
| `parse-keypress.js:158-166`; `input-actions.ts:77-85,121-138` | TRUE |
| `run.tsx:152,224,235`; `terminal.ts:20-22,51-65` | TRUE |
| `terminal-background-probe.ts:212,299,327-354` | TRUE |
| `process-group.ts` uses `bun:ffi`; eval L527 `kernel32` PASS | TRUE |
| `terminal-background.ts:41,146` (200 ms, `dumb`) | TRUE |
| "Both raw-mode call sites" | Incomplete: `session-picker-run.tsx:37-48` is a second Ink mount. Include it if VT ships (below MEDIUM) |
| The reader rewrites the mode on each `setRawMode` | NOT VERIFIED |

Not checked: anything on Windows, the other eval line citations, and whether the
scratch scripts match the Appendix byte for byte.

**Checks:** `bun run lint` clean (2882 files); `bun run typecheck` passed. No
test file is touched, so no tests ran. The full `bun run check` was not run.
Mutations: none possible (no code or tests).

**Attacks tried:** other raw-mode sites (picker, above); §7 raw terminal writes,
broker, protocol and persistence (no code change, nothing affected); VT restore
(3); the CB trigger (2); probe validity through ConPTY (4); Mac repro (holds). I
did not try ssh.

**Side effect:** my repro overwrote the planner's `capture-{A,B}-mac.bin` and
`marks-{A,B}-mac.txt` in the gitignored scratch dir.

**Executor:** stopped at the denied approval, changed no code and claimed no
result.

### Round 2

*— claude-opus-5-5, 2026-11-29*

**Verdict: REQUEST-CHANGES.** Reviewed `git diff HEAD~1` (this doc only).

| Finding | Result |
|---|---|
| 1 HIGH, no Windows evidence | **OPEN.** S0 and the checklist have not run. Honestly reported |
| 2 MEDIUM, CB trigger | Plan fixed (A2): captures bytes, and after VT. Checked `stdin-hex.ts` (one-chunk `QQ`, 40 s). No capture yet; no code to mutate |
| 3 MEDIUM, QuickEdit | Plan amended (A3): save once, restore, exit path, picker. No code to mutate; the Win32 behaviour stays unverified until VT fires |
| 4 MEDIUM, B1/B6 artefact | Fixed for the probe, on the Mac. Not run through ConPTY |

**Mutations** (on copies in scratch `review2/`; originals unchanged by hash).
The unmutated copy is `ALL OK`. Each mutant fails: exact-blob status rule (2),
ignore `from` (1), no `;` split (2), ignore h/l (1), always PASS (3), drop the
missing-mode names (1). My exact-blob mutant changes only the status, so it is
not the executor's old rule, whose red count was 3.

**Regressions:** none HIGH or MEDIUM. `bun driver.ts B mac`: B1–B8 PASS, B5 1757
bytes (main-checkout code; it overwrote the Mac B capture and marks again).
`bun run typecheck` passed; `bun run lint` clean (2882 files). No repo test is
touched, so no tests ran; the full gate was not run.

Nit: the Appendix `driver.ts` still has the exact-blob B1/B6, and the doc has
only part of `modes.ts`. The scratch dir is gitignored, so refresh the Appendix.

### Round 3

*— claude-opus-5-5, 2026-11-29*

**Verdict: REQUEST-CHANGES.** `git diff HEAD~1` only adds "Fix round 2" to this
doc. It closes no finding.

- **1 HIGH: OPEN.** No Windows evidence. The executor reports one denied `ssh`
  preflight; I cannot verify that attempt, and I did not try `ssh`.
- **2 and 3 MEDIUM: unchanged.** Plan text only (A2, A3). No code to mutate; no
  Windows capture.
- **4 MEDIUM: unchanged.** Re-ran the mutations on copies: the unmutated copy is
  `ALL OK`, all 6 mutants fail, originals unchanged by hash. The Mac `B` run was
  not repeated (`driver.ts` modification time predates the round 2 run). Not run
  through ConPTY.
- **Regressions:** none found. The round 2 Appendix nit is still open.
- **Checks:** `bun run typecheck` passed; `bun run lint` clean (2882 files). No
  tests or full gate run (doc-only diff).

I agree with the executor: more rounds without `ssh`/`scp` access and a person at
Windows Terminal cannot close these. The next step is the owner's.

## Appendix — probe scripts (`.tentacle/tmp/windows-terminal-tui/`, gitignored)

`stdin-hex.ts` (layer A, runs on the target):

```ts
const out = process.stdout;
const t0 = Date.now();
const line = (s: string): void => {
  out.write(`${s}\r\n`);
};
let raw = "ok";
try {
  process.stdin.setRawMode(true);
} catch (e) {
  raw = `THREW ${(e as Error).message}`;
}
out.write("\x1b[?1000h\x1b[?1002h\x1b[?1006h\x1b[?2004h");
line(
  `READY platform=${process.platform} bun=${Bun.version} stdinTTY=${process.stdin.isTTY} stdoutTTY=${process.stdout.isTTY} raw=${raw} TERM=${process.env.TERM ?? ""} WT_SESSION=${process.env.WT_SESSION ? "set" : ""} cols=${out.columns} rows=${out.rows}`,
);
out.write("\x1b]11;?\x1b\\\x1b[c"); // = BACKGROUND_QUERY
const done = (why: string): void => {
  out.write("\x1b[?2004l\x1b[?1006l\x1b[?1002l\x1b[?1000l");
  line(`END ${why}`);
  try {
    process.stdin.setRawMode(false);
  } catch {}
  process.exit(0);
};
process.stdin.on("data", (b: Buffer) => {
  line(`RX +${Date.now() - t0}ms ${b.toString("hex")}`);
  if (b.toString("latin1").includes("QQ")) {
    done("QQ");
  }
});
setTimeout(() => done("timeout"), 40_000);
```

`tui-harness.ts` (layer B, runs on the target; also the owner checklist's launcher):

```ts
import { mkdirSync, rmSync } from "node:fs";
import { join, resolve } from "node:path";
import { startMockModel } from "../../../apps/mobile/e2e/mock-model.ts";

const repo = resolve(import.meta.dir, "../../..");
const scratch = join(import.meta.dir, `run-${process.pid}`);
const config = join(scratch, "config");
const work = join(scratch, "work");
mkdirSync(config, { recursive: true });
mkdirSync(work, { recursive: true });
const mock = startMockModel({ holdMs: 5_000 });
const child = Bun.spawn([process.execPath, join(repo, "packages", "cli", "src", "main.ts")], {
  cwd: work,
  env: {
    ...process.env,
    TENTACLE_CONFIG_DIR: config,
    TENTACLE_MODEL_BASE_URL: mock.baseUrl,
    TENTACLE_MODEL: "mock-model",
  },
  stdio: ["inherit", "inherit", "inherit"],
});
const code = await child.exited;
mock.stop();
process.stdout.write(`\r\nHARNESS_EXIT code=${code} prompts=${JSON.stringify(mock.prompts)}\r\n`);
rmSync(scratch, { recursive: true, force: true });
process.exit(0);
```

`pty-bridge.py` (Mac baseline only — a local pty standing in for ConPTY):

```python
import fcntl, os, pty, select, struct, sys, termios

pid, fd = pty.fork()
if pid == 0:
    os.execvp(sys.argv[1], sys.argv[1:])
fcntl.ioctl(fd, termios.TIOCSWINSZ, struct.pack("HHHH", 30, 100, 0, 0))
inp = sys.stdin.fileno()
open_in = True
while True:
    r, _, _ = select.select([fd] + ([inp] if open_in else []), [], [])
    if fd in r:
        try:
            data = os.read(fd, 65536)
        except OSError:
            break
        if not data:
            break
        os.write(1, data)
    if open_in and inp in r:
        data = os.read(inp, 65536)
        if not data:
            open_in = False
        else:
            os.write(fd, data)
_, status = os.waitpid(pid, 0)
sys.exit(os.waitstatus_to_exitcode(status))
```

`driver.ts` (runs on the Mac: `bun driver.ts <A|B> <mac|win>`):

```ts
import { writeFileSync } from "node:fs";
import { join } from "node:path";

const [layer = "A", target = "mac"] = process.argv.slice(2);
const here = import.meta.dir;
const script = layer === "A" ? "stdin-hex.ts" : "tui-harness.ts";
const WIN = "giuli@192.168.1.2";
const KEY = `${process.env.HOME}/.ssh/win-pc-key`;
const argv =
  target === "win"
    ? ["ssh", "-tt", "-i", KEY, WIN,
        `cd $env:USERPROFILE\\tentacle-w2; & $env:USERPROFILE\\.bun\\bin\\bun.exe .tentacle\\tmp\\windows-terminal-tui\\${script}`]
    : ["python3", "-I", join(here, "pty-bridge.py"), process.execPath, join(here, script)];

const t0 = Date.now();
const chunks: Buffer[] = [];
const marks: string[] = [];
const proc = Bun.spawn(argv, {
  cwd: here,
  env: { ...process.env, TERM: "xterm-256color" },
  stdin: "pipe",
  stdout: "pipe",
  stderr: "pipe",
});
(async () => {
  for await (const c of proc.stdout) {
    chunks.push(Buffer.from(c));
  }
})();
const all = (): Buffer => Buffer.concat(chunks);
const text = (): string => all().toString("latin1");
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until(pred: () => boolean, ms: number, what: string): Promise<boolean> {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (pred()) {
      marks.push(`+${Date.now() - t0}ms seen ${what}`);
      return true;
    }
    await sleep(50);
  }
  marks.push(`+${Date.now() - t0}ms TIMEOUT ${what}`);
  return false;
}
const send = (name: string, s: string): void => {
  marks.push(`+${Date.now() - t0}ms send ${name} ${Buffer.from(s, "utf8").toString("hex")}`);
  proc.stdin.write(Buffer.from(s, "utf8"));
  proc.stdin.flush();
};
const results: string[] = [];
const verdict = (ok: boolean, prop: string, detail = ""): void => {
  results.push(`${ok ? "PASS" : "FAIL"} ${prop}${detail ? ` — ${detail}` : ""}`);
};
const hasBytes = (s: string): boolean => text().includes(s);

if (layer === "A") {
  const SENDS: [string, string][] = [
    ["letter", "a"], ["utf8", "è你🐙"], ["up", "\x1b[A"], ["ctrl-left", "\x1b[1;5D"],
    ["alt-left", "\x1b[1;3D"], ["alt-b", "\x1bb"], ["backspace-7f", "\x7f"],
    ["ctrl-h-08", "\x08"], ["alt-backspace", "\x1b\x7f"], ["enter", "\r"],
    ["alt-enter", "\x1b\r"], ["esc", "\x1b"], ["ctrl-c", "\x03"], ["tab", "\t"],
    ["paste", "\x1b[200~hi\x1b[201~"], ["wheel-up", "\x1b[<64;10;5M"],
    ["click", "\x1b[<0;10;5M\x1b[<0;10;5m"],
  ];
  const ready = await until(() => /READY [^\r\n]*\r/.test(text()), 30_000, "READY");
  verdict(ready, "A0 stdin-hex started", (text().match(/READY[^\r\n]*/) ?? [""])[0]);
  verdict(hasBytes("\x1b]11;?\x1b\\"), "A1 OSC 11 query reaches the outer terminal", "FAIL = ConPTY swallowed it");
  await sleep(800); // anything ConPTY itself answers to the query (DA1) lands now
  const rxBefore = [...text().matchAll(/RX \+\d+ms ([0-9a-f]+)/g)].map((m) => m[1]);
  verdict(true, "A2 replies before any input", JSON.stringify(rxBefore));
  for (const [name, s] of SENDS) {
    const n = [...text().matchAll(/RX \+/g)].length;
    send(name, s);
    await until(() => [...text().matchAll(/RX \+/g)].length > n, 1_500, `RX for ${name}`);
    await sleep(250);
    const rx = [...text().matchAll(/RX \+\d+ms ([0-9a-f]+)/g)].slice(n).map((m) => m[1]).join("");
    const want = Buffer.from(s, "utf8").toString("hex");
    verdict(rx === want, `A3 ${name}`, `sent ${want} got ${rx || "(nothing)"}`);
  }
  send("end", "QQ");
  await until(() => hasBytes("END "), 5_000, "END");
} else {
  const ENTER = "\x1b[?1049h\x1b[H\x1b[?1000h\x1b[?1002h\x1b[?1006h\x1b[?2004h";
  const LEAVE = "\x1b[?2004l\x1b[?1006l\x1b[?1002l\x1b[?1000l\x1b[?1049l";
  const QUERY = "\x1b]11;?\x1b\\\x1b[c";
  const entered = await until(() => hasBytes(ENTER), 60_000, "ENTER_FULLSCREEN");
  verdict(entered, "B1 alt-screen + SGR mouse + paste enabled (ENTER_FULLSCREEN bytes)");
  const qAt = text().indexOf(QUERY);
  verdict(qAt >= 0, "B2 background query emitted before the alt-screen", `at byte ${qAt}`);
  await until(() => /mock-model/.test(text().slice(text().indexOf(ENTER))), 20_000, "first frame");
  await sleep(1_500);
  const PROMPT = "SHOWCASE hello 你好🐙 è";
  send("prompt", PROMPT);
  const typed = await until(() => text().includes(Buffer.from(PROMPT, "utf8").toString("latin1")), 5_000, "typed echo");
  verdict(typed, "B3 typed UTF-8 (CJK + emoji) echoed in the frame");
  send("enter", "\r");
  const replied = await until(() => text().includes("detaches"), 20_000, "reply");
  await sleep(500);
  const n0 = text().split("detaches").length;
  send("prompt2", "SHOWCASE again");
  await sleep(200);
  send("enter2", "\r");
  await until(() => text().split("detaches").length > n0, 20_000, "reply2");
  verdict(replied, "B4 Enter submits; the mock reply renders");
  await sleep(800);
  const before = all().length;
  send("wheel-up x3", "\x1b[<64;10;5M\x1b[<64;10;5M\x1b[<64;10;5M");
  await sleep(1_200);
  verdict(all().length > before, "B5 SGR wheel reaches the app (a redraw follows)", `${all().length - before} bytes`);
  send("quit", "/quit");
  await sleep(600);
  send("enter-quit", "\r");
  await until(() => hasBytes("HARNESS_EXIT"), 15_000, "exit");
  verdict(hasBytes(LEAVE), "B6 LEAVE_FULLSCREEN on /quit");
  const exit = (text().match(/HARNESS_EXIT[^\r\n]*/) ?? [""])[0];
  verdict(exit.includes("code=0"), "B7 clean exit", exit);
  const want = Buffer.from(JSON.stringify(PROMPT).slice(1, -1), "utf8").toString("latin1");
  verdict(exit.includes(want), "B8 the model got the exact prompt (bytes round-tripped)");
}
await sleep(300);
proc.kill();
writeFileSync(join(here, `capture-${layer}-${target}.bin`), all());
writeFileSync(join(here, `marks-${layer}-${target}.txt`), `${marks.join("\n")}\n`);
console.log(`${layer}/${target}: ${all().length} bytes captured`);
console.log(results.join("\n"));
process.exit(0);
```

`strip.ts` (reading a capture): `bun strip.ts capture-B-win.bin 1500` prints the
last 1500 chars with escape sequences removed.

### S0 — Windows probe RUN by the orchestrator (2026-11-29 22:35)

The chain's agents had no `ssh`/`scp` permission (the chain's tool allowlist), which is why S0 never ran in rounds 1–3. The orchestrator ran the "To resume" steps verbatim: bundle of 2a26a32f → `tentacle-w2` (clean: `git status --short` empty before the reset) → `bun driver.ts A win` and `bun driver.ts B win` from the scratch dir. Both rc 0.

**A (raw stdin, 769 bytes):** A0 PASS (`platform=win32 bun=1.4.5 stdinTTY=true stdoutTTY=true raw=ok TERM=xterm-256color cols=120 rows=30`); **A1 FAIL** (the OSC 11 query does not reach the outer terminal: ConPTY swallows it); A2 PASS (ConPTY answers with its own DA1 `ESC[?61;6;7;21;22;23;24;28;32;42c`); **A3 17/17 PASS** — letter, UTF-8, up, ctrl-left, alt-left, alt-b, backspace 7f, ctrl-h 08, alt-backspace, enter, alt-enter, esc, ctrl-c, tab, bracketed paste, SGR wheel-up, SGR click all arrive byte-identical.

**B (the real TUI against the mock model, 24,377 bytes):** B3 PASS (CJK + emoji + è echoed), B4 PASS (Enter submits, SHOWCASE renders), **B5 PASS** (3 SGR wheel-ups → 2,321 bytes redrawn), B7 PASS (`HARNESS_EXIT code=0`), B8 PASS (the model got the exact UTF-8 prompt). **B1/B6 UNPROVEN** — "missing 1000,1002,1006"; **B2 FAIL** — "at byte -1".

**Reading (orchestrator):** the private modes ConPTY forwarded are `?1049h/l` (alt-screen), `?2004h/l` (paste), `?2026`, `?25`, `?1004` and its own `?9001h/l` (win32-input-mode); the mouse enables `?1000/1002/1006` are CONSUMED by ConPTY, which then generates SGR mouse input itself — B5 and A3 wheel/click prove the mouse works end to end. B2's "byte -1" is the same swallowed OSC 11 as A1. So both are ConPTY transport artefacts, not app bugs: row **Q** applies (accept the 200 ms timeout; the light-theme auto-detect will not work through ConPTY — the checklist confirms the theme on a light Windows Terminal profile), and row **VT** does not fire. Strictly, B1/B6 "bytes altered" is a STOP row of the plan's table; the orchestrator judges it a probe-assertion gap (the probe expects the outer terminal to see the exact blob, which ConPTY by design never forwards), not an unexplained result. Remaining: the owner checklist (row CB: Ctrl+Backspace; glyph width; colours; light profile).

Marks (B, win): first frame +2.8 s; typed echo +0.1 s after send; reply +0.4 s after Enter; exit +0.2 s after /quit.

### Owner checklist — results (2026-11-30)

Run on the owner's Windows 11 PC, Windows Terminal + PowerShell 5.1, Cascadia, `tui-harness.ts` on main b1b29259. Steps 1–10 were driven by the orchestrator through a scheduled task in the interactive session (SendInput with scan codes, KEYEVENTF_UNICODE text, wheel; DPI-aware window captures; screenshots in `.tentacle/tmp/windows-terminal-tui/shots3/`, gitignored), and the two Backspace cases were then repeated BY HAND by the owner.

| # | Step | Result |
|---|---|---|
| 1 | Start | OK — header `tentacle dev`, `mock-model`, path, `/help`; no `]11;rgb:` / `[?61;…c` |
| 2 | Light theme (One Half Light) | OK — dark text on light background |
| 3 | Wide glyphs `ciao 你好 🐙 è` | OK — cursor right after `è`, input box edge and status line aligned |
| 4 | Submit | OK — `Hello from the mock model.` streams, spinner stops |
| 5 | Mouse wheel over SHOWCASE | OK — scrolls both ways, tables aligned, no `[<64;…M` |
| 6 | Word delete | Alt+Backspace OK, Ctrl+W OK; **Ctrl+Backspace deletes ONE char** (row CB, as predicted) |
| 7 | ↑ / Ctrl+← / Ctrl+→ | OK |
| 8 | Shift+Enter / `a\`+Enter | OK — submits / newline |
| 9 | Paste 3 lines (Ctrl+V) | OK — one paste, nothing submitted early |
| 10 | Esc, `/quit`, echo, click | OK — clean PowerShell prompt, typing echoes, no `[<0;…` (Esc vs the mock's fast stream not distinguishable) |
| — | Backspace held on a recalled prompt / after `a\` newline | OK by hand (the driver's 30-key burst did not clear them: a driver artefact) |

**Found outside the checklist:** the legacy console (conhost, "Windows PowerShell" window, Consolas) renders `⏵⏵` (status bar, `StatusBar.tsx:123`) and the prompt glyph as tofu boxes → needs an ASCII fallback when not in Windows Terminal (`WT_SESSION` unset). Follow-up task: Ctrl+Backspace word delete (row CB) + conhost glyph fallback.

*— claude-opus-5-5 (orchestrator), 2026-11-30*
