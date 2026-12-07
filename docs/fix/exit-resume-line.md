# fix/exit-resume-line — The way back is just the command, dimmed

> **Status:** implementation (APPROVED)
> **Branch:** `fix/exit-resume-line`
> **Size:** S · **Blast:** contained · **Suited:** Sonnet exec + standard review
> **Changelog:** `changelog.d/exit-resume-line.changed.md`

## Context

*— claude-sonnet-5-5, 2026-12-07*

Owner, 2026-12-07, after quitting a TUI attached to a daemon: the exit line
should be only the runnable command, in grey, not a sentence around it.

**Repro** (observed by the owner 2026-12-07; name and uid replaced):

```
[attach] left session 61709e on the daemon — resume: tentacle attach <name> --resume <uid>
```

Wanted: `tentacle attach <name> --resume <uid>`, dimmed. The current wording is
pinned by `packages/cli/test/connect.test.ts:662-664` and `:683-685`,
`packages/cli/test/quit-exit-line.test.ts:15-17` and
`packages/cli/test/resume-hosted.test.ts:416-419`.

## Implementation

*— claude-sonnet-5-5, 2026-12-07* · **APPROVED** (owner delegated the details)

#### Orchestrator decisions

1. «(or /sessions)» is dropped.
2. The archived case gets no extra word: the same single command reopens it.
3. The refused `/quit` («stays open for the other client») gets no extra word
   either: the command is the same.
4. The queued-messages line keeps its text unchanged, on its own line, dimmed.
5. The one-shot line (`main.ts:3472`) is converted too (named in the task),
   although it prints at the START of the run, not after Ink. Its position stays
   (a killed run still shows the uid).
6. Dim = `dimIf` (`packages/cli/src/streams.ts:49-51`), decided by STDERR's
   terminal. So `NO_COLOR` also turns it off. The newline stays outside the escape.

### Load-bearing assumption

Every line in scope is written to stderr, and `main` already holds the right
colour fact for that stream: `err` and `colour` come from `process.stderr`, and
an injected `err` is never a terminal (`main.ts:862-871`, `streams.ts:36-45`).
`connect` and `connect <name>` both pass `err` as `write` (`main.ts:1087`,
`main.ts:1118`).

### Preconditions

- The `connectTui` lines are written after `startTui` returns, in its `finally`
  (`connect.ts:474-498`). The `quit-exit` and `[remote]` lines are written after
  unmount (`main.ts:3394-3440`). None of them moves (AGENTS §7).
- `connectTui` has two callers: `main.ts:1079` and `connectComputer`
  (`connect-device.ts:396-406`, called at `main.ts:1115`).
- `quitExitLine`'s `closed` input only chooses the wording (`quit-exit.ts:18-23`).
  `quitEndedSession` is read only to build it (`main.ts:3065`, `:3388`, `:3398`).
- Awaiting `settledQuitClose` also holds `facade.dispose()` until the close is
  answered (`main.ts:3385-3390`). That await must stay.

### Design

Each come-back line becomes `` `${dimIf(command, colour)}\n` ``. The command
text is byte-identical to what follows `resume:` / `reopen:` today.

| Site | Command |
|---|---|
| `connect.ts:485-494` (archived and left) | `tentacle attach <url> --resume <id>` (keep `oneLine` on both) |
| `quit-exit.ts:21-23` | `tentacle attach --resume <id>` |
| `main.ts:3026`, `:3437`, `:3472` | `tentacle --resume <uid>` |

- `connect.ts:495-497`: the queued line is wrapped in `dimIf`.
- `ConnectDeps` gains `colour?: boolean` (absent = plain). `connectComputer`'s
  deps gain the same field and forward it. `main` passes `colour` at both calls.
- `quitExitLine(id: string | null, colour: boolean): string | null`. Delete
  `QuitCloseOutcome` and `quitEndedSession`, and call
  `await settledQuitClose(quitClosing)` for its wait only. Update the comments
  that describe the old wording (`quit-exit.ts:1-9`, `main.ts:3060-3070`,
  `:3385-3396`).

### Files

1. `packages/cli/src/quit-exit.ts`
2. `packages/cli/src/connect.ts`
3. `packages/cli/src/connect-device.ts`
4. `packages/cli/src/main.ts`
5. Tests: `quit-exit-line.test.ts`, `connect.test.ts`, `resume-hosted.test.ts`
   (text guard), `oneshot-session.test.ts` (`uidOf`, `:143-146`, parses the old
   line), `remote-control.live.test.ts:284` (opt-in; expects «left session», so
   the normal gate will not catch it).
6. `changelog.d/exit-resume-line.changed.md`

### Failure modes

- **stderr piped or redirected, or `NO_COLOR`:** no escape bytes; the line is the
  bare command.
- **Script matching the old `[session] <uid> — resume:` prefix:** breaks. This is
  intended (pre-public); the one in-repo parser is `uidOf`, updated here.
- **`/quit` close refused or unanswered:** same command, still valid. The line no
  longer claims anything about archiving, so it cannot claim it wrongly.
- **Several sessions left or archived:** one command each; the uids differ.
- **No session used, or no `/quit`:** nothing is printed, as today.

### Tests

Red first, on the exact new text.

- `quit-exit-line.test.ts`: exact `tentacle attach --resume <id>\n` with
  `colour: false` (no `\x1b`), exact `\x1b[2m…\x1b[22m\n` with `colour: true`,
  `null` → `null`. The closed/refused cases collapse into these; keep the
  `settledQuitClose` tests.
- `connect.test.ts`: left and `/quit` cases use `toEqual([command + "\n"])`
  (this replaces the `not.toContain("left session")` check, which would be
  vacuous). One case with `colour: true` in deps expects the dim command. The
  default-deps cases are the non-TTY proof (assert no `\x1b`). QN2 also checks
  the queued line, dimmed when `colour: true`.
- `connectComputer` forwarding: assert it through an existing `connectComputer`
  test seam if one reaches the exit lines; otherwise TypeScript plus review.
- `oneshot-session.test.ts`: `uidOf` = `/^tentacle --resume ([0-9a-f-]{36})$/m`
  (injected `err`, so also the non-TTY proof at `main` level).
- `resume-hosted.test.ts`: the guard pins the new `main.ts` template for `:3437`.

Gate: the affected files, then full `bun run check` before merge.

### Notes / out of scope

- The `/detach` line (`detach-line.ts:79-95`) and the pod/container re-attach
  hints are not changed. The `/detach` line carries facts chosen in
  feat/tui-detach D6 (where it runs, pid, relay), and neither is in this task's
  list. If the owner wants them bare too, that is a follow-up.

## Execution

*— claude-sonnet-5-5, 2026-12-07*

- **Load-bearing check: holds.** `err` and `colour` come from `process.stderr`
  (injected `err` is not a terminal); both `connect` paths pass `err` as `write`.
- **Red first:** the new tests on the old code gave 61 pass, 9 fail, all on
  assertions of the exit text. This is also the repro of the old wording.
- **As built:** `quit-exit.ts`, `connect.ts`, `connect-device.ts`, `main.ts`, the
  five test files and `changelog.d/exit-resume-line.changed.md`, per the Design.
  No schema change. No drift.
- **Green:** 103 pass, 0 fail (`quit-exit-line`, `connect`, `oneshot-session`,
  `resume-hosted`, `connect-hint`, `connect-device-main`, `connect-device`);
  changelog tests 21 pass; `biome check` on the nine changed TS files clean.
- **Mutations** (each applied, run, restored):

```
quit line never dimmed: 3 pass, 1 fail
connect ignores colour: 43 pass, 2 fail
connect always dims: 42 pass, 3 fail
archived loop dropped: 43 pass, 2 fail
queued line not dimmed: 44 pass, 1 fail
one-shot always dims: 10 pass, 2 fail
hosted line reverted: 8 pass, 1 fail   (text guard)
```

- **Not covered by a test:** `colour` forwarding from `main` and
  `connectComputer`, and the line after the interactive plain run (`main.ts`,
  `plain.uid`): typecheck and review only. `remote-control.live.test.ts` is
  opt-in and was not run. Full `bun run check` is left to the gate script.

## Review

**APPROVE (PASS).** No HIGH or MEDIUM findings in `main...HEAD`.

- **Gate:** typecheck and lint clean; `bun run test` 25263 pass, 24 skip, 0 fail
  (the diff adds no skip); the 7 touched or adjacent files 103 pass.
- **Mutations** (reverted, tree clean): quit line never dimmed and archived loop
  dropped, 3 fails; one-shot always dimmed, 2 fails.
- **Premises, TRUE:** stderr colour facts in `main`; `dimIf`; both `connect`
  paths forward `colour`; no reader of `quitEndedSession` remains. The old-text
  repro was not re-run on `main`.
- **Attacks:** other parsers of the old text (none in tracked non-doc files);
  double line after `/quit` (blocked by `quitLine === null`); close still awaited
  before `dispose`; ANSI on piped stderr (`NOT_A_TERMINAL`, `NO_COLOR`); raw
  writes while Ink is mounted (no line moved).
- **Low:** `colour` forwarding has no test (admitted in Execution). Execution is
  signed Sonnet but its commit says `exec (deepseek)`.
- **Outside the diff:** `TODO.md:34` on `main` quotes a real attach name; the
  owner may want it replaced by `<name>`.
- **Signature:** the brief asked for `claude-opus-5-5`; this session is
  `claude-sonnet-5-5`, the same model that wrote the plan.

*— claude-sonnet-5-5, 2026-12-07*
