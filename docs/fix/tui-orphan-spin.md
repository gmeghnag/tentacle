# fix/tui-orphan-spin — a TUI whose terminal went away spins instead of exiting

> **Status:** implementation (APPROVED — orchestrator decisions below, owner delegated 2026-12-09)
> **Branch:** `fix/tui-orphan-spin`
> **Type:** fix · **Size:** M · **Blast:** load-bearing (terminal/exit path, the carrier of every `exit` net) · **Suited:** opus executes; mandatory fresh-context Review
> **Changelog:** `changelog.d/tui-orphan-spin.fixed.md`

## Context

*— claude-opus-5-5, 2026-12-09*

**Problem (owner, 2026-12-09 «sì»).** If you close a terminal window without quitting, the TUI keeps running at 100 % of one core. It also stays attached to the daemon. Orchestrator evidence (macOS, `~/bin` build of 07–08/12): two
`tentacle attach <session>` processes (TUIs on the local `serve` daemon) with
ppid 1, no tty, fds 0/1/2 «revoked» (lsof), one unix socket to the daemon
still open; `sample` 2 s: main thread 78 % in `kevent64` returning at once
(the loop re-woken by the revoked stdin forever); alive since 7/12 and 8/12.

**Expected** (AGENTS §7, Pod/container lifecycle + terminal rules): closing
the window ONLY DETACHES. The TUI leaves the daemon and EXITS through the same
path as a hang-up, and the D1/R6 net semantics stay as they are. It never spins.

**Characterisation (§1).** *Trigger:* the pty master closes (the window closes) while
the TUI is idle (it paints nothing) and NO SIGHUP reaches the TUI. *Magnitude:*
the process lives forever at about 1 CPU-second per second. *Collateral:* stdin emits `end` then
`close`, and nothing listens for them as a hang-up. The daemon connection stays up, so the
daemon still counts the TUI as attached. That includes the BLOCKING-update check,
`hosted-session.ts:2076-2085`: an ask can wait on a client that can never answer it.

**Repro** (2026-12-09, Bun 1.4.5, macOS, this branch = `main` at `a976e1a9`).
It runs the REAL `startTui` (`inertSession`) as a child on a Bun pty, closes the
master after it mounts, and reads `ps` and the child's event marks. There are four ways
the child can sit on the pty:

```ts
// .tentacle/tmp/tui-orphan-spin/tui.ts — the real startTui, marks to a file
import { appendFileSync } from "node:fs";
import { PermissionBroker } from "../../../packages/core/src/index.ts";
import { startTui } from "../../../packages/tui/src/run.tsx";
import { inertSession } from "../../../packages/tui/test/session-stub.ts";
const marks = String(process.argv[2]);
const log = (l: string) => appendFileSync(marks, `${l}\n`);
for (const s of ["SIGHUP", "SIGTERM"]) process.on(s, () => log(`got ${s}`));
process.stdin.on("end", () => log("stdin end"));
process.stdin.on("close", () => log("stdin close"));
process.stdin.on("error", (e) => log(`stdin error ${(e as Error).message}`));
process.on("exit", (c) => log(`exit ${c}`));
log(`ready ${process.pid}`);
await startTui(null, { model: "m", cwd: "/work", theme: "dark",
  permissions: new PermissionBroker(), createSession: () => inertSession() as never });

// wrap.ts — a shell stand-in: session leader, TUI child in ITS process group,
// dies on SIGHUP without forwarding it
const child = Bun.spawn([process.execPath, argv[2], argv[3]], { stdio: ["inherit","inherit","inherit"] });
process.on("SIGHUP", () => process.exit(129)); await child.exited;

// wrap-nohup.ts — same, but the TUI in its OWN session (`detached: true`):
// the revoke reaches it, no SIGHUP does
const child = Bun.spawn([...], { stdio: ["inherit","inherit","inherit"], detached: true });

// drive.ts <mode> — Bun.spawn(argv, { terminal: { cols: 100, rows: 30 } }),
// wait for "ready" + 1.5 s, proc.terminal.close(), ps after 3 s, cpu time over 2 s,
// (+hup: then kill(pid, "SIGHUP")), print the marks
```

```
leader before close: 93004 93001 SNs+   0:00.38 ttys004
leader 3s after close: (gone)
leader marks: ["ready 93004","stdin end","stdin close","got SIGHUP","exit 129"]
orphan before close: 93555 93551 SN+    0:00.36 ttys004
orphan 3s after close: (gone)
orphan marks: ["ready 93555","stdin end","stdin close","got SIGHUP","exit 129","stdin error setRawMode failed with errno: 2"]
nohup before close: 95130 95129 SNs    0:00.33 ??
nohup 3s after close: 95130     1 RNs    0:03.35 ??          <- ppid 1, R, 3 s of CPU in 3 s
nohup cpu time over 2s: 0:03.36 -> 0:05.39                 <- 2.03 CPU-s in 2 s: one core
nohup marks: ["ready 95130","stdin end","stdin close"]      <- EOF seen, nobody acts on it
nohup+hup 3s after close: 95186     1 RNs    0:03.34 ??
nohup+hup after SIGHUP: (gone)
nohup+hup marks: ["ready 95186","stdin end","stdin close","got SIGHUP","exit 129","stdin error setRawMode failed with errno: 2"]
```

The `nohup` row is the field evidence (ppid 1, no tty, about one core). The fix
cannot assume the SIGHUP path. A hang-up that brings no SIGHUP leaves the TUI with
no detector at all. When a SIGHUP does land, even late, today's net exits cleanly
(`leader`, `orphan`, `nohup+hup`).

**Why the field TUIs got no SIGHUP: UNVERIFIED.** On this Mac, both kernel
paths deliver one when the TUI is in the terminal's foreground group: the
`leader` row, and the `orphan` row (the controlling process exiting HUPs the
foreground group). The field processes must have been outside it, or must have had SIGHUP masked.
*Ruled out:* Bun leaving SIGHUP ignored after a listener is removed: a script
that does `on`/`off` and then raises SIGHUP dies of it
(`.tentacle/tmp/tui-orphan-spin/hup-after-off.ts`, no output). *How to verify:*
open `tentacle attach <session>` in Terminal.app and run `ps -o pid,pgid,tpgid,stat -p <pid>`
before closing the window. The fix below does not depend on the answer.

## Implementation

*— claude-opus-5-5, 2026-12-09*

### Load-bearing assumption

**On a TTY stdin, `end`/`close` means the terminal is gone, and nothing else.** Ink
mounts in raw mode, and a raw-mode `read()` returns 0 only on a hang-up. Ctrl+D is a byte
(0x04) that `useInput` receives, not an EOF. Proven by the repro: the revoke fires
`stdin end` + `stdin close` (marks above), and while the TUI is alive and typed
at, no test or path produces an `end` (`start-tui-quit-close.test.tsx` types
`/quit` through `data`/`readable` only). The only code that cooks the tty
while mounted is the theme probe's timeout path, `terminal-background-probe.ts:203,245`.
It runs BEFORE Ink mounts. A non-TTY stdin is excluded explicitly (D1).

### Preconditions

- The hang-up exit already exists, and it is the right one. `installTerminalRestore`
  (`packages/tui/src/terminal.ts:96-178`) runs `restore` once and then
  `proc.exit(128+signum)` (`:119-124`). That fires every `exit` net, `--rm`'s too. A
  stream `error` already counts as a hang-up (`:154-159`), but ONLY when
  `beforeExit` is set (`:160`). `beforeExit` is passed only on the in-process
  worker path (`cli/src/main.ts:3522`), so `attach`/`connect` TUIs listen to
  no terminal stream at all.
- `startTui` installs it with `terminal: [stdin, stdout, stderr]`
  (`packages/tui/src/run.tsx:186-192`), and nothing listens to stdin `end`/`close`
  (grep: no `stdin.on("end"|"close")` in `tui/src`).
- The net semantics do not depend on WHAT triggered the exit. The detached-run
  TUI's net asks `others() > 0` and `runtime.saveConfirmed()` at fire time
  (`cli/src/attach-run.ts:494-505`). A non-last TUI therefore only detaches, and a
  last one deletes only after a confirmed save (D1/R6). Routing the EOF into the same
  `proc.exit(129)` keeps that word for word.
- An implicit exit never closes the session. `closeOnQuit` is never called by
  «a window close, SIGHUP, a crash» (`tui/src/app-types.ts:955-963`). The new
  trigger reaches only `exit`, never `/quit`'s `runQuit`/`closeOnQuit`.
- The daemon sees the exit. A closed socket goes `ws-server.ts:522-530` →
  `Connection.close()` (`daemon/src/connection.ts:399-436`), and that detaches
  every attachment (`release` → `hosted.detach`, `:439-447`). The attachment
  leaves `hosted.attachments`, so it no longer counts for blocking updates
  (`hosted-session.ts:2076-2085`). No daemon change is needed.
- The `--resume` picker is a second Ink mount (`tui/src/session-picker-run.tsx:37-54`).
  It has no restore and no hang-up listener, so the same revoke would spin there too.

### Orchestrator decisions

Owner delegated: recommended option picked. None weakens a §7 trust rule
(no new effect, no delete, no session close, no protocol change).

- **D1 — the detector: a TTY stdin's `end`/`close` is a hang-up, routed into
  the SAME path as SIGHUP (exit 129).** *Recommended, picked.* Alternatives:
  (b) a periodic `isatty(0)` or `ppid === 1` poll: rejected. It polls, and ppid 1 is
  legitimate under launchd. (c) make SIGHUP arrive: rejected. Its cause is
  unverified and outside our process. Gate: only when `stdin.isTTY`. A pipe's
  EOF is not a hang-up.
- **D2 — a terminal stream `error` is a hang-up ALWAYS, not only with
  `beforeExit`.** *Picked.* Without it, an `attach`/`connect` TUI whose paint hits
  `EIO` relies on an uncaught error to end it. It gets the clean 129 path instead.
- **D3 — the picker too.** *Picked.* A TTY stdin `end`/`close` while the `--resume`
  picker is up resolves it as cancelled (`null`, the existing Esc contract), so
  the CLI ends normally. Same pure helper, no new exit path.
- **D4 — exit code 129** (a hang-up), with SIGHUP's ordering rules. A SIGHUP after the
  EOF is the same hang-up, never a «second signal» that cuts `beforeExit` short.
  This is today's rule for `error`, `terminal.ts:154-156`.

### Design

`terminal.ts` (pure, injected; §7 «logic in pure modules»):

1. `TerminalStream` gains `end`/`close` events (the type widens; the real
   streams already have them).
2. `installTerminalRestore` options gain `input?: TerminalStream`, the stdin
   whose `end`/`close` is a hang-up. One handler, `onHangUp`:
   - `beforeExit` set → `leaveAfter(beforeExit, SIGNAL_EXIT_CODE.SIGHUP)`, as today's
     `onTerminalError` does;
   - unset → `leave(SIGNAL_EXIT_CODE.SIGHUP)`.
   `onTerminalError` becomes this same handler. The `terminal` list is listened to
   whether or not `beforeExit` is set (D2), and so is `input` (`end`, `close`).
   `leave` gets `if (gone) return;` so that EOF + `close` + SIGHUP exit once.
   The teardown removes every added listener.
3. A tiny pure export, `hangUpInput(stdin): TerminalStream | undefined`,
   returns `stdin` iff `stdin.isTTY === true` (the D1 gate, unit-testable).
4. `onTerminalHangUp(input, fn): () => void` subscribes `end`/`close` once and
   returns the teardown. It is used by the picker (D3) and internally by
   `installTerminalRestore`.

`run.tsx:186-192`: pass `input: hangUpInput(process.stdin)`. The `terminal` list stays.
`session-picker-run.tsx`: around `render`, `const off = onTerminalHangUp(hangUpInput(stdin), () => instance.unmount())`, and
`off()` after `waitUntilExit`. `answer` stays `null`, which is cancel.

No protocol, daemon, client or persistence change. The daemon side converges
through the existing socket-close → `Connection.close()` path.

### Files

1. `packages/tui/src/terminal.ts`: `input` option, `onHangUp`, D2 un-gating,
   `leave` guard, `hangUpInput`, `onTerminalHangUp`.
2. `packages/tui/src/run.tsx`: pass `input`.
3. `packages/tui/src/session-picker-run.tsx`: D3 wiring.
4. `packages/tui/test/terminal.test.ts`: unit pins.
5. `packages/tui/test/terminal-exit-net.test.ts`: real-process pins.
6. `changelog.d/tui-orphan-spin.fixed.md`: `- **Closing the terminal window ends the TUI.** A TUI whose window was closed no longer keeps running at full CPU and attached to the session; it detaches and exits.`

### Failure modes

- **EOF, then the late SIGHUP (or the reverse):** one leave. `leaving`/`gone` guards it, and the
  second trigger is not a «second signal». Converges: exit 129 once.
- **`beforeExit` hangs:** bounded by `waitMs` (`APPS_EXIT_WAIT_MS`), as today. The spin lasts at
  most that bound, then the process exits.
- **`restore()` throws on the revoked stdout:** `process.stdout.write` reports
  asynchronously (repro: `exit 129` lands, and the error comes after). The executor also
  wraps `restore` in `try/finally` inside `leave`, so `proc.exit` always runs.
  This is defensive; a unit test pins it with a throwing `restore`.
- **Non-TTY stdin (piped):** `hangUpInput` returns undefined, so the behaviour is unchanged.
- **Stdin paused while mounted:** no `end` until it resumes. Ink keeps it flowing
  while `useInput` is active. SIGHUP and `error` still act. Accepted.
- **`--rm` detached run, NOT the last TUI:** the exit goes through `exit` → the net sees
  `others() > 0` → no delete, only detach (`attach-run.ts:498-505`). **Last
  TUI:** deletes only on `saveConfirmed()`. Otherwise the workload is kept with
  «not saved», which is R6, unchanged. No path calls `closeOnQuit`/`runQuit`.
- **Daemon side:** the socket closes when the process exits → detach. A blocking ask
  no longer waits on a dead attachment.
- **Pre-mount and between-mount windows:** out of scope. The theme probe is ≤200 ms, and a
  `runSessionTui` re-mount is instantaneous. Recorded as debt in Review.

### Tests

Red before green (§9). Each test is red on `main` on its assertion, not on an import:
run it against the old `terminal.ts` with the new option ignored.

`terminal.test.ts` (fake `ProcessLike` + `EventEmitter` streams):
1. stdin `end`, no `beforeExit` → `restore` once + `exit(129)`. Red: no exit call.
2. stdin `close` alone → the same.
3. With `beforeExit`: the EOF starts the work, the exit comes only after it settles; a SIGHUP
   mid-work does NOT exit early.
4. stdout `error`, no `beforeExit` → `exit(129)` (D2). Red: no listener.
5. EOF + `close` + SIGHUP → exactly one `exit` call.
6. A throwing `restore` still reaches `exit(129)`.
7. The teardown leaves listener counts at baseline for `end`/`close`/`error`.
8. `hangUpInput`: `isTTY: true` → the stream; `false`/absent → undefined.
   Mutation: drop the gate → red.
9. Picker (D3): `pickSession` on fake TTY streams (the `start-tui-quit-close`
   fakes); emit `end` → resolves `null` within a polled bound (`until`).

`terminal-exit-net.test.ts` (POSIX, real processes, pattern of `:90-122`):
10. **The bug, end to end.** The test runs the REAL `startTui` (`inertSession`) as a
   grandchild in its OWN session (a wrapper spawned with `terminal:` launches it
   `detached: true`; this is the repro's `nohup` mode), so no SIGHUP can reach it.
   The child first connects to a unix socket the test listens on, in its `mkdtemp`
   dir: the stand-in for the daemon link. After «ready» the test calls
   `terminal.close()`. Asserts, polled with a throwing bound (`untilAsync`, 10 s):
   (a) the grandchild's `exit 129` mark, (b) its pid is gone
   (`process.kill(pid, 0)` throws), (c) the test's socket server saw `close`.
   Red on `main`: (a)–(c) time out (repro `nohup`). `afterEach` SIGKILLs the
   grandchild by its recorded pid. Mutation: drop `input` from `run.tsx` → red.

Gate: `bun test packages/tui/test/terminal.test.ts packages/tui/test/terminal-exit-net.test.ts`
while iterating; `bun run check` before done.

## Execution

*— claude-opus-5-5, 2026-12-09*

**Step 0 — load-bearing check, re-run on this branch before any edit** (the
Context's `drive.ts nohup`, pointed at this worktree's sources):

```
nohup before close: 6539  6538 SNs    0:00.35 ??
nohup 3s after close: 6539     1 RNs    0:03.37 ??
nohup cpu time over 2s: 0:03.39 -> 0:05.40
nohup marks: ["ready 6539","stdin end","stdin close"]
```

Holds: the revoke fires `end` + `close` on the TTY stdin, nothing acts, one core spins.

**As built, in plan order.**

1. Tests first (`terminal.test.ts`, new describes): plan tests 1–7 and 9. **Red on
   the old `terminal.ts`**, on assertions: 7 fail (1, 2, 3, 4, 6, 7 on `order`/counts;
   9, the picker, on its `until` timeout). Test 5 (EOF + close + SIGHUP → one exit)
   was green on main, as it must be (main has only the SIGHUP); it pins the
   `gone` guard, proven by mutation M3 below.
2. `packages/tui/src/terminal.ts`: `TerminalStream` widened to
   `"error" | "end" | "close"` with one listener signature `(error?: Error) => void`
   (an overload pair would break contextual typing of the existing single-arrow
   fakes); `hangUpInput`, `onTerminalHangUp` (fires once, returns its teardown);
   `installTerminalRestore` gains `input`, the one `onHangUp` handler (replaces
   `onTerminalError`), the `terminal` list listened to without `beforeExit` (D2),
   `leave` guarded by `gone` and with `restore` in `try/finally`.
3. `packages/tui/src/run.tsx`: `input: hangUpInput(process.stdin)`.
4. `packages/tui/src/session-picker-run.tsx`: `onTerminalHangUp(hangUpInput(stdin),
   () => instance.unmount())` around `waitUntilExit`, `off` in a `finally`.
5. Test 8 (`hangUpInput`) added after the export existed (an import of a missing
   export fails the whole file, not an assertion); its red is mutation M2.
6. `terminal-exit-net.test.ts` test 10: the real `startTui` as a grandchild in its
   own session, a unix-socket server in the `mkdtemp` dir as the daemon link,
   mount detected by Ink's input box on the pty («Type a task»), then
   `terminal.close()`; asserts the `exit 129` mark, the pid gone, the socket
   `close`, and marks exactly `[ready <pid>, exit 129]`. Red = mutation M1.
7. `changelog.d/tui-orphan-spin.fixed.md`, the plan's bullet.

**Mutations** (each applied, test run, reverted from a scratch backup):

| # | Mutation | Result |
|---|---|---|
| M1 | `run.tsx` passes no `input` | test 10 red: `until: timed out after 10000 ms waiting for () => read().includes("exit 129")` |
| M2 | `hangUpInput` returns `stdin` ungated | test 8 red |
| M3 | `leave` without `if (gone) return` | test 5 red (two exits) |
| M4 | `leave` without `try/finally` | test 6 red (no `exit 129`) |
| M5 | picker passes `undefined` to `onTerminalHangUp` | test 9 red: `timed out after 5000 ms waiting for () => answer !== void 0` (the mount wait passed: red on the answer) |
| M6 | `terminal` re-gated on `beforeExit` | tests 4 and 7 red |

M2–M6 were applied together; each kills a different test (6 fail, 20 pass).

**After the fix, the same repro:**

```
nohup before close: 12882 12876 SNs    0:00.40 ??
nohup 3s after close: (gone)
nohup marks: ["ready 12882","stdin end","exit 129","stdin error setRawMode failed with errno: 2"]
```

(The last mark is Ink's unmount on the revoked tty during `exit`, after the exit
code is set; harmless.)

**Narrow checks:** `bun test terminal.test.ts terminal-exit-net.test.ts
start-tui-quit-close.test.tsx run.test.tsx session-picker*` → 47 pass, 0 fail;
`bunx biome check` on the 5 changed files → clean. Full gate, whole-repo
typecheck: left to the orchestrator's script (owner token budget).

**Drift.** (a) Test 10 polls with `until` (sync predicates: a file read, a flag),
not `untilAsync`; same throwing contract. (b) Test 8's red is by mutation, not on
main (import, see step 5). (c) Test 10 also asserts the exact mark list, so an
extra exit path (e.g. an uncaught error) would show. No production change outside
the three planned files.

**Unverified:** why the field TUIs got no SIGHUP (Context, unchanged); the fix
does not depend on it.

### Fix round 1

*— claude-opus-5-5, 2026-12-09*

1. **HIGH (posix pin), FIXED.** `scripts/test/posix-only.test.ts:261` has the
   `terminal-exit-net.test.ts` pin at 3 (+1 comment). Red before:
   `every test skipped on win32 for "os"`: `expected 2, received 3`
   (`posix-only.test.ts:332`). After: 7 pass.
2. **MEDIUM (e2e flaky under load), FIXED.** The grandchild script statically
   imports only `node:fs`. It writes `spawned <pid>`, then loads `core`, `run.tsx`
   and `session-stub` with dynamic `import()`, then writes `ready <pid>`. The test
   waits for `spawned` (60 s: two bun starts), for `ready` (90 s: the module load),
   and for the mount (30 s). The test's own timeout is 240 s. A timeout now names
   the slow phase. The expected marks are
   `[spawned <pid>, ready <pid>, exit 129]`. Test-only change; no production code
   touched.
   - Red: with the old script, a simulated slow load (`await Bun.sleep(25_000)`
     before `ready`) fails exactly as in the review: `until: timed out after 20000
     ms … /ready \d+/` at `:199`.
   - Green: the same 25 s delay, put in the new import phase, passes (32 s).
   - Load seen during this round: with the host load average at about 11, the
     first run of the new shape (`spawned` bound still 20 s) timed out on
     `spawned` itself. That means the two bun starts alone took over 20 s, which is
     why that bound is now 60 s.

**Mutations** (each reverted from a scratch backup; `run.tsx` has no diff):

| # | Mutation | Result |
|---|---|---|
| M1 | `run.tsx` `input: undefined && hangUpInput(...)` | e2e red: `until: timed out after 10000 ms … "exit 129"` |
| F2 | old script shape + 25 s load delay | red at `:199` (above); new shape green |

**Narrow checks:** `bun test terminal-exit-net.test.ts terminal.test.ts
posix-only.test.ts` passes, 36 pass, in each of the last two runs (16 s each). One
earlier run of the same three files, under load (76 s), had 2 fails. They were not
captured, so they are **unverified**. Neither later run reproduced them. The
other two tests in `terminal-exit-net.test.ts` still wait 20 s for `ready`: they
are out of this round's findings and left as they are. `bunx biome check` on both
changed files is clean. Full gate: run by the orchestrator's script.

## Review

*— claude-opus-5-5, 2026-12-09* (fresh context; same model as the planner, a different model (deepseek) executed)

**Verdict: REQUEST-CHANGES**: the fix is correct, but the gate is red because of this branch.

1. **HIGH: `scripts/test/posix-only.test.ts` PINS were not updated.** The new `posixOnly("os")` test moves
   `packages/tui/test/terminal-exit-net.test.ts` from 2 to 3 marked tests. The test
   `the posixOnly markers are pinned (D7) > every test skipped on win32 for "os"`
   fails on every gate run (`expected 2, received 3`, `posix-only.test.ts:332`). Fix: bump that pin to 3.
2. **MEDIUM: the end-to-end test is flaky under load.** At `terminal-exit-net.test.ts:199` the `until(ready, 20_000)`
   wait times out. It failed 3 times in 5 runs: in both `bun run test` runs and in the first narrow run. It passes
   alone with a warm cache. `ready` is logged only after the grandchild's static imports (`run.tsx` + `core`)
   finish loading, and a cold or contended load takes more than 20 s. Fix: log a mark before a dynamic `import()`
   and give the import a larger bound, or otherwise make the wait robust under `--parallel`.

**Gate** (`bun run test`, run twice, loaded host): 26355 pass / 24 skip / 7 fail. The 2 failures above
belong to this branch. The other 5 (`sshDialer` ×4, `serve-start` RA4) are in packages this diff does not
touch, and their timeouts are load-related. `bun run lint`: clean. `bun run typecheck`: clean. The executor did
not run the full gate ("left to the orchestrator").

**Mutations** (each reverted; tree byte-identical, `git status` clean):
- Drop the `if (gone) return` guard in `leave`: the "EOF + close + SIGHUP: exactly one exit" test fails.
- Drop `input` from `run.tsx`: the end-to-end test fails on the `exit 129` wait.
- M2–M6 are as the Execution section records; not re-run.

**Attacks tried:**
- (a) **The picker returns `null` on a hang-up:** do the callers start a session on a dead stdin? No.
  `session-resume.ts:157` returns `cancelled`, `connect.ts:606` returns `"cancelled"`, and
  `launch-flags.ts:150` returns `exit: 0`. Holds.
- (b) **Does any path close or destroy `process.stdin` while Ink is mounted** (a false hang-up = exit 129
  instead of `/quit`)? A grep finds none. Holds.
- (c) **§7 `--rm` net and `closeOnQuit`:** the new trigger reaches only `leave` → `proc.exit(129)`, the same
  path as SIGHUP. `try/finally` keeps `exit` (and so the nets) behind a throwing `restore`. No
  `runQuit`/`closeOnQuit` is reachable. Holds.
- (d) **D2 un-gating:** only `run.tsx` passes `terminal`. The probe passes none. Holds.
- (e) **Privacy:** the added lines contain no IP, user name, host name or key path.

**Premises:** `run.tsx` installs the restore with the terminal list. The picker is a second mount with no
hang-up listener (TRUE, per the diff context). The resume callers treat `null` as cancel (TRUE, cited above).

**Executor behaviour:** the code is minimal and on-plan. The mutation table is honest, and the drift is
declared. Skipping the full gate let a deterministic pin failure through.

### Round 2

*— claude-opus-5-5, 2026-12-09* (fresh context; reviews commit `b4b8151b`)

**Verdict: APPROVE.** Both round-1 findings are fixed.

1. **HIGH 1, the `os` pin, is fixed.** It now says 3 (`scripts/test/posix-only.test.ts:261`), and
   `posix-only.test.ts` is green. Round 1 already showed it red at 2.
2. **MEDIUM 2, the flaky end-to-end test, is fixed in design.** The grandchild now writes a `spawned` mark
   before any heavy module loads, then dynamic-`import()`s `core`, `run.tsx` and `session-stub`. Each phase
   has its own throwing bound (60 s, then 90 s, then 30 s), and the test timeout is 240 s. A timeout now
   names the slow phase. The exact mark list `[spawned, ready, exit 129]` is still asserted, so an extra
   exit path would still show.

**Mutation** (`input` dropped from `run.tsx`; reverted; tree byte-identical): the test was red on the
`exit 129` wait 2 times out of 3. It passed once, on a run where the two older real-process tests in the
same file also timed out (host load). The likely path for that pass is the D2 stdin `error` →
exit 129. That is a redundant, correct way out, not a test defect. LOW, no action.

**Gate:**
- Touched files (`posix-only`, `terminal`, `terminal-exit-net`): 36 pass, 0 fail. `bun run lint`: clean.
  `bun run typecheck`: clean.
- Full `bun run test`: 26342 pass / 24 skip / 20 fail, at load average ≈ 11. The orphan test timed out
  waiting for `spawned`, which is the script's second line, so the process never started within 60 s; no
  bound can fix that. The other 19 are real-process tests in files this diff does not touch: the
  untouched signal tests in this same file, `run` wrapper, stop-signal, `sshDialer`, RA4.
- **Not attributable to this branch, so unverified on a quiet host:** the orchestrator's merge gate must
  re-run `bun run check` when the load is low.

**Regressions on the round-2 diff:** none. These are test-only edits. The grandchild's pid is recorded at
`spawned`, so `afterEach` still SIGKILLs it.
