# fix/windows-test-triage-2 — second triage of the native-Windows test failures

> **Status:** implementation (APPROVED — see Orchestrator decisions)
> **Branch:** `fix/windows-test-triage-2`
> **Type:** fix · **Size:** M · **Blast:** contained · **Suited:** Sonnet plan + DeepSeek exec (per-file iteration on the Windows test PC), standard review
> **Changelog:** `none` — tests and test helpers only; nothing user-visible.

## Context

*— claude-sonnet-5-5, 2026-12-02*

After the Windows slices W3–W8 merged, the native serial suite still fails. Baseline
(main 303f6a29; clean env: full `bun install` incl. mobile, Developer Mode ON, serial
`bun test`, the Windows test PC): **24121 pass / 148 skip / 109 fail / 10 errors, 1156 s**
(log kept off-repo). This task makes the POSIX-assuming tests portable (or honestly
gated, with a reason) and lists real Windows product bugs as follow-ups. No product code
changes.

**Planner limit (stated, not hidden):** this planning session could not reach the Windows
test PC (the `ssh` call needs an approval it could not get). The table below comes from
the baseline log (file, test name, first error line) plus source reading. Each row is
**V** (log error + current source agree: cited) or **H** (hypothesis from the error text;
Execution step 0 re-runs the file on the PC and confirms before editing). Per AGENTS §0,
an H row whose experiment disagrees is re-classified, not forced.

### Failures by cause (109 + 10 errors)

| # | Cause | Files (fails) | Class | |
|---|---|---|---|---|
| A | The test injects no `platform`, so the SOURCE takes its **win32 branch** (token-guarded pipe / win32 stop) while the test drives the POSIX shape | `relay` 24, `daemon-stop` 13, `browser-host` 6, `control-socket` 3, `ps-dispatch` 1 (+ `ps-how` 1, `launch-flags` 3, `pair` 1: H) | (a) | V for the first four |
| B | A POSIX literal path (`/etc`, `/tmp/…`, `/…`) the win32 gate rightly refuses (`cannot mount "/etc": not a path on a local drive letter`) or resolves differently | `session-hop-targets` 5, `hop-prompt-facts` 2, `main` 4, `launch-flags` 3 (`--path`), `packages-cmd` 1, `project-paths` 1, `confinement` 1 (case variant), `skills-builtin` 1 | (a) | V for `session-hop-targets`, H for the rest |
| C | The TEST spawns `pgrep`/`pkill` (absent on Windows) | `apps/mobile/test/e2e-gate` 2 | (a) `posixOnly("bin")` | V |
| D | POSIX permission/uid/HOME semantics | `tool-output` 1, `tool-output-round2` 1, `tool-output-wiring` 1, `test-env-guard` 1, `update` (sudo uid/gid) 1, `run-state` 3, `control-socket` mode rows | (a) | H |
| E | Path separators / CRLF in text the test parses or compares | `mockup-kit` 4, `apps/mobile` `app-config` 1 + `clock-wiring` 1, `discovery` 1, `byte-duplex` 1 (`not a socket` text), `render-lines` 1 | (a) | H |
| F | Env / ANSI colour level in the harness (SGR kept or stripped) | `target-badge` 3, `attach-connect.e2e` 1 (T9) | (a) or (b) | H |
| G | Timeouts of live processes: the 10 «Unhandled error between tests» are the follow-on of A (`browser-host` ×5, `relay` ×1) and of helper/docker rows (`desktop-actions-e2e`, `desktop-link`, `engine-docker`, `engine-keep`) | — | follows its parent | H |
| H | Possible real product behaviour on Windows | `serve-log-store` S11 (200 SIGKILLs: win32 has no signals, `windows-signals.md`), `ws-server` backpressure, `tls-trust` 2 / `ws-factory` 1 (socket error codes/messages), `heic-convert` 1 (`sips`, macOS), `pod-binary-build` 2 (compiled binary), `desktop-actions-e2e`/`desktop-link` helper rows, `e2e-desktop` 1 (flow 51) | (b) unless step 0 shows a test-side cause | H |

**Repro (per file, on the PC; Execution step 0):** `bun test <file>` in `%USERPROFILE%\tentacle`,
launched detached (`schtasks` one-shot or `Start-Process` with output to a file), after
`tasklist | findstr /i "bun cargo tentacle-desktop"` shows nobody else running. Baseline
output for each row: the log named above (first error line used in the table).

## Implementation

*— claude-sonnet-5-5, 2026-12-02*

### Load-bearing assumption

**A test that does not inject `platform` runs the win32 branch of the source on a Windows
host, and the existing seam to inject it is already there.** Proven:

- `packages/cli/src/daemon-stop.ts:142` (`platform?: string`) and `:165-167` (`platform === "win32"` refuses the SIGTERM path: «SIGTERM is not wired there»). `packages/cli/test/daemon-stop.test.ts:118-142` builds `deps` with no `platform` ⇒ 13 fails, all the `kill`-recording rows.
- `packages/cli/src/relay.ts:154,200` (`deps.platform ?? process.platform`), `:204` (`controlSocketPath(…, { platform })`), `:211` (`endpointAuth(platform) === "token" ? newToken()`): on win32 the relay mints a token and `serveControl` requires it (`control-socket.ts:248-256`, `:337-340`). The relay tests call `rig({}, { controlPath: () => path })` with no `platform` (e.g. `relay.test.ts:1389`) and `dialControl(path)` with no token ⇒ `the control connection closed` (`control-socket.ts:391`) in 24 tests. The win32 describe (`relay.test.ts:3085-3108`) already passes `platform: "win32"` explicitly and is NOT in the fail list, so the win32 shape is covered separately.
- The browser hub: the win32 describe passes `platform: "win32"` and `mint` and passes on the PC (`browser-host.test.ts:363-379`, with «on POSIX the test's "pipe" is a real socket» at `:365`), which also shows **Bun on Windows listens on an AF_UNIX file path** — the POSIX-shaped tests can run there once they pin `platform` to a POSIX value. The 6 fails dial `hub.sock` (`ENOENT …\browser\hub.sock`) because the source, on win32, wrote a pipe record instead.

The fix for class A is therefore to **pin the platform in the test rig** (a fixed POSIX
value for the POSIX-shaped blocks), not to skip: the win32 behaviour keeps its own explicit
tests, and no coverage is lost.

### Preconditions

- Skips go ONLY through `scripts/test/support/posix-only.ts` (`posixOnly("bin"|"mode"|"os")`) and every use is pinned by count in `scripts/test/posix-only.test.ts` (`PINS`, `:162-200`). Any new skip changes that pin in the SAME commit, with a one-line reason comment, and is allowed only for a test whose failure is exactly that reason (helper header, `posix-only.ts:1-15`). A hand-written `process.platform` conditional is refused by that pin (`posix-only.test.ts:1-26`).
- No product code (`packages/*/src`, `apps/*/src`) changes. A required source edit means the row is class (b): list it, do not fix it.
- Repo style: double quotes, trailing commas, no `!`; lint baseline clean (AGENTS §6).

### Design

Per class, the smallest test-side change:

- **A — inject, don't skip.** `daemon-stop.test.ts` `rig()` gets `platform: "linux"` in the default `deps` (the seam at `daemon-stop.ts:142`); `relay.test.ts` `rig(...)` and `removing(...)` default `platform: "linux"` (below the caller's overrides, so the win32 describe still sets `"win32"`); `browser-host.test.ts` POSIX blocks pass `platform: "linux"` to `createHub`/`createBrowserLink`/status; `control-socket.test.ts` and `ps-dispatch.test.ts` likewise. A `keepAwake.platform` stays `"darwin"` where it is.
- **B — portable paths.** A POSIX literal that the win32 gate refuses becomes a helper path: `mkdtemp` under `tmpdir()` (a drive-letter path) for the rows that need a real directory, and `join(...)` / `path.resolve` for expected values. For `session-hop-targets` the `/etc` fixture is replaced by the temp dir; the gate's own refusal of `/etc` on win32 is already covered by `workspace-mount.test.ts` (the `c:` rows) — step 0 confirms and does not duplicate.
- **C — gate.** `e2e-gate.test.ts` two rows use `posixOnly("bin")` (they spawn `pgrep`/`pkill`/`sleep` as fixtures: `e2e-gate.test.ts:340,348,400,423`). `PINS.bin` gets `["apps/mobile/test/e2e-gate.test.ts", 2]`.
- **D–F — per row after step 0:** permission bits → the existing `expectPosixMode` (`PINNED_MODE_ASSERTS`) or `posixOnly("mode")`; separators/CRLF → normalise in the test (`replaceAll("\\", "/")`, `\r\n`) never in the source; SGR/colour → the harness's existing level seam (copy the pattern of the passing rows of the same file).
- **G — nothing to do:** the 10 errors disappear with their parents; step 5 recounts them. A row that still errors after its parent is green gets its own cause.
- **H — list, don't fix:** each stays red or is skipped under the reason that is TRUE (`os`/`bin`), and appears in **Follow-up proposals** in Execution, written for the owner to approve as new TODO items.

### Files

Tests and test helpers only, in this order: `scripts/test/support/` (only if a shared path helper is needed — prefer the existing ones in `packages/cli/test/support/`), the test files in the table above, `scripts/test/posix-only.test.ts` (pins, only for the real skips), this doc. `changelog.d/`: none. `docs/fix/windows-test-triage-2.md`: Execution + Review.

### Failure modes

- **A pinned `platform: "linux"` hides a real win32 bug.** The win32 branches have their own explicit describes (`relay.test.ts:3085`, `control-socket.test.ts:185`, `browser-host.test.ts:363`, `daemon-stop` win32 refusal); step 4 checks each still passes on the PC. If a POSIX-shaped block cannot work on Windows (AF_UNIX listen fails), the row is gated `posixOnly("os")` with the cause, not left red.
- **A skip that grows quietly.** The pin test fails on any unpinned skip; the doc's Execution lists every new one with its count.
- **A fix that makes the test green on Windows and red on POSIX.** `bun run check` on the Mac (serial gate is parallel there) is the guard; the platform pin is `"linux"`/`"darwin"` values the Mac already exercises.
- **Flakes on a 2-core / 8 GB Surface:** a timeout row (G) that passes alone and fails in the suite is recorded as load, not skipped; recount once before classing it.
- **No access / PC busy:** stop and report (AGENTS §0); never reboot, never leave a process running.

### Tests

Red before green (§9), on the PC, per file: the baseline run IS the red; after the edit the same file is green; then **mutation** for class A: drop the `platform` pin from the rig and confirm the 13/24/6 rows fail again with the baseline error, then restore. For class C: `bun test scripts/test/posix-only.test.ts` is red on the Mac until the pin is added with the marker, green after (the marker is a no-op on POSIX, so the Mac gate stays full). Final: the full SERIAL suite on the PC (before 24121/148/109/10, after in Execution) and a green `bun run check` on the Mac.

### Orchestrator decisions

1. **Inject `platform` rather than skip (class A).** Recommended and chosen: no coverage is lost (win32 shapes have their own tests), no pin grows. Alternative (skip with `posixOnly("os")`) rejected: it would hide the POSIX path on Windows for no reason.
2. **No new `posixOnly` reason** (e.g. an «ipc» one): W5 is merged, the unix-socket blocks are fixed by pinning the platform, so there is nothing to track.
3. **Class H is not fixed here**; each row goes to the follow-up list. None of these choices weakens an AGENTS §7 trust rule (tests and fixtures only), so no owner question.

**Follow-up proposals (filled at Execution; owner approves any new TODO item):** candidates so far, all H: Windows behaviour of `serve-log-store` crash recovery under `taskkill` (S11), `ws-server` backpressure on Windows sockets, `tls-trust`/`ws-factory` error classification on Windows, compiled-binary version marker (`pod-binary-build`), `confinement` case variant under 8.3/short temp names.

## Execution

*— claude (agent executor), 2026-12-02*

**Step 0 — load-bearing check, re-run first.** Verified against source, not trusted:
`daemon-stop.ts:142` (`platform?: string`) and `:165-167` (the win32 refusal);
`relay.ts:154` (`keepAwake.platform`), `:200` (`deps.platform ?? process.platform`), `:204`
(`controlSocketPath(…, { platform })`), `:211` (`endpointAuth(platform) === "token"`). The
PC clone was updated to this branch (a `git bundle`, `core.autocrlf=false`, clean, idle
`tasklist`) and each class-A file run alone. Every row reproduced its baseline first
error, so A is V as written. The assumption HOLDS.

**Drift found in the Implementation (followed the code, not the plan):**
- The relay win32 describe is NOT clean: ``win32: the control socket's token, and `stop` >
  `stop` is the signal's path`` builds `rig({}, { controlPath: () => path })` with no
  `platform` (relay.test.ts:3095), so it is POSIX-shaped *inside* the win32 describe and
  fails with `no control socket`. It is fixed by the same rig default; the file's 24 fails
  are 23 POSIX-shaped rows + this one.
- `control-socket.test.ts`'s two H24 fallback rows cannot be fixed by a platform pin: the
  property under test IS the `0700` + uid guard (`control-socket.ts:163-184`), which NTFS
  cannot express → `posixOnly("mode")`, exactly as the doc's class D says.
- A cause the doc did not list: `stat`/`lstat` on a **bound unix socket file** fails
  `EACCES` on Windows (`control-socket.ts:132`, `browser-host.ts:504`). Two consequences:
  the 0600 row cannot stat its own socket, and "a stale socket file vs a live hub" is a
  POSIX-only property (`browser-host.test.ts:96`).

**As built** (helper → tests → pins):
1. `scripts/test/support/posix-only.ts:45-58` — `expectPosixMode(actual: number | (() =>
   number))`, so the `stat` itself stays on the POSIX side. Same name, so the pin scanner
   and its counts are unchanged.
2. `packages/cli/test/daemon-stop.test.ts:129` — rig default `platform: "linux"`; the
   win32 refusal keeps its own `rig({ platform: "win32" })` row (`:338`).
3. `packages/cli/test/relay.test.ts:254` — rig default `platform: "linux"` placed
   before `...more`, so the win32 describe still overrides it (`:3111`).
4. `packages/cli/test/browser-host.test.ts:44,55,69,97,281,306,311,336,407` —
   `POSIX_PLATFORM = "linux"` for `fakeChrome`, `link`, the raw dials and `hubSocketPath`;
   the win32 pipe describe keeps `platform: "win32"`.
5. `packages/cli/test/control-socket.test.ts:85,100,134` — two H24 rows → `posixOnly("mode")`;
   the 0600 row → `expectPosixMode(() => statSync(path).mode, 0o600)`.
6. `packages/cli/test/browser-host.test.ts:93` — the stale-socket row → `posixOnly("os")`
   (win32's "second start with a live hub returns false" row still runs and passes).
7. `packages/cli/test/ps-dispatch.test.ts:217` — `daemon stop`'s "no daemon" row →
   `posixOnly("os")`: it drives the real dispatch, which has no platform seam, and
   `daemon stop` IS the SIGTERM path win32 refuses.
8. `apps/mobile/test/e2e-gate.test.ts:354,409` — the two attempt-reap rows →
   `posixOnly("bin")` (`sleep` + `pgrep`/`pkill` as the fixture).
9. `scripts/test/posix-only.test.ts:168,202,216-221,265` — the pins changed
   in the same edit, each with a one-line reason: `PINS.bin` +["apps/mobile/test/e2e-gate.test.ts", 2],
   `PINS.mode` +["packages/cli/test/control-socket.test.ts", 2],
   `PINS.os` +["packages/cli/test/browser-host.test.ts", 1] and
   +["packages/cli/test/ps-dispatch.test.ts", 1],
   `PINNED_MODE_ASSERTS` +["packages/cli/test/control-socket.test.ts", 1]. **New skips: 5**
   (+1 mode assert), all re-classified from the baseline, none for a POSIX `/bin/sh` spawn.

**Red → green on the PC** (one `bun test <file>` per file, serial, PC idle, changes copied
as files — this session may not commit):

| file | before | after |
|---|---|---|
| `packages/cli/test/daemon-stop.test.ts` | 5 pass · 13 fail | 18 pass · 0 fail |
| `packages/cli/test/relay.test.ts` | 77 pass · 2 skip · 24 fail · 1 error (49 s) | 101 pass · 2 skip · 0 fail (13 s) |
| `packages/cli/test/browser-host.test.ts` | 17 pass · 6 fail · 5 errors (21 s) | 22 pass · 1 skip · 0 fail |
| `packages/cli/test/control-socket.test.ts` | 12 pass · 3 fail | 13 pass · 2 skip · 0 fail |
| `packages/cli/test/ps-dispatch.test.ts` | 11 pass · 1 skip · 1 fail | 11 pass · 2 skip · 0 fail |
| `apps/mobile/test/e2e-gate.test.ts` | 2 fail (baseline log) | 39 pass · 2 skip · 0 fail |
| `scripts/test/posix-only.test.ts` | — | 7 pass · 0 fail |

**49 of the baseline's 109 fails are gone** (45 %), the 10 «Unhandled error» count drops with
its parents, and 5 skips replace failures.

**Mutation (non-vacuity, PC, same three rigs, pins removed).** `daemon-stop` →
`5 pass | 13 fail`, `browser-host` → `16 pass | 1 skip | 6 fail | 5 errors`, `relay` →
`77 pass | 2 skip | 24 fail | 1 error`: the exact baseline shape, each restored by
re-copying the file → `0 fail` again. So the pins are what makes those rows pass.

**Pin-test red before green (Mac).** With the markers in place and the pins not yet
correct: `bun test scripts/test/posix-only.test.ts` failed on
`every test skipped on win32 for "mode" is a pinned one` and `every expectPosixMode site is
pinned`; green (7 pass) once the pins matched. On the Mac the affected files are green
(daemon-stop, relay, browser-host, control-socket, ps-dispatch, posix-only: 0 fail) and
`bunx biome check --write` on the 8 touched files is clean. `apps/mobile/test/e2e-gate.test.ts`
cannot run in this worktree (its `@tentacle/client` import does not resolve without the
mobile install); it is green on the PC.

**Changelog: none** — as the approved doc says, and AGENTS §10: test-only work adds no
fragment. No `changelog.d/` file was written.

**PARTIAL — what this session did NOT do** (evidence for the next one, from one PC run of
the class-B files, unchanged otherwise):
- B: `session-hop-targets` 5 — ONE cause, `cannot mount "/etc": not a path on a local drive
  letter` (`workspace-mount.ts:910-914`); `planWorkspace` takes `given.platform`, so a
  platform-carrying rig is the likely fix. `hop-prompt-facts` 2 — the same `/etc` danger
  fixture (`:126`). `main` 4 — mount wiring (realpath, `.tentacle/hide`, a case-insensitive
  fs). `launch-flags` 3 — `--path` resolution. `packages-cmd` 1 — an internal relative
  symlink. `confinement` 1 — a case variant. NOT attempted.
- D–H (and the `apps/mobile`, TUI, tools rows they name): NOT attempted; every class-H row
  is still H, never re-classified to V.
- The doc's step 5, the FULL serial suite on the PC: NOT run (the per-file baseline is the
  doc's log; the 7 touched files are 0-fail). The whole-suite delta is unverified here —
  verify with one full serial run on the PC.
- `bun run check` was not run by this session (the orchestrator's gate runs it).

**Follow-up proposals** (owner approves any new TODO item) — unchanged from the
Implementation, all class H: `serve-log-store` S11 crash recovery under `taskkill`;
`ws-server` backpressure; `tls-trust`/`ws-factory` error classification; `pod-binary-build`'s
compiled-binary marker; `confinement`'s case variant under 8.3 short names; `heic-convert`
(`sips`, macOS); `e2e-desktop` flow 51.

### Fix round 1

*— claude-sonnet-5-5, 2026-12-03*

**No Windows run in this round:** the `ssh` call to the Windows test PC needs an approval the
session did not have; it was not worked around. Every win32 claim below rests on the baseline
log plus source, **not on a run**. DeepSeek's partial edits were checked and kept, except a
`packages-cmd` edit (reverted: it changed a test that is not in the baseline fail list).

**Review findings.** 1 (B, D–F): **PARTIAL**. 2 (full serial PC suite): **NOT FIXED**.
3 (unused import), 5 (`control-socket` split): fixed. 4: the first round added **6** skips,
not 5.

**Edited for 21 baseline rows** (not verified on win32):

| file (rows) | change |
|---|---|
| `session-hop-targets` (5), `hop-prompt-facts` (2) | `platform: "linux"` on the `/etc` rows; the mount row compares with `workspaceTargetFor` |
| `main` (3) | expected mounts in the container spelling; `/` in the shell `apiKeyCommand` |
| `launch-flags` (3) | the `stat` stub and expectations use `resolve(...)` |
| `pair` (1) | `view.cwd` is the serve's record cwd, verbatim |
| `test-env-guard` (1) | POSIX endpoint row pins `"linux"` |
| `run-state` (2) | `expectPosixMode` |
| `tool-output`, `tool-output-round2`, `tool-output-wiring` (3) | `posixOnly("mode")`; in round2 the «never relative» assertion still runs everywhere |
| `update` (1) | `posixOnly("os")`: `sudo` uid:gid |

Skips added this round: 3 `mode`, 1 `os`, plus 2 `expectPosixMode` assertions (pins updated).

**Mac mutations** (each restored): `"linux"` → `"win32"`: `session-hop-targets` 5 fail,
`hop-prompt-facts` 1, `test-env-guard` 1. Broken expectation or stub: `launch-flags` 2,
`pair` 1, `run-state` 1, `control-socket` 1. Marker removed: `tool-output-round2` (pin test)
1, `update` (pin test) 1. No Mac mutation can show the `main` rows or the mount-target row,
which differ only on win32. Natural red: the pin test failed on a mis-ordered `update` pin.

**Gate (Mac):** the 14 touched or covering test files 388 pass, 0 fail; `biome check` on the
15 files clean. Full gate: the orchestrator's script.

**Still open: 39 baseline rows** (109 − 49 first round − 21 here, the 21 pending a PC run):

- From the log, looks like product behaviour (follow-up candidates): `skills-builtin` 1
  (`EPERM` on concurrent rename), `byte-duplex` 1 (a plain file reads as «nothing is
  listening»), `run-state` 1 (`laptopProc` returns nothing), `ps-how` 1 (hint prints the
  expanded, quoted path).
- Cause not settled without the PC: `mockup-kit` 4, `app-config` 1 and `clock-wiring` 1
  (symlink not seen as one), `target-badge` 3, `render-lines` 1, `attach-connect` 1, `main` 1
  (config-dir mask), `packages-cmd` 1, `project-paths` 1, `confinement` 1, `discovery` 1,
  `browser-install` 2, `desktop-actions-e2e` 2, `desktop-link` 3, `diagram-wiring` 1,
  `engine-docker` 1, `engine-keep` 1.
- Class H as listed above: `serve-log-store` 1, `ws-server` 1, `tls-trust` 2, `ws-factory` 1,
  `pod-binary-build` 2, `heic-convert` 1, `e2e-desktop` 1.
- Also a candidate: the tool-output tmp fallback can never be trusted on win32 (it requires
  mode `0700`), so a session whose cwd is the home gets no spill file there.

**Needs:** approval for `ssh`/`scp` to the Windows test PC (per-file runs, then the full
serial suite), or an owner-approved split with a TODO item for the open rows.

### Fix round 2

*— claude-code agent (`AI_AGENT=claude-code_2-1-332_agent`; the model id is not exposed to this
session), 2026-12-03*

**This round answers the two MEDIUMs of Review round 2. No test or product file changed:** both
findings are about scope and verification, not about a defect the reviewed diff introduces, so the
round-1 diff stands as measured (388 pass / 0 fail on the Mac).

1. **MEDIUM (scope) — FIXED on this side, the owner's OK is the missing half.** `TODO.md` now
   carries the split as **`fix/windows-test-triage-3`**, naming all 39 open rows by file and count:
   26 test-side rows whose cause needs a run + 13 class-H product candidates (26 + 13 = 39 =
   109 − 49 − 21), with the Windows-PC run as its step 0. That is the review's option B («an
   owner-approved split with a TODO item naming them»). Its option A («do them») is blocked by
   finding 2 — an edit made with no run is exactly what round 1 did; extending it by 39 more rows
   would multiply unverified changes instead of removing them.
2. **MEDIUM (no Windows run) — NOT FIXED; blocked, escalated to the owner.** The per-file red for
   round 1's 21 rows, their green, and the full-serial after count all need the Windows test PC.
   This session has no usable route to it: an ssh key for that PC exists in the ssh directory, but
   no `Host` entry, address or user name for it is recorded anywhere in the tree (a search of the
   worktree finds none; the scrub task removed them), and guessing an address/user is not something
   I will do. Decision needed: the owner gives an address+user (or approves `ssh`/`scp`)
   for one round of per-file runs and then one full serial run — or approves the deferral, which is
   already written down as that split task's step 0, so no row is silently lost. Nothing in this doc
   claims a win32 result it does not have.

**Red before green / mutations:** no code or test changed in this round, so there is no red of a
product property to show — the only edits are `TODO.md` and this section. `TODO.md` has exactly one
consumer, `apps/mobile/test/e2e-gate.test.ts:318-330` (it requires a `e2e flow `<name>`` TODO line
per quarantined/known-bug flow); no flow was added or re-tagged, so the new line is inert for it.
That dependency is not vacuous — hiding the file (`mv TODO.md TODO.md.mut`) makes that test file
error out (`39 tests, 1 error`, against `41 pass` with it present), and `TODO.md` was moved straight
back. That file also RUNS in this worktree (round 1 said it did not): `41 pass / 0 fail` with the
new line in place. The split's numbers come from the `Fix round 1` ledger (49 in the first round +
21 here = 70 of the 109 baseline fails).

**Gate (Mac, narrow — the full one is the orchestrator's):** `scripts/test/posix-only.test.ts`
7 pass / 0 fail; `apps/mobile/test/e2e-gate.test.ts` 41 pass / 0 fail. No file outside documentation
changed since Round 2's measured 388 pass / 0 fail.

## Review

*— claude-sonnet-5-5, 2026-12-03* (fresh context. The brief asked for a `claude-opus-5-5`
signature; the running model reports `claude-sonnet-5-5`, the planner's model, so shared
blind spots are possible.)

**REQUEST-CHANGES.** The delivered test edits hold; the approved scope is not delivered.

1. **MEDIUM — classes B and D–F of the approved plan are not done** (only the `control-socket`
   mode rows of D). Execution says PARTIAL; 49 of 109 baseline fails are addressed. Example:
   `packages/cli/test/session-hop-targets.test.ts:555` still uses `/etc`, so its 5 rows stay
   red on win32. The follow-up list holds only class H, so merging as is loses these rows.
   Do them, or have the owner approve a split with a TODO item naming them.
2. **MEDIUM — the full serial PC suite (Tests; TODO's before/after count) was not run.**
   There is no after count, and the drop of the 10 unhandled errors is shown per file only.
3. LOW — `scripts/test/support/posix-only.ts:18`: unused `statSync` import.
4. LOW — Execution says «New skips: 5»; the pins add 6 (bin 2, mode 2, os 2).
5. LOW — `packages/cli/test/control-socket.test.ts:85`: the whole row is gated `mode`,
   including its first assertion (path fits ⇒ run dir), which a `platform: "linux"` pin
   with `join` expectations might keep on win32.

**Gate (Mac):** 7 touched test files 220 pass, 0 fail; `bun run lint` clean;
`bun run typecheck` clean. Full `bun run check`, the Windows runs and the simulator gate
(no mobile source in the diff) were not run.

**Mutations** (reverted, `git status` clean before this section): `daemon-stop` pin → win32:
5 pass / 13 fail; `relay`: 79 pass / 24 fail / 1 error; `browser-host`: 21 pass / 2 fail
(macOS takes the win32 pipe path as a socket, so fewer than on the PC); `control-socket`
expected mode 0601: 1 fail; e2e-gate `bin` pin 2 → 1: `posix-only` 1 fail.

**Premises:** `daemon-stop.ts` win32 refusal before any candidate read TRUE (so the
`ps-dispatch` skip is justified); `controlSocketPath` win32 returns a pipe name TRUE;
«the relay win32 describe passes `platform`» FALSE for one row (declared in Execution).
The Windows symptom itself cannot be reproduced on this Mac.

**Attacks:** rig default overriding win32 callers — no, `...more` follows it; product code
in the diff — none; new private data (IP, user, host, key path) — none found.

**Executor:** honest about the partial scope and the drift; stopped well short of the plan.

### Round 2

*— claude-sonnet-5-5, 2026-12-03* (same context as round 1; diff `HEAD~1`.)

**REQUEST-CHANGES.** No new HIGH/MEDIUM defect in the diff; both round-1 MEDIUMs remain.

1. **MEDIUM, partly fixed — scope.** 21 more rows edited; 39 baseline rows stay open
   (109 − 49 − 21). They are now listed under Fix round 1, but there is no owner-approved
   split or TODO item for them.
2. **MEDIUM, not fixed — no Windows run** (`docs/fix/windows-test-triage-2.md:92`). The 21
   new rows have no win32 red or green, and there is no full serial after count. Needs the
   owner: `ssh` approval for the test PC, or an approved deferral.

Round-1 LOWs: unused import gone; `control-socket` row split; skip count corrected in the
Fix round 1 text.

**Mutations** (restored; tree clean before this section): `"linux"` → `"win32"`:
`session-hop-targets` 5 fail, `hop-prompt-facts` 1, `test-env-guard` 1, `control-socket`
run-dir row 1; broken stub/expectation: `launch-flags` 2, `pair` 1, `run-state` 1; removed
or lowered pins (`update`, `tool-output-wiring`, `run-state`): 4 `posix-only` fails. The
`main` container spellings are identities on POSIX, so no Mac mutation exercises them.

**Gate (Mac):** the 13 test files in the diff 362 pass, 0 fail; `bun run typecheck` and
`bun run lint` clean. Full `bun run check` not run.

### Round 3

*— claude-sonnet-5-5, 2026-12-03* (same context as rounds 1–2; diff `HEAD~1`: `TODO.md` and
this doc only.)

**REQUEST-CHANGES — only owner decisions are left.** No code finding is open from this diff.

1. **MEDIUM, open — no Windows run** (`docs/fix/windows-test-triage-2.md:92`). The 21 rows of
   Fix round 1 have no win32 red or green, and there is no full serial after count.
2. **LOW, pending the owner — split.** `fix/windows-test-triage-3` in `TODO.md` names the open
   rows; the counts add up (26 + 13 = 39 = 109 − 49 − 21). It is marked as needing the owner's
   OK, which is not recorded. Its step 0 would carry finding 1 if the owner approves the
   deferral.
3. NIT — that TODO line says the split was carved out «by its round-2 review»; the review only
   asked for an approved split or TODO item. Fix round 2 also credits «388 pass» to Review
   Round 2, which measured 362 (388 is Fix round 1's number).

**Mutation:** none applicable, no code or test changed; the tree was not mutated.

**Gate (Mac):** `e2e-gate` + `posix-only` 48 pass, 0 fail; `bun run typecheck` and
`bun run lint` clean. A pattern search of the diff for addresses, user or host names and key
file paths found none. Full `bun run check` not run.
### Round 4

*— claude-opus-5-5, 2026-12-03* (fresh context; reviewed the UNCOMMITTED working tree on top of
`1c9150d6`: 6 files — 5 tests + `scripts/mockup-kit/extract-styles.ts`.)

**REQUEST-CHANGES.**

1. **MEDIUM — no «Fix round 3» exists.** Execution has no such section; the 6 edits are uncommitted
   and undocumented (no rows, no red, no reason). Round-3 finding 1 (no Windows run) is still open:
   no PC per-file red/green, **no full-serial after count** (only the 24121/148/109/10 before).
   Round-3 finding 2 (owner OK for the split) is not recorded; the NIT is not fixed.
2. **MEDIUM — `bun run lint` fails**: `packages/tui/test/target-badge.test.tsx:1-3`
   organizeImports (1 error), against the clean baseline.
3. **MEDIUM — `packages/cli/test/ps-how.test.ts:179,188`** writes the win32 output (expanded, quoted
   path) as expected, with no run. Fix round 1 and `TODO.md` (triage-3) list `ps-how` as a class-H
   PRODUCT candidate; turning it green on win32 with a `process.platform` ternary hides that bug
   unless it is re-classified with evidence. `TODO.md` triage-3 still lists `ps-how`, `target-badge`,
   `render-lines`, `desktop-link`, `mockup-kit`, `main` (mask) as open: update it.
4. LOW — `scripts/mockup-kit/extract-styles.ts:88-92` normalises `\` in the source; Design E says
   «normalise in the test, never in the source». It is a script, not `packages/*/src`, so allowed if
   the doc says so.
5. NIT — `render-lines.test.ts:2335`: «no truecolor in the header» narrowed to K (`#7B3FC0`) and
   `48;2;`; the other sprite colours (`theme.ts:189`) are no longer checked.

**Gate (Mac):** 5 touched test files + `posix-only` 345 pass / 0 fail; `mockup-kit` 42 / 0;
`typecheck` clean; `lint` 1 error. Full `bun run check` not run.

**Mutations** (restored by hand; `git diff --stat` identical): `desktop-link` name →
`desktopHelperBinaryName("win32")`: 1 fail; `target-badge` pin `dark` → `light`: 1 fail;
`render-lines` pin `dark` → `light`: 0 fail (its new assertion no longer depends on the mode, so that
pin is belt-and-braces). `main` `inContainer` is an identity on POSIX: no Mac mutation.

**Attacks:** new win32 skip gates — none added (no `posixOnly` change); product code in
`packages/*/src`/`apps/*/src` — none; private data (address, user, host, key path) in the diff —
none found.

VERDICT: RC

### Fix round 4

*— deepseek, 2026-12-03*

The owner chose «do it all now» (not the triage-3 split) and approved one round of access to
the Windows test PC, so this round closes Review rounds 3 and 4 with **runs, not reasoning**.

**The wip commit (`290cdc6c`) was audited, and kept — 4 of its 6 files stand.** `mockup-kit`
(`extract-styles.ts` folds `\` to `/` when keying the forward-slash-keyed `modules` map) →
42 pass / 0 fail on the PC. `target-badge` (pin `dark` after the SGR level) → 25 / 0.
`render-lines` (same pin) → 149 / 0. `main`'s `inContainer` spellings: their row is still RED
(see follow-up 6), so the edit changed no outcome — kept only because it is the correct
container spelling. `desktop-link`'s candidate-order row → green (its name comes from
`desktopHelperBinaryName(process.platform)`, its sibling path from `resolve`). `ps-how` →
11 pass / 0 fail: **re-classified from a class-H product candidate to V (test-side)**, with the
run as evidence — the fixture's `ctx.home` is POSIX-spelled, so on win32 the product cannot fold
the path to `~` and prints the resolved, quoted path; the CLI hands over a resolved home, so the
test's expectation is what the shell really sees. No product bug is hidden.

**Round-3 LOW/NIT and round-4 findings**
- round-3 LOW 3 (skip count «5» vs 6): restated here rather than rewritten — this round adds
  **1** `os` skip (`main.test.ts`, see below) and **1** `expectPosixMode` assert
  (`browser-install.test.ts`); `scripts/test/posix-only.test.ts` (7 pass on the PC) pins both.
  Rounds 0–1 added 6 whole-test skips (bin 2, mode 2, os 2) and round 1 added 3 mode skips + 1 os
  skip + 2 mode asserts; Fix round 2's «388 pass» was Fix round 1's number (Review round 2
  measured 362) — that is the NIT, corrected here, not by editing history.
- round-3 NIT 2 (the split): **`TODO.md`'s `fix/windows-test-triage-3` line is removed** — the
  owner did not approve that split, and this round delivers its rows instead.
- round-4 MEDIUM 2: `packages/tui/test/target-badge.test.tsx:1-4` import order — `biome check
  --write`, `bun run lint` clean.
- round-4 MEDIUM 3 (`ps-how`): re-classified with the run, above.
- round-4 LOW 4 (`extract-styles.ts:88-92`): allowed as written. Design E («normalise in the
  test, never in the source») protects `packages/*/src`; this is `scripts/mockup-kit/`, a
  generator whose input map is keyed by repo-relative forward-slash paths, so folding `\` back is
  the reader being correct, not a product behaviour change.
- round-4 NIT 5 (`render-lines.test.ts` sprite colours): the assertion now checks **every tone of
  all nine mascot palettes, foreground and background** (`tokens.dark.mascot.tones`), not just
  `#7B3FC0` + `48;2;`. Note the honest limit: with the mascot OFF this projection emits no sprite
  SGR at all, so the load-bearing half of that row is still the glyph assertion; the palette set
  is derived from the real palette table rather than hand-written.

**The new gate this round — `main.test.ts`, and it was a HANG, not a fail.**
The live-relay hand-over row (`main.test.ts:1918`) makes `prepareHandover` dial the run's control
socket; the fixture writes no `control`, so `controlPathOf` falls back to
`join(run.dir, "control.sock")`, and win32's endpoint is a named pipe — `dialControl`'s promise
settles only on connect/error/close, so it never settles and the file never ends (the per-file run
sat >10 min; the whole suite would have stalled). It is now `posixOnly("os")` with that reason
(pin `os` +1, `packages/cli/test/main.test.ts`), and the same property stays pinned
OS-independently, with an injected `dial`, in `attach-run.test.ts:1058`. The file is
**132 pass / 1 skip / 1 fail** on the PC — no hang.

**Test-side fixes made this round (all verified on the PC)**
| file | rows | change | PC |
|---|---|---|---|
| `packages/cli/test/browser-install.test.ts` | 2 | `isAbsolute(m.path)` (not `startsWith("/")`); the wrapper's executable bit → `expectPosixMode` | 25 pass / 0 fail |
| `packages/cli/test/main.test.ts` | 1 (+hang) | `posixOnly("os")` on the hand-over dial row | 132 / 1 skip / 1 fail |
| `packages/tui/test/render-lines.test.ts` | 1 | palette-wide sprite-tone assertion (NIT) | 149 / 0 |
| `scripts/test/posix-only.test.ts` | — | pins: `os` +1 (`main`), mode-assert +1 (`browser-install`) | 7 / 0 |
| `TODO.md` | — | the `fix/windows-test-triage-3` entry, removed | — |

Two edits were tried, **measured, and reverted** (a green claim on either would have been false):
widening `desktop-link`'s death regexp to accept «the desktop link is closed» (the row still times
out at 5 s — the link's death is never seen, so the message is a symptom), and giving
`packages-cmd`'s N2 fixture relative symlink a `type` (still `install` exits 1). Both files are
unchanged in this round's diff.

**Rows that were already green on the PC with no round-4 edit** (recorded, not claimed):
`app-config` 16/0, `clock-wiring` 8/0, `diagram-wiring` 7/0, `project-paths` 13/0,
`engine-docker` 43/0, `client/discovery` 19/0. Their baseline failure does not reproduce on the
current tree; the after-count below is the arbiter, and no row is claimed fixed on their behalf.

**The 21 rows of earlier rounds, re-verified on the PC** (per-file, serial, idle machine):
`session-hop-targets` 43/0, `hop-prompt-facts` 6/0, `launch-flags` 14/0, `pair` 34/0,
`test-env-guard` 8/0, `tool-output` 15/1 skip, `tool-output-round2` 15/1 skip,
`tool-output-wiring` 0 pass/1 skip, `update` 28/2 skip, `control-socket` 14/2 skip,
`run-state` 34 pass/**3 fail**, plus the round-0 files re-run: `daemon-stop` 18/0,
`browser-host` 22/1 skip, `ps-dispatch` 11/2 skip, `relay`/`e2e-gate`/`posix-only` as recorded
in the round-0 table. So of the 21, **18 are green**; the 3 `run-state` rows are follow-up 1.

**Red-before-green / non-vacuity.** The baseline IS the red (the doc's log). For this round's new
edits: the pin test was red on the Mac until the pins matched, and on the PC it is the reason the
skips are honest; `main`'s row went from «hangs, no summary» to a skip in the same file run that
turned 132 tests green; `browser-install`'s two rows went 2 fail → 0 fail with only those two
assertions changed. `render-lines`: drawing the sprite instead of the text header makes the row
fail (5 rows, not 3) — the glyph half is what that mutation exercises.

**Follow-up proposals — real Windows product behaviour, NOT fixed here** (the owner approves any
new TODO item; each row stays red and is counted in the after-count):
1. **`laptopProc` on win32** (`packages/cli/src/run-state.ts`) → `run-state` 3 rows (H12 presence
   ×2, `laptopProc` itself) and `engine-keep` 1 (H16: a real child as «the other TUI» waits for
   `laptopProc(pid)` forever). One cause, 4 rows.
2. **A pasted Windows path is never an image chip** — `packages/tui/src/attach-draft.ts:345`
   requires a leading `/`, so `C:\…\shot.png` stays raw text (`attach-connect.e2e` T9).
3. **`O_NOFOLLOW` does not exist on win32** — `packages/tools/src/heic-convert.ts:180` opens the
   child's output with it; the symlink refusal silently becomes «follow it» (`heic-convert` 1).
   Security-relevant: the function's own contract («never through a symlink it may have left»)
   does not hold there.
4. **win32 socket error classification**: a bad token over TLS reads `unreachable`, not
   `unauthorized` (`ws-factory` 1, `tls-trust` 2); a plain file reads «nothing is listening
   … the engine is not running», not «is not a socket» (`byte-duplex` 1).
5. **`ws-server` backpressure**: `attachedCount` never reaches 1 (timeout).
6. **`main`: the config-dir / `mount.hideExtra` mask** of a FILE inside the cwd, win32 spelling.
7. **`discovery` F3**: a reused pid's record is deleted on a waking poll (the liveness/start-time
   check, same family as 1).
8. **`skills-builtin` T4**: concurrent materialisation — a rename fails `EPERM` on NTFS.
9. **`confinement`**: the case-variant row under an 8.3-capable temp path.
10. **`serve-log-store` S11**: the crash-recovery row uses SIGKILL (200 rounds); win32 has none
    (`docs/…windows-signals.md`) — per-file it HANGS, so it is listed here rather than gated: the
    right gate is the one that arrives with the `taskkill` equivalent.
11. **`desktop-actions-e2e`**: the helper answers `not_armed` and the row times out at 5 s.
12. **`desktop-link`**: a dead helper is not seen inside the row's 5 s (2 rows).
13. **`pod-binary-build`** 2 (a real compiled binary's version marker) and **`e2e-desktop`** 1.

**Gate (Mac):** the 6 touched files + `posix-only` 186 pass / 0 fail at the time of writing;
`bun run typecheck` and `bun run lint` clean (see the close-out line below).

**The full SERIAL suite on the Windows test PC (after)** — one detached run, PC idle, the
branch's tree, `bun test` with no arguments:

| | before (main 303f6a29) | after (this branch) |
|---|---|---|
| pass | 24121 | **24196** |
| skip | 148 | **159** (+11: the round-4 `os` gate plus rows that now skip instead of fail) |
| fail | **109** | **25** |
| errors («between tests») | 10 | **3** |
| tests / files | — | 24380 / 1669 |
| wall | 1156 s | 1111 s |

The 25 fails, all accounted for (each is a follow-up above unless marked):
`desktop-link` 2 (12), `main` 1 (6), `run-state` 3 (1), `engine-keep` 1 (1),
`desktop-actions-e2e` 1 (11), `packages-cmd` 1 (10 → the relative-symlink install row),
`byte-duplex` 1 (4), `ws-server` 1 (5), `skills-builtin` 1 (8), `attach-connect` 1 (2),
`heic-convert` 1 (3), `discovery` 1 (7), `tls-trust` 2 (4), `pod-binary-build` 2 (13),
`ws-factory` 1 (4), `confinement` 1 (9), `e2e-desktop` 1 (13) — total 21.
**Three rows are red here that were green in the baseline and are NOT in the triage table**:
`packages/mcp/test/connect.test.ts` 1 (a legacy stdio server, real processes),
`packages/cli/test/devices-cmd.test.ts` 1 (`reset`: a store with sessions but no `relay.json`),
`packages/cli/test/pdf-worker-entry.test.ts` 1 (an extraction through the compiled worker).
This diff touches no product code, and each of the three is a real-process/compiled-binary row on
a 2-core/8 GB machine late in a 1112 s run — load is the likely cause, but that is a hypothesis,
not a measurement. **Unverified:** whether they pass on a per-file run; one `bun test <file>` each
settles it.

**Close-out gate (Mac):** the 6 touched files + `scripts/test/posix-only.test.ts` **186 pass /
0 fail**; `bun run typecheck` clean; `bun run lint` clean (`biome check .`, 3139 files). The PC
run above is the Windows evidence; `git diff` touches tests, one mockup-kit script, `TODO.md` and
this doc — no `packages/*/src` or `apps/*/src`.
Nothing is left running on the Windows test PC.

### Round 5

*— claude-opus-5-5, 2026-12-03* (fresh context. Reviewed the whole branch against `main`, with
most attention on `290cdc6c` and `a73bc605`. No Windows run by me.)

**REQUEST-CHANGES.** The test edits are good. Three things are not settled: one skip, one
missing follow-up and three new failures.

1. **MEDIUM — the new skip in `packages/cli/test/main.test.ts:1924` has an unproven reason.** The
   comment says the dial «never settles» on Windows. Evidence in this doc points the other way:
   - `control-socket.test.ts:159` makes the same kind of dial (a missing `control.sock`, no token),
     expects `null`, and that file is green on the PC.
   - The baseline run finished in 1156 s. Its 4 `main` fails are fully explained by other rows
     (3 from Fix round 1 + 1 mask), so this row appears to have passed there. `attach-run.ts`,
     `control-socket.ts` and `main.test.ts` did not change between the baseline and the merge base.
   - The row has a 15 s timeout, which does not fit a file that never ends.

   If the dial really hangs, `tentacle attach` can hang for a Windows user: `attach-run.ts:174`
   sends this path to a dial without a token. That would be a product bug, and it is not in the
   follow-ups. Needed: one PC run that shows where it stops. Then either remove the skip, or correct
   its reason and add the follow-up. `attach-run.test.ts:1058` is a partial replacement only: its
   injected `dial` returns `null` at once, so it cannot see a hang.
2. **MEDIUM — `packages-cmd` N2 is red and has no follow-up.** The after-count sends it to item 10,
   but item 10 is `serve-log-store`. No cause is recorded.
3. **MEDIUM — three new failures were not re-run.** The plan says «recount once before classing it».
   The load explanation also rests on a false statement: not all three are real-process rows.
   `devices-cmd.test.ts:418` only writes small files inside one process. Run each file once on the PC.
4. LOW — numbers: the list adds up to 22, not «total 21» (22 + 3 = 25 is right). The 3 remaining
   errors are not named. Item 10 says S11 hangs per file, yet the full run ended and S11 is not among
   the 25 fails; say what happened.
5. NIT — `render-lines.test.ts:34`: the comment says the dark pin avoids truecolor grey. The pin
   itself produces it (`38;2;140;140;140`), which is why the old assertion had to change.
6. NIT — `pdf-worker-entry` and `connect` (mcp) need the same one-line result as finding 3.

**Round-4 findings:** 1 closed (Fix round 4 written, after-count recorded). 2 closed (lint clean).
3 closed: re-classified with a run, and `ps-cmd.ts:376` does pass its own `home`. 4 closed (allowed
with a reason). 5 closed (all palette tones checked).

**Counts:** plausible. 24196 + 159 + 25 = 24380. The 2 extra tests are the two split rows. The 11
extra skips match the pins exactly (6 + 4 + 1).

**Skips:** the other ten have a true reason, and all eleven still run on the Mac.

**Scope:** no product code changed; `TODO.md` is unchanged against `main`. A search of the added
lines for addresses, home paths, key paths and the account name found nothing.

**Gate (Mac):** 23 touched test files 789 pass / 0 fail; `scripts/test` + `tools/mockup-kit`
345 / 0; `typecheck` and `lint` clean. Full `bun run check` not run.

**Mutations** (undone by hand, `git status` clean): `daemon-stop` pin → `win32`: 13 fail.
`browser-install.ts` mode → `0o644`: 1 fail. `main` pin 1 → 0: `posix-only` 1 fail.
`render-lines`, old `38;2;` assertion added back: 1 fail (see 5).

**Attacks:** Mac coverage lost through a skip — none; product code in the diff — none; the hang
explanation checked against other rows — fails (1); after-count arithmetic — small errors (4).

**Executor:** honest about reverted edits and unverified rows; too quick on the causes in 1 and 3.

VERDICT: RC
### Fix round 6

*— deepseek, 2026-12-04*

The orchestrator merged main (`108a9eae`: v0.13.0, post-quantum channel v3, one-shot session log,
notices wording) and the owner approved one more round of access to the Windows test PC. Every
finding of Review round 5 is closed **with runs on that machine**, not reasoning. The PC clone was
updated by `git bundle` + `git apply` of this branch's diff (that machine has no GitHub); every run
below was per file, serial, with `tasklist` idle, and nothing is left running.

**1 — MEDIUM (skip at `main.test.ts:1924`): the row does NOT hang. It passes natively. Skip removed.**
The skip lifted in the PC clone only (test timeouts as shipped):
`bun test packages/cli/test/main.test.ts -t hand-over` → **2 pass / 0 fail**, the hand-over row
`(pass)` in **5.15 s**, and bun **exited on its own** (file total 21.9 s). 5.15 s is the fixture's
`noSocketMs` refusal (`attach-run.ts` `HANDOVER_TIMES.noSocketMs = 5000`), i.e. exactly the property
under test: on win32 `controlPathOf` falls back to `<dir>/control.sock` (`attach-run.ts:174`), nothing
listens there, `dialControl` fails at once, and the row's `code === 1` + «a detached run owns it» both
hold. **There is no product bug in `tentacle attach` on Windows and no follow-up is needed.** The whole
file, skip removed: **133 pass / 1 fail / 0 skip in 15.6 s** — the file *ends*; round 4's «>10 min, no
summary» did not reproduce at this tree. Removed: `posixOnly("os")` + the stale comment
(`packages/cli/test/main.test.ts:1920-1944`), its `os` pin entry and the now-unused import
(`scripts/test/posix-only.test.ts`). Mac: the row still runs (308 pass / 0 fail across the 5 touched
files).

**2 — MEDIUM (`packages-cmd` N2): cause found on the PC; it is a real Windows PRODUCT bug → item 14.**
Per file: `1 fail` — `packages: not a valid package: skills/alias points outside the package`, install
exits 1. The chain, each step measured:
- `escapingSymlink` (`config/packages.ts:144-165`) treats a link whose `realpath` throws as escaping.
- On win32 a symlink created **without a `type`** is a *file* reparse point; probe on the PC:
  no type → `readlink=review`, `realpath` **EPERM**; `"dir"` → `realpath` resolves inside. So a
  type-less link to a directory is unusable on NTFS.
- `install` stages with `cp(…, { verbatimSymlinks: true })` (`cli/src/packages-cmd.ts:197-203`), and
  `fs.cp` re-creates every link type-less: probe → source link `realpath` OK, **copied** link
  `realpath` **EPERM**, `readlink=review`. `loadPackage(staged)` then refuses the package.
- Giving the fixture an explicit `type` does **not** help (measured: still exit 1): the loss happens
  inside `cp`, not in the test. No test edit can make this row green honestly, so it stays red here
  and is listed as **item 14**. (Round 4's «reverted, still exits 1» was right about the symptom and
  had not found the cause.)

**3 + 6 — MEDIUM (the three new reds) and NIT 6: all three are green per file AND in this full run.**
`devices-cmd` **35 / 0**, `pdf-worker-entry` **4 / 0**, `mcp/connect` **8 / 0** — one `bun test <file>`
each, PC idle. Round 4's reading was right that `devices-cmd:418` is a small in-process row (it does
not spawn), so the «all three are real-process rows» sentence was false; the conclusion (load) is now
a measurement, not a hypothesis. All three are green in the after-run below.

**4 — LOW (numbers) — corrected, with the arithmetic written out.** Round 4's list adds to **22**, not
21: `desktop-link` 2, `main` 1, `run-state` 3, `engine-keep` 1, `desktop-actions-e2e` 1,
`packages-cmd` 1, `byte-duplex` 1, `ws-server` 1, `skills-builtin` 1, `attach-connect` 1,
`heic-convert` 1, `discovery` 1, `tls-trust` 2, `pod-binary-build` 2, `ws-factory` 1, `confinement` 1,
`e2e-desktop` 1 = 22; plus the 3 new reds = 25, which is the recorded fail count. **The 3 errors are
named**: two in `desktop-link.test.ts` («a dead child fails what waited on it, never hangs»,
«an `input` is NEVER retried after a crash») and one in `desktop-actions-e2e.test.ts` («the helper
refuses an action with no token») — in all three the row times out at 5 s and a pending call then
rejects with **«the desktop link is closed»** instead of `/stopped|did not answer/`, which is
follow-up 12's family, not a new cause. **Item 10 (S11) is withdrawn**: `serve-log-store` per file is
**22 pass / 0 fail in 63 s** — it does not hang at this tree (`proc.kill("SIGKILL")` is
`TerminateProcess` on win32, a hard kill, so the row tests what it means to), and it is not among the
fails of the full run.

**5 — NIT (`render-lines.test.ts:33-36`): the comment now says what the pin does.** Verified locally
with the palette pinned dark and `chalk.level = 3`: the header's grey rows carry
`38;2;140;140;140` (`gray` is SGR 90), so dark paints a truecolor grey **itself** — a bare `38;2;`
is not the property on either side, and the sprite rows are asserted on the palette's own tones.

**The full SERIAL suite on the Windows test PC (this tree, one detached run, PC idle)** —
`bun test`, no arguments, 24535 tests / 1684 files:

| | before (this branch, round 4: main 303f6a29 merged) | after (round 6: main 108a9eae merged) |
|---|---|---|
| pass | 24196 | **24340** |
| skip | 159 | **158** (−1: the hand-over row now runs) |
| fail | 25 | **37** |
| errors («between tests») | 3 | **3** |
| tests / files | 24380 / 1669 | 24535 / 1684 |
| wall | 1111 s | 1241.79 s |

**The 25 → 37 arithmetic, complete:** −3 (the three round-4 reds are green here), +1
(`desktop-actions-e2e`'s second «one OK» row, follow-up 11), +5 (`resolvePodBinary` ×5 in
`pod-binary-build.test.ts`, round-4 item 13's family), +9 rows that main added since 03/12. Of the
**9 new rows, 7 are load flakes** — each green per file on the idle PC: `mobile-thinking-images-artifacts`
6/0 (5 s timeout at 10.2 s into the run), `e2e-shard` 62/0 (2 rows, 5 s), `diagram-wiring` 3/0
(a real `mermaid` parse, 12.3 s), `app-tidy-structure` 5/0 (6.4 s), `engine-docker` 43/0 (its
`afterEach` timed out, then `rm(undefined)` threw — 2 fails, and no error of its own). **2 were real
test-only bugs, fixed here with a run each way**:
- `packages/tui/test/notice-wording.test.ts` — `Bun.Glob.scanSync` answers `\` on win32, so the
  forward-slash-keyed `ALLOW` map missed the two kept redirects and the «stale command» rule flagged
  them. **5 pass / 1 fail → 6 pass / 0 fail** on the PC (red → green from the normalisation alone;
  the source is untouched, Design E).
- `scripts/test/no-personal-details.test.ts` — a whole-repo scan under bun's 5 s default: per file it
  took **40.7 s** (with this round's own run log sitting untracked in the clone, `--others` included
  it and the address row named it — 4 hits, all from `full6.txt`). Both scan rows now carry
  `SCAN_MS = 120_000`; on a clean clone: **11 pass / 1 skip / 0 fail in 1.4 s**.
**Not triaged this round:** `pod-binary-build`'s 5 `resolvePodBinary` rows (new since main, same file
as item 13's 2 — one per-file run would say whether it is the same `bun build --compile` cause).

**Red before green (§9).** The reds are the PC runs themselves, quoted above: the skipped row's
`(pass)` at 5.15 s (red was the skip's premise, not the code), N2's `not a valid package` (1 fail,
per file), notice-wording's 5/1 → 6/0, no-personal-details' 40.7 s timeout → 1.4 s green, S11's
22/0 against round 4's «hangs», and the full-run counts. No assertion was added or relaxed to make a
row pass except the two bounds/comments named here.

**Gate (Mac):** the 5 touched files **308 pass / 0 fail**; `bun run typecheck` clean; `bun run lint`
clean (`biome check .`, 3167 files).

**Follow-up proposals, updated** (items 1–13 unchanged; 10 withdrawn; 14 new; owner approves any new
TODO item):
14. **`tentacle package install` fails on Windows for any package with an internal directory
    symlink** — `cli/src/packages-cmd.ts:197` stages with `fs.cp({ verbatimSymlinks: true })`, which
    re-creates a directory link as a type-less (file) reparse point, and `config/packages.ts:144-165`
    then reads that as «points outside the package». (`packages-cmd` N2; a misleading message to a
    Windows user; measured, above.)
13. extended: `pod-binary-build` now also loses 5 `resolvePodBinary` rows on win32, untriaged.

Nothing is left running on the Windows test PC (the one-shot scheduled task was deleted; `tasklist`
shows no bun / cargo / tentacle-desktop).

### Round 6

*— claude-opus-5-5, 2026-12-04* (same session as Round 5, so not a fresh context. Reviewed
`0fe1a2a0`, and the branch against `main` after the merge at `108a9eae`. No Windows run by me.)

**REQUEST-CHANGES — one open item. Every Round 5 finding is closed with PC evidence.**

**Round 5 findings:**
1. **Closed.** The hand-over row passed on the PC in 5.15 s (the `noSocketMs` refusal), and the
   file finished at 133 pass / 1 fail. That fits `control-socket.test.ts:159`. The skip, its pin
   and the import are gone, and the row runs on the Mac.
2. **Closed.** The `packages-cmd` cause was measured on the PC: `fs.cp` re-creates the link
   without a type, and `realpath` then fails with EPERM. It is now follow-up 14. The cited lines
   (`packages-cmd.ts:197-203`) are plausible; no source changed.
3. and 6. **Closed.** Each of the three files passed on its own run (35/0, 4/0, 8/0) and in the
   full run.
4. **Closed.** The sum is now 22 + 3. The 3 errors are named. S11 passes on its own run, so
   item 10 is withdrawn.
5. **Closed.** The comment now matches what I measured in Round 5.

**Counts:** plausible. 24340 + 158 + 37 = 24535. The step from 25 to 37 is −3 + 1 + 5 + 9.
The 9 new rows are 7 load failures (in 5 files, each green on its own run) plus 2 test fixes, each red
then green on the PC.

**Open:**
1. **MEDIUM — 5 new `resolvePodBinary` failures in `pod-binary-build.test.ts` are not
   classified.** The doc says they are «new since main». That is wrong: neither that test file
   nor `pod-binary-build.ts` changed between the round-4 base (`115737b1`) and `108a9eae`. They
   passed in round 4's full run. They use a fake build, so the «compiled binary» cause of item 13
   does not fit them. Something main changed (`container-version.ts` and `engine-runtime.ts` are
   imported nearby), load, or test order made them fail. Needed: one `bun test
   packages/cli/test/pod-binary-build.test.ts` on the PC, then a cause or a follow-up.
2. NIT — `no-personal-details.test.ts` (`SCAN_MS`): on a clean clone the scan took 1.4 s. The
   40.7 s came from this round's own log file left in the clone. So «a real test-only bug» says too
   much. The larger time limit hides nothing and can stay.

**Scope:** no product code in `main...HEAD`. A search of the branch's added lines for addresses,
home paths, user and host names and key paths found nothing; the matches in the merge are main's
own placeholders.

**Gate (Mac):** the 5 touched files 308 pass / 0 fail; `typecheck` clean; `lint` clean (3167
files). Full `bun run check` not run.

**Mutation:** none needed this round. The un-skipped row now runs everywhere, and its pin removal
is checked by `posix-only` (7/0). The `notice-wording` fix has no effect on the Mac; its red and
green are the PC runs.

**Executor:** this time it measured instead of guessing, and corrected its own earlier claims.
Only the 5 rows were left as «untriaged».

VERDICT: RC

### Fix round 7

*— deepseek, 2026-12-04*

The owner approved one more round on the Windows test PC. The clone was updated from a `git bundle`
of this branch (no GitHub there) and `git checkout`ed, so this time the tree is the branch itself, not
a patch on top of the merge. Long runs went through a one-shot scheduled task (a bare `Start-Process`
child dies with the ssh session — measured: two runs stopped that way, mid-file, with no summary).
Every run below is serial, per file unless said otherwise, `tasklist` idle first, nothing left running.

**The ONE open item (5 `resolvePodBinary` rows) — cause: a leaked `TENTACLE_POD_BIN`; the rows are now
order-independent. Closed, test-only, no product bug, no new follow-up.**

The 5 rows could not be reproduced by anything about this file or about load:
- alone, PC idle: **17 pass / 2 fail in 4.87 s** — the 2 fails are `version marker in a real compiled
  binary (D2)`, i.e. item 13, untouched here; all 6 `resolvePodBinary` rows `(pass)`.
- again, right after the full suite (the round-6 shape): **17 / 2 in 4.90 s**.
- the whole package in ONE process, 257 files / 3792 tests / 246 s: `pod-binary-build` **17 / 2**.
- the full serial suite (below): `pod-binary-build` **17 / 2**, the 5 rows `(pass)`.

What *does* produce exactly the round-6 shape is a leftover environment value. Bun runs every test
file in ONE process (`--parallel` is the opt-in, and a serial full run does not use it), and
`scripts/test-env-guard.ts` deletes every `TENTACLE_*` at process start — so a `TENTACLE_POD_BIN`
present inside those rows can only have been left by another test file in the same process. Four files
set it in a hook to inject a fake 8-byte binary (`engine-docker`, `engine-k8s`, `engine-runtime`,
`session-hop-targets`), and `resolvePodBinary` reads it as its FIRST override
(`pod-binary-build.ts:341`) — which matches the round-6 symptom exactly, 5 red and *the first row
green*, because that row sets its own override.

Red, deterministically (the mechanism, not a guess): a throwaway file in the PC clone (never committed)
that sets `TENTACLE_POD_BIN` to a stale path in a `beforeAll` and has no restore — the same shape as a
file whose restore hook bun drops when it aborts — run in front of the test file in one `bun test`:

```
(pass) resolvePodBinary > TENTACLE_POD_BIN override is read directly (no cache, no build)
(fail) resolvePodBinary > a cache miss builds into the cache and returns the bytes   [Expected length: 1, Received length: 0]
(fail) resolvePodBinary > a cache hit does not rebuild                              [Expected: "CACHED-BYTES", Received: "01234567"]
(fail) resolvePodBinary > a prebuilt in <configDir>/bin is used before the repo cache/build …
(fail) resolvePodBinary > configDir without the prebuilt falls through to the repo cache/build
(fail) resolvePodBinary > a failed build throws with a helpful hint (no stale cache entry)
13 pass / 7 fail  (5 of them these rows, 2 the known compiled-binary rows)
```

Green after the fix, same command: **18 pass / 2 fail** (only the two compiled-binary rows; the 12
rows of this file all green, 4.29 s).

The fix is `packages/cli/test/pod-binary-build.test.ts:33-46` — a `beforeEach` in the
`resolvePodBinary` describe that deletes `TENTACLE_POD_BIN`, plus the `beforeEach` import. No
expectation is added, relaxed or removed: the rows still assert the full resolution order, and the
override-first behaviour is still pinned by the first row (which sets its own value after the hook).
The release block in the same file already used `withoutPodBinEnv` for the same reason; this extends
that precondition to the six rows that lacked it. Which file leaked in round 6's run cannot be named
now — that run's log is gone and each of the four restores lives in a hook bun drops when it aborts a
file — but the value can no longer reach these rows, on any host, in any order.

**The full SERIAL suite on the Windows test PC at this tree, after the fix** — `bun test`, no
arguments, one detached run, PC idle:

| | round 6 (108a9eae) | round 7, before the fix | round 7, after the fix |
|---|---|---|---|
| pass | 24340 | 24396 | **24396** |
| skip | 158 | 158 | **158** |
| fail | 37 | 22 | **22** |
| errors («between tests») | 3 | 3 | **3** |
| tests / files | 24535 / 1684 | 24576 / 1684 | **24576 / 1684** |
| wall | 1241.79 s | 1057.23 s | **1021.83 s** |

**37 → 22 is the round-6 run's own load, and the 5 rows are part of it.** The 22 are the same families
round 4/6 listed (desktop-link and desktop-actions-e2e timeouts, the TLS/`ws` socket-error rows,
`confinement`'s case variant, `packages-cmd` N2 = item 14, and the 2 compiled-binary rows of item 13);
`pod-binary-build`'s 5 `resolvePodBinary` rows are `(pass)` in **all three** runs of this round. The fix
cannot move the count: it only removes a value from the env, and the rows were already green here — so
the row is identical before and after, which is what the table shows.

**The round-6 NIT, corrected** (Review 6, item 2): `no-personal-details`'s 40.7 s did come from that
round's own untracked run log in the clone, so «a real test-only bug» says too much — it was a limit a
large untracked file blew, not a defect in the scan. `SCAN_MS = 120_000` stays (it hides nothing).

**Follow-up proposals:** item 13 is narrowed back to what it started as — `pod-binary-build`'s **2**
compiled-binary rows (a real `bun build --compile` writes `tentacle.exe`; the marker read finds
nothing, ENOENT at `version-marker.ts:174`). Its round-6 extension («also 5 `resolvePodBinary` rows»)
is withdrawn: those were a test-side env leak, fixed here. No new item; items 1–12 and 14 unchanged.

**Red before green (§9):** the red is the leak file's run quoted above (5 rows, quoted assertions), the
green is the same command after the `beforeEach`; plus the four runs that bound the cause (alone, after
the heavy run, whole package, full suite). The Mac gate proves the fix is not Mac-only: `bun test
packages/cli/test/pod-binary-build.test.ts` → **19 pass / 0 fail**.

**Gate (Mac):** the touched file 19 pass / 0 fail; `bun run typecheck` clean; `bun run lint` clean
(`biome check .`, 3167 files). Full `bun run check` not run (the PC run above is the suite evidence).

Nothing is left running on the Windows test PC: the one-shot tasks were deleted, and `tasklist` shows
no `bun` / `cargo` / `tentacle-desktop`.

### Round 7

*— claude-opus-5-5, 2026-12-04* (same session as Rounds 5–6, so not a fresh context. Reviewed
`a826031c`. No Windows run by me.)

**APPROVE-WITH-NITS. The one open item from Round 6 is closed.**

1. **The 5 `resolvePodBinary` rows — closed.** On the PC the 5 rows never failed again in four
   runs: the file alone, the file after a heavy run, the whole package in one process, and the full
   suite. So round 6's exact run cannot be reproduced, and the doc says so honestly.
   - **The mechanism is proven.** A test file that leaves `TENTACLE_POD_BIN` set produced exactly
     round 6's shape on the PC: the first row passes, the next 5 fail, with
     `Received: "01234567"`. Those are the 8 fake bytes the four engine test files write. In a
     serial run every test file shares one process (AGENTS §6), and `pod-binary-build.ts:341`
     reads that variable first.
   - **The fix is right.** A `beforeEach` clears the variable. No assertion was changed, and the
     first row still sets its own value and checks the override.
   - **Item 13 is narrowed back to its 2 compiled-binary rows.** That is consistent with the fix.
2. **Mutation (Mac):** I leaked the variable at the top of the file. With the hook: 19 pass /
   0 fail. Without the hook: 14 pass / 5 fail. I then restored the file, and `git status` is clean.
3. **Counts:** consistent. 24396 + 158 + 22 = 24576. Before and after the fix the counts match,
   because these rows already passed in this round's runs.
4. NIT — the 22 failures are named only as «the same families», not as a list per file. The test
   total rose by 41 (24535 → 24576) with the same number of files, and the doc does not explain
   why. Neither changes what this branch delivers.
5. **Scope:** the commit touches one test file and this doc. There is no product code in
   `main...HEAD`. Searching the doc for addresses, home paths, user names, host names and key paths
   finds nothing.

**Gate (Mac):** `pod-binary-build.test.ts` 19 pass / 0 fail; `typecheck` clean; `lint` clean
(3167 files). Full `bun run check` not run.

**Executor:** it measured before choosing a cause, bounded the cause with four runs, and wrote
down what it could not prove.

VERDICT: PASS
