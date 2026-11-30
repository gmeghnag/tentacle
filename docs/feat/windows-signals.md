# feat/windows-signals — Signals & lifecycle on win32 (W4)

> **Status:** implementation (APPROVED — orchestrator decisions O1–O6 below, owner-delegated)
> **Branch:** `feat/windows-signals`
> **Size:** M · **Blast:** load-bearing · **Suited:** Opus plan + mandatory fresh-context Opus review (red-team AGENTS §7 «Pod/container lifecycle»), DeepSeek exec with native red/green on the Windows PC
> **Changelog:** `changelog.d/windows-signals.fixed.md`

## Context

*— claude-opus-5-5, 2026-11-30*

W4 of `docs/eval/windows-support.md` (slice row `:360`; per-concern analysis
`:138-153`; triage addendum `:574`; latest recount `:589`). W2 (platform core),
W3 (`windows-shell`, a5c7e43c: Git Bash, Job Object exit net) and the Windows
TUI keys/glyphs are merged. What is left for W4 is how tentacle ENDS on win32:
which signals exist there, what console close and Ctrl+Break do, and whether the
§7 delete-on-exit net (`removeBestEffort` → a detached deleter child) still
deletes a `run --rm` workload when the TUI dies.

Node/Bun on win32 (eval `:139-143`): SIGTERM is listenable but never raised;
console close raises **SIGHUP** and the OS kills the process a few seconds later;
Ctrl+Break raises **SIGBREAK**; Ctrl+C raises SIGINT (outside raw mode). A
signal with no JS listener ends the process **without** running `exit`
handlers (`exec/src/process-group.ts:16-17`). Listener installation of
SIGINT/SIGTERM/SIGHUP/SIGBREAK is proven on the PC (eval addendum `:523`);
**delivery** is not (`:529`).

Defects found (source, not tests):

1. **The deleter child is mis-built on win32.** `podDeleteCommand`
   (`k8s/src/pod-cleanup.ts:150-153`) and `containerDeleteCommand`
   (`docker/src/container-cleanup.ts:67-75`) decide "running from source" by the
   exec basename being `bun` / `bun-*`; on win32 it is `bun.exe`, so a source
   run spawns `bun.exe __delete-pod` (bun treats it as a script path → nothing
   deleted). Native evidence (old run, `.tentacle/tmp/windows-recount/new/packages__k8s__test__pod-cleanup.test.ts.err:11-17`):
   `spawnPodDelete > spawns a detached bun -e child …` Expected `"bun"`,
   Received `"C:\Users\giuli\.bun\bin\bun.exe"`.
2. **Console close (SIGHUP) and Ctrl+Break (SIGBREAK) skip every exit net in
   the TUI.** The TUI routes only SIGINT/SIGTERM to `process.exit`
   (`tui/src/terminal.ts:31`, wired at `tui/src/run.tsx:149`); the workload
   nets are `process.once("exit")` handlers (`cli/src/engine-runtime.ts:406,438`).
   So closing the console of a `run --rm` TUI kills it with no `exit` → no
   `removeBestEffort` → the workload leaks, contrary to §7 ("closing the window
   … with `--rm` … that one deletes after a confirmed save"). The same holds on
   POSIX for SIGHUP (no SIGHUP listener in the TUI path; the only one is the
   lazily-installed shell-group net, `exec/src/process-group.ts:178-180`, which a
   pod `run` never installs) — the §7 comment at `cli/src/attach-run.ts:462`
   promises a behaviour no listener provides.
3. **`serve` ignores Ctrl+Break on win32** — `SERVE_STOP_SIGNALS` is
   INT/TERM/HUP (`cli/src/serve-signals.ts:9`), so Ctrl+Break kills it without
   the graceful stop (record left, store lock not released).

Native fail counts on main 954a1e6c that touch W4 (`.tentacle/tmp/windows-recount/summary-w3.txt`):
`exec/process-group` 7, `cli/serve-signal-record` 3, `cli/worker-exit-net` 3,
`cli/run-state` 3, `cli/update` 2, `k8s/pod-cleanup` 1, `cli/relay` 1. The
triage (`.tentacle/tmp/windows-recount/TRIAGE.md:29`) assigns W4 only
`serve-signal-record` 3 (`ENOSYS: kill` / a hard terminate: another process
cannot deliver SIGHUP/SIGTERM/SIGINT on win32), `update` 1 (already a
`posixOnly("bin")`, `cli/test/update.test.ts:540`) and `pod-cleanup` 1 (defect 1).
`run-state`/`relay` are detached runs (W5); `worker-exit-net` needs `pkill`
fixtures (W3 class). `process-group` 7 rose with W3 and its error text is only
on the PC — Execution step 0 triages it.

**Repro:** to be run by the executor in step 0 (the planner's ssh to the PC was
not approved in this session): the named files on main, plus the probe below.
Pure-function red that runs on any OS (verified by reading, `pod-cleanup.ts:151-153`):
`podDeleteCommand("C:\\Users\\u\\.bun\\bin\\bun.exe")` returns
`["C:\\Users\\u\\.bun\\bin\\bun.exe", "__delete-pod"]` instead of `["bun", "-e", …]`.

## Implementation

*— claude-opus-5-5, 2026-11-30*

**APPROVED** (owner delegated the details; O1–O6 are the recommended options;
none weakens a §7 trust rule — O2 makes an existing §7 promise true).

### Load-bearing assumption

**On win32, a deleter child spawned with Bun's `detached: true` from an `exit`
handler that a SIGHUP (console close) or SIGINT/SIGBREAK listener reaches via
`process.exit`, is (a) actually spawned before the OS terminates the dying
process, and (b) survives that process, its console's close, and a Ctrl+C /
Ctrl+Break in that console.** Evidence so far: `detached` on win32 is
`DETACHED_PROCESS` (`docs/feat/windows-shell.md:168-170`) — a process with no
console receives no console control events; a `detached` grandchild survives its
parent on the PC (`windows-shell.md:73`); the deleter is in no tentacle Job
(`windows-shell.md:259`: only shell children are). NOT proven: (a) — libuv's
console handler must hold the close until JS has run `exit` handlers. Step 0
probes it natively; if (a) or (b) fails, **STOP and report** (the net would need
another carrier: a plan change).

### Preconditions

- The nets are `exit` handlers, synchronous, never awaiting
  (`cli/src/engine-runtime.ts:395-442`); `saved()`/`othersAlive()` are sync reads.
- `removeBestEffort` → `spawnPodDelete` / `spawnContainerDelete`, `detached:true`,
  `stdio` ignored, `unref` (`k8s/src/pod-cleanup.ts:195-199`,
  `docker/src/container-cleanup.ts:98-102`); secrets in env only
  (`pod-cleanup.ts:170-193`, `container-cleanup.ts:89-97`); argv is
  `[execPath, DELETE_*_SUBCOMMAND]` or `["bun","-e",<static script>]`.
- One subcommand constant per engine, dispatched in `cli/src/main.ts:773-782`.
- Ctrl+C in the TUI is the byte `0x03` on win32 too, not a signal
  (`docs/feat/windows-terminal-tui.md:130-131,234`; `exitOnCtrlC:false`).
- `installTerminalRestore` is the one TUI signal→exit seam, with an injected
  `ProcessLike` (`tui/src/terminal.ts:72-101`); `awaitServeShutdown` the serve one,
  with an injected `SignalHost` (`cli/src/serve-signals.ts:31-60`).
- The shell-tool net on win32 is the Job Object kill-on-close
  (`exec/src/process-group.ts:172-176`); it needs no signal listener.
- Platform modules live in `packages/core/src/platform/` (`paths.ts`, exported
  at `core/src/index.ts:43`); `tui`, `cli`, `exec`, `docker` depend on core;
  `k8s` does not (`packages/k8s/package.json:11`).

### Design

**D1 — `core/src/platform/signals.ts` (pure, `platform` injected).**
```ts
export type StopSignal = "SIGINT" | "SIGTERM" | "SIGHUP" | "SIGBREAK";
export const SIGNAL_EXIT_CODE: Record<StopSignal, number> =
  { SIGHUP: 129, SIGINT: 130, SIGTERM: 143, SIGBREAK: 149 }; // 128 + signum (SIGBREAK = 21)
/** Signals that end the process and must reach `process.exit` (so `exit` nets run). */
export function stopSignals(platform: string): readonly StopSignal[];
//   POSIX: ["SIGINT", "SIGTERM", "SIGHUP"]   win32: ["SIGINT", "SIGHUP", "SIGBREAK"]
/** win32 console close: the OS's cap on the SIGHUP handler (documented, not a timer). */
export const CONSOLE_CLOSE_BUDGET_MS = 5_000;
```
Exported from `core/src/index.ts`. SIGTERM is left out on win32 (never raised:
a listener would be dead code); SIGBREAK is never listened to on POSIX.

**D2 — TUI (`tui/src/terminal.ts`).** `installTerminalRestore(proc, restore,
platform = process.platform)` listens on `stopSignals(platform)` with
`SIGNAL_EXIT_CODE` (replaces the local `SIGNAL_EXIT`, `:31`). Effect: console
close / terminal hang-up / Ctrl+Break → restore once → `process.exit(128+n)` →
the `exit` nets run (§7: last TUI of an `--rm` run deletes after a confirmed
save; a non-`--rm` run has no net and only detaches). Synchronous path, no await
— fits `CONSOLE_CLOSE_BUDGET_MS`.

**D3 — serve (`cli/src/serve-signals.ts`).** `SERVE_STOP_SIGNALS` → a
`serveStopSignals(platform)` = `stopSignals(platform)`; `SIGNAL_NUMBER` derived
from `SIGNAL_EXIT_CODE`. `awaitServeShutdown(host, stop, platform = process.platform)`.
On win32 console close the graceful `stop()` may exceed the OS budget; that is
the same as a second signal today (the record's stale-sweep covers it) — stated,
not designed around.

**D4 — deleter command (`pod-cleanup.ts`, `container-cleanup.ts`).** The bun
test strips one trailing `.exe` **and folds case** before comparing:
`const base = …pop()?.replace(/\.exe$/i, "").toLowerCase()` — the fold is not
cosmetic: NTFS is case-insensitive, so a `…\BUN.EXE` path is legal, and T4 below
names it (corrected during Execution, where the strip alone left `BUN` ≠ `bun`).
Source run keeps `"bun"` (PATH)
as argv[0] — unchanged on POSIX. Duplicated 2-line rule in both (k8s has no core
dependency; adding one for 2 lines is not worth it) — pinned by a test in each.

**D5 — no change** to `exec/src/process-group.ts` win32 net (job kill-on-close
is the net, `:172-176`), to `relay.ts` (detached runs on win32 are W5), to
`pair`'s re-raise (`cli/src/main.ts:258-279`: `process.kill(self, sig)` is
`ENOSYS`/a hard kill on win32 — listed as debt).

#### Orchestrator decisions

- **O1** signals table in `core/src/platform/signals.ts` (eval `:343`) — not a
  per-package copy. Recommended: one truth for the TUI and serve.
- **O2** SIGHUP → exit in the TUI on **POSIX too** (not win32-only): §7 already
  requires the last `--rm` TUI's hang-up to run the net (`attach-run.ts:462`), and
  no listener does it today. Strengthens §7; weakens no trust rule.
- **O3** SIGTERM not listened on win32; SIGBREAK not on POSIX.
- **O4** keep `"bun"` from PATH for the source-run deleter (no POSIX change);
  the compiled binary — the distributed path — re-execs itself.
- **O5** `serve-signal-record`'s 3 cross-process tests → `posixOnly("os")`
  (win32 has no way for another process to deliver those signals; Bun's
  `kill` gives `ENOSYS` or a hard terminate), pins updated in
  `scripts/test/posix-only.test.ts`; delivery on win32 is proven by the native
  manual check below instead.
- **O6** a kill-on-close Job the ENVIRONMENT puts tentacle in (e.g. sshd,
  some CI) kills the deleter with the session: out of scope, stated in Notes.

### Files

1. `packages/core/src/platform/signals.ts` (new) + export in `core/src/index.ts`.
2. `packages/k8s/src/pod-cleanup.ts:151`, `packages/docker/src/container-cleanup.ts:67` (D4).
3. `packages/cli/src/serve-signals.ts` (D3); `cli/src/attach-run.ts:462` comment only if wording changes.
4. `packages/tui/src/terminal.ts` (D2); `tui/src/run.tsx:146-149` comment (SIGHUP/SIGBREAK).
5. Tests: `core/test/platform-signals.test.ts` (new), `tui/test/terminal.test.ts`,
   `cli/test/serve-signals.test.ts`, `k8s/test/pod-cleanup.test.ts`,
   `docker/test/container-cleanup.test.ts`, `cli/test/serve-signal-record.test.ts`
   (O5 markers), `scripts/test/posix-only.test.ts` (pins), and one new
   process-level test (T6).
6. `changelog.d/windows-signals.fixed.md`.

### Failure modes

- **OS kills the process before the net spawns** (console-close budget): the
  path signal → restore → `process.exit` → `exit` handlers → `Bun.spawn` is all
  synchronous; step 0 measures it natively. Exceeded ⇒ STOP (load-bearing).
- **Deleter dies with the console / on Ctrl+C**: `DETACHED_PROCESS` has no
  console; step 0 proves it. Fails ⇒ STOP.
- **Two signals** (close after Ctrl+Break, double HUP): `runOnce` restores once;
  `process.once("exit")` fires the net once; a second `process.exit` inside exit
  is a no-op.
- **Detached-run TUI, others alive / not saved**: unchanged `armSharedExitNet`
  gate (`engine-runtime.ts:427-436`) — now actually reached on hang-up; keeps and
  writes `not saved — workload kept` per §7.
- **Non-`--rm` run**: no net armed (`attach-run.ts:465`) → hang-up only detaches.
- **`bun` not on PATH (source run)**: spawn throws → swallowed (existing
  best-effort, `pod-cleanup.ts:200-202`); compiled binary unaffected.
- **Secrets**: argv unchanged in shape (`[exe, "__delete-*"]` / static script);
  T4 asserts no token/TLS value in argv for the `bun.exe` and `tentacle.exe` cases.
- **POSIX `nohup`'d serve**: serve already listens to HUP; TUI cannot run without a TTY.
- **Pre-existing (not fixed, Notes)**: on POSIX a serve that tracked a shell
  group has TWO SIGHUP listeners (`process-group.ts:179` exits 129 at once,
  skipping serve's graceful stop).

### Tests

Red on main first (each on its property assertion), then green; mutation-check T2/T5.

- **T1** `core/test/platform-signals.test.ts`: `stopSignals("win32")` =
  INT/HUP/BREAK, `("linux"|"darwin")` = INT/TERM/HUP; codes 128+signum. (New
  module: red by mutation — swap a table entry, see it fail.)
- **T2** `tui/test/terminal.test.ts`: with `platform` = `"linux"`, emitting
  `SIGHUP` restores once and exits 129 (red on main: no listener, 0 restores);
  `"win32"`: `SIGBREAK` → 149, `SIGHUP` → 129, no `SIGTERM` listener; teardown
  removes all (the existing count test at `:71-73` extends to the new set).
- **T3** `cli/test/serve-signals.test.ts`: `awaitServeShutdown(fake, stop, "win32")`
  — `SIGBREAK` starts `stop` (red on main), a second one exits 149.
- **T4** `k8s/test/pod-cleanup.test.ts` + `docker/test/container-cleanup.test.ts`:
  `…DeleteCommand("C:\\Users\\u\\.bun\\bin\\bun.exe")[0] === "bun"`,
  `"BUN.EXE"` too; `"C:\\tools\\tentacle.exe"` → `[exe, "__delete-*"]`; no
  secret value in argv (red on main for the `bun.exe` cases).
- **T5** process-level, POSIX (`posixOnly("os")`, pinned): spawn `bun -e` that
  calls `installTerminalRestore(process, …)` and `process.once("exit", () =>
  writeFileSync(marker))`, wait for a ready line, `child.kill("SIGHUP")` →
  marker written, exit code 129. Red on main: no marker, `signalCode` SIGHUP.
- **T6** `serve-signal-record` 3 → `posixOnly("os")` + pins (O5).
- **Native (mandatory), Execution step 0 — before any edit**, in
  `%USERPROFILE%\tentacle-w2` (scratch clone: `git bundle` of the branch,
  `git reset --hard`; leave it on main at the end; light load, never
  reboot/log off):
  1. **Red**: `bun test` each of `packages/k8s/test/pod-cleanup.test.ts`,
     `packages/docker/test/container-cleanup.test.ts`,
     `packages/cli/test/serve-signal-record.test.ts`,
     `packages/cli/test/serve-signals.test.ts`, `packages/tui/test/terminal.test.ts`,
     `packages/exec/test/process-group.test.ts` on main; paste counts + the 7
     `process-group` errors, each classified W4 / not-W4 (with cause). A W4 one
     joins this task's scope only if it is a signal/lifecycle defect; else list it.
  2. **Probe** (`.tentacle/tmp/windows-signals/probe-*.ts`, pasted into
     Execution): parent bun started with `Start-Process -PassThru` (its OWN
     console, so it can be closed) installs a SIGHUP + SIGBREAK + SIGINT
     listener → `process.exit(129)`, and `process.once("exit")` spawns
     `Bun.spawn([bun, "-e", "<sleep 8 s, then write a marker file>"],
     {detached:true, stdio:["ignore","ignore","ignore"]}).unref()` + writes
     `exit-ran` with a timestamp. Cases: (i) close the parent's console
     (`PostMessage(GetConsoleWindow-of-parent, WM_CLOSE)` via a parent-written
     hwnd file, or `taskkill /PID <conhost>` as fallback) → `exit-ran` AND the
     child's marker exist; (ii) `GenerateConsoleCtrlEvent(CTRL_BREAK_EVENT, 0)`
     from a helper attached to that console (`AttachConsole(pid)`) → same;
     (iii) `CTRL_C_EVENT` → same. Record time-to-`exit-ran`. Any case failing
     (a) or (b) of the load-bearing assumption ⇒ STOP and report.
  3. **Green**: the same files on the branch; then the full serial runner
     (`%USERPROFILE%\run-suite.ps1`) — expected `pod-cleanup` −1,
     `serve-signal-record` −3 (skips +3), no new fail vs 117.
  4. **Manual end-to-end** (if a container engine is reachable from the PC;
     else say so): `tentacle run --rm` in a console, close the window → the
     container is gone after ≤ 15 s (`CONTAINER_DELETE_TIMEOUT_MS`).
- macOS gate `bun run check` green; lint 0/0.

## Execution

*— claude-code 2.1.332 (the CLI child's exact model id is not exposed to it), 2026-11-30*

Native box: Windows 11 PC, `ssh -i ~/.ssh/win-pc-key giuli@192.168.1.2`
(PowerShell 5.1, **Bun 1.4.5**), scratch clone `%USERPROFILE%\tentacle-w2` at
`main` 954a1e6c, probe scratch `%USERPROFILE%\probe-ws`. macOS side: Bun 1.4.3.
Nothing was edited before step 0.

### Step 0.1 — repro on main (also red on macOS)

`probe-argv.ts` (pure, OS-independent):

```
"C:\\Users\\u\\.bun\\bin\\bun.exe" -> "C:\\Users\\u\\.bun\\bin\\bun.exe" | container: same
"BUN.EXE"                          -> "BUN.EXE"                          | container: same
"/usr/local/bin/bun"               -> "bun"                              | container: "bun"
```

⇒ defect 1 reproduced: a native source run's deleter argv is
`[bun.exe, "__delete-pod"]`.

Native, per file on main (`& bun test ./<file>`):

| file | result |
| --- | --- |
| `packages/k8s/test/pod-cleanup.test.ts` | 9 pass **1 fail** — `spawnPodDelete > spawns a detached bun -e child with the pod URL in env` (defect 1) |
| `packages/docker/test/container-cleanup.test.ts` | 8 pass 0 fail (its test uses literal paths, never `process.execPath` — defect 1 is k8s-only there) |
| `packages/cli/test/serve-signal-record.test.ts` | 1 pass **3 fail** — SIGTERM/SIGHUP/SIGINT (O5, as assumed) |
| `packages/cli/test/serve-signals.test.ts` | 13 pass 0 fail (as assumed) |
| `packages/tui/test/terminal.test.ts` | 8 pass 0 fail (as assumed) |
| `packages/exec/test/process-group.test.ts` | 2 pass **7 fail** |

**The 7 `process-group` failures are NOT W4** (D5 keeps the file unchanged):
the first is `process-group.test.ts:45` `Expected to contain: 82925 / Received
[ 1 ]` — the tracked group's **ref** is an opaque win32 id, not a pgid (the W3
`windows-shell` address shape), and the rest are that same registry/forwarding
class (`trackGroup returns the ref…`, `applyGroupMessage …`, the Worker
forwarding). None asserts signal delivery or an exit net; all 7 are the same
count on main and on the branch.

### Step 0.2 — the probe (the load-bearing check)

`probe-parent.ts` + `probe.ps1` (pasted below): the parent registers
SIGHUP/SIGINT/SIGBREAK → `process.exit(128+signum)` and `process.once("exit")`
spawns `Bun.spawn([bun,"-e","<sleep 8 s, write a marker>"],
{detached:true, stdio:["ignore","ignore","ignore"]}).unref()`; the runner starts
it with `Start-Process -PassThru` (its own console) and delivers the event.

| case | delivered by | result |
| --- | --- | --- |
| (i) console close | `PostMessage(parent's GetConsoleWindow, WM_CLOSE)` (hwnd read from the parent's own `bun:ffi` `GetConsoleWindow`, written to a file) | **PASS**: `handled-SIGHUP`, `exit-code=129`, `EXIT-RAN yes`, `DELETER yes` (marker after its 8 s sleep) |
| (ii) Ctrl+Break | `GenerateConsoleCtrlEvent(CTRL_BREAK_EVENT, 0)` from a helper after `AttachConsole(pid)` | **PASS**: `handled-SIGBREAK`, `exit-code=149`, `EXIT-RAN yes`, `DELETER yes` |
| (iii) Ctrl+C | same helper, `CTRL_C_EVENT` | **not observed**: first attempt `AttachConsole` failed, second delivered (`GenerateConsoleCtrlEvent` returned true) but the parent never ran its SIGINT handler. Windows only delivers `CTRL_C_EVENT` to a sender's own process group; the TUI does not depend on it (`exitOnCtrlC: false`, Ctrl+C arrives as the `0x03` **byte**, documented above), so no code rests on it. |

Timing: signal handler → `exit` handler **1 ms** in both (i) and (ii) — far
inside the 5 s console-close budget — and the detached child was still alive to
write its marker 8 s later. **Both halves of the load-bearing assumption hold
on win32**: the spawn completes before the dying process goes, and the child
survives the console close/`Ctrl+Break`.

### Step 0.3 — green on the branch (same native box, my files overlaid on main)

| file | before | after |
| --- | --- | --- |
| `packages/core/test/platform-signals.test.ts` | — | 6 pass |
| `packages/k8s/test/pod-cleanup.test.ts` | 9/1 | **13 pass 0 fail** |
| `packages/docker/test/container-cleanup.test.ts` | 8/0 | 10 pass 0 fail |
| `packages/cli/test/serve-signals.test.ts` | 13/0 | 18 pass 0 fail |
| `packages/cli/test/serve-signal-record.test.ts` | 1/3 | **1 pass 3 skip 0 fail** |
| `packages/tui/test/terminal.test.ts` | 8/0 | 11 pass 0 fail |
| `packages/tui/test/terminal-exit-net.test.ts` | — | 1 skip (posixOnly) |
| `scripts/test/posix-only.test.ts` | — | 7 pass 0 fail (new pins correct on win32) |
| `packages/exec/test/process-group.test.ts` | 2/7 | 2/7 (unchanged, not W4) |

Two native defects in **my own work** were found only by running there, both
fixed before the gate:
1. `serve-signals.test.ts` **hung for >240 s on win32**: the existing
   `awaitServeShutdown(host, …)` cases rely on the default platform, which is
   now `win32` → no `SIGTERM` listener → `await shutdown.done` never resolves.
   Fixed by pinning `POSIX = "linux"` explicitly in every case of that
   `describe` (they assert the POSIX row). Anything else that asserts a
   platform's row must do the same.
2. `BUN.EXE` (uppercase, legal on case-insensitive NTFS) failed even after the
   plan's `.exe` strip: `"BUN" !== "bun"` ⇒ D4 gained `.toLowerCase()` (the doc's
   Implementation is corrected).

Full serial runner on the branch (`%USERPROFILE%\run-suite.ps1`, one
`bun test <file>` per file): **`files=1187 pass=16384 fail=112 skip=95
timeouts=0 secs=1311`**. The two W4 targets are gone from the failed-file list
(`pod-cleanup` 1→0, `serve-signal-record` 3→3 skips, +3 skip); `process-group`
still 7 (not W4); the remaining fails sit in other packages (`cli/main` 24,
`desktop-cmd` 11, `workspace-io` 9 …) — the class the W4 eval already carried,
and no per-file count moved because of this change. Caveat: `run-suite.ps1`
enumerates `git ls-files`, so the two **new** test files
(`core/test/platform-signals.test.ts`, `tui/test/terminal-exit-net.test.ts`)
ran separately (6 pass / 1 skip) rather than in that total.

### 0.4 — manual end-to-end
Not run: this PC has no reachable container engine (Docker Desktop/k8s endpoint)
and the exit net needs one to delete. The child's own path is covered by the
probe above (the argv it builds is pinned by T4, and its body by
`deletePodFromEnv`/`deleteContainerFromEnv` tests); the unverified part is
exactly "a real engine deletes on a window close" — `tentacle run --rm` on a PC
with Docker Desktop, close the window, `docker ps -a` after ≤ 15 s.

### Appendix — the probe (scratch is gitignored, so it is pasted here)

`probe-parent.ts` (run as `bun.exe probe-parent.ts <dir>`):

```ts
import { writeFileSync } from "node:fs";
import { dlopen, FFIType } from "bun:ffi";
const kernel32 = dlopen("kernel32.dll", { GetConsoleWindow: { args: [], returns: FFIType.ptr } });
const dir = process.argv[2] ?? ".";
const stamp = (name: string, text?: string) => writeFileSync(`${dir}\\${name}`, text ?? String(Date.now()));
const CODES: Record<string, number> = { SIGHUP: 129, SIGINT: 130, SIGBREAK: 149 };
for (const signal of ["SIGHUP", "SIGINT", "SIGBREAK"]) {
  process.on(signal as never, () => { stamp(`handled-${signal}`); process.exit(CODES[signal]); });
}
process.once("exit", (code) => {
  stamp("exit-ran");
  const script = `await Bun.sleep(8000); require("node:fs").writeFileSync(${JSON.stringify(dir + "\\deleter-marker")}, "D");`;
  Bun.spawn([process.execPath, "-e", script], { detached: true, stdio: ["ignore", "ignore", "ignore"] }).unref();
  writeFileSync(`${dir}\\exit-code`, String(code));
});
stamp("hwnd", String(kernel32.symbols.GetConsoleWindow()));
stamp("ready");
setInterval(() => {}, 1000);
```

`probe.ps1 -Mode close|break|send -Pid2 <parent pid>`: `Add-Type` P/Invoke
(`AttachConsole`, `FreeConsole`, `GenerateConsoleCtrlEvent`, `PostMessage`);
starts the parent with `Start-Process -PassThru` (its own console), waits for
`ready`, then either posts `WM_CLOSE` (0x0010) to the hwnd the parent wrote, or
runs a hidden helper that `AttachConsole(parent)`s and sends
`GenerateConsoleCtrlEvent(CTRL_BREAK_EVENT|CTRL_C_EVENT, 0)`; finally waits for
the parent (12 s) plus 9 s for the child's marker and prints the file set.


### As-built, in order

1. `packages/core/src/platform/signals.ts` (new) — `StopSignal`,
   `SIGNAL_EXIT_CODE` (HUP 129 / INT 130 / TERM 143 / BREAK 149),
   `stopSignals(platform)` (POSIX INT/TERM/HUP; win32 INT/HUP/BREAK; anything
   else POSIX), `CONSOLE_CLOSE_BUDGET_MS = 5_000`; exported from
   `packages/core/src/index.ts`. Test `packages/core/test/platform-signals.test.ts`
   (new module: red by mutation, M1–M3 below).
2. `packages/k8s/src/pod-cleanup.ts:153-157` and
   `packages/docker/src/container-cleanup.ts:70-74` (the `isBun` rule) — D4.
   T4 written first and shown **red** (`podDeleteCommand`/`spawnContainerDelete`
   with `bun.exe` → `[exe, __delete-pod]`, expected `["bun","-e",…]`).
3. `packages/tui/src/terminal.ts:83` — `installTerminalRestore(proc, restore,
   platform = process.platform)` over `stopSignals(platform)` +
   `SIGNAL_EXIT_CODE`; the local `SIGNAL_EXIT` table deleted; header comment
   now says why the listeners matter beyond the terminal (an unheard signal
   runs no `exit` handler, i.e. no workload net). `packages/tui/src/run.tsx`
   comment updated. T2 red first (4 fails: SIGHUP/SIGBREAK/teardown counts).
4. `packages/cli/src/serve-signals.ts:21,47` — `serveStopSignals(platform)`;
   `awaitServeShutdown(host, stop, platform = process.platform)`; `SIGBREAK`
   added to the exit-code path via `SIGNAL_EXIT_CODE`. `SERVE_STOP_SIGNALS` is
   **deleted** (D3's arrow; its only remaining consumer was the test, which now
   asks `serveStopSignals("linux")`). T3 red first, by building
   `serveStopSignals` on the old table: 2 fails (win32 row + first-SIGBREAK).
   `cli/src/main.ts:1393` unchanged (defaults to the host platform).
5. `packages/tui/test/terminal-exit-net.test.ts` (new, `posixOnly("os")`) — T5:
   a real child, a real `SIGHUP`, `exit` handler must run, code 129.
6. `packages/cli/test/serve-signal-record.test.ts` — the 3 signal cases are
   `posixOnly("os")`; `scripts/test/posix-only.test.ts` pins `os` +1 site (the
   one `posixOnly("os")` in the loop covers all 3 signals — the pin counts call
   **sites**, so the loop is one) and +1 for T5's file.
7. `changelog.d/windows-signals.fixed.md`.

**Mutation checks** (each applied to the source, run, then reverted):

| mutation | result |
| --- | --- |
| M1 `SIGNAL_EXIT_CODE.SIGHUP` 129 → 130 | 2 fail (T1 `SIGNAL_EXIT_CODE`, T2 SIGHUP exit code) |
| M2 drop `"SIGHUP"` from the POSIX row | 6 fail — including **T5** (`a signalled TUI runs its exit nets > SIGHUP …`) and T2's teardown count |
| M3 win32 row `SIGBREAK` → `SIGTERM` | 3 fail (T1 win32 row, T3 `serveStopSignals`, T3 SIGBREAK shutdown) |
| M4 (shown pre-fix) deleter `.exe` strip | 3 fail (T4 k8s + 2 docker) — and the strip **alone** left `BUN.EXE` red, which is how the `.toLowerCase()` drift was found |

**Drift from the Implementation** (all recorded above): D4 gained a case fold
(doc corrected); `SERVE_STOP_SIGNALS` removed rather than re-typed (the design's
own arrow); the probe's `GetConsoleWindow` had to come from the **parent**
(a `MainWindowHandle` lookup from the runner is 0 for a console child under an
ssh session, so the first close attempt delivered nothing); Ctrl+C delivery
unproven as noted; `packages/cli/src/attach-run.ts:462`'s comment left untouched
(its wording already says SIGTERM/SIGHUP, and is now true on POSIX too).


## Review

*— claude-opus-5-5, 2026-12-01* (fresh context; same model family as the planner, different from the DeepSeek executor)

**Verdict: APPROVE-WITH-NITS** — no HIGH/MEDIUM.

- **Gate (macOS, this worktree):** touched files 80 pass / 0 fail (9 files: core/platform-signals, tui/terminal, tui/terminal-exit-net, tui/terminal-background-probe, cli/serve-signals, cli/serve-signal-record, k8s/pod-cleanup, docker/container-cleanup, scripts/posix-only); `bun run typecheck` clean; `bun run lint` clean (2967 files). Full parallel `bun run test` not re-run here.
- **Mutation (reverted, `git status` empty after):** POSIX row without SIGHUP → 7 fails incl. T5 on a real process (exit by signal, no marker); pod-cleanup without `.toLowerCase()` → `BUN.EXE` case fails; container-cleanup without the `.exe` strip → both bun.exe tests fail. Non-vacuous.
- **Premises:** `attach-run.ts:462` (R6 hang-up promise), `engine-runtime.ts:395` (`armExitNet`), `pod-cleanup.ts:200` (detached spawn) — TRUE. Load-bearing assumption (a)+(b) rests on Execution's native probe (console close 129, Ctrl+Break 149, deleter alive 8 s later); not re-run by me (no PC access).
- **Attacks tried:** (1) §7 lifecycle: a non-`--rm` TUI on hang-up arms no net (`attach-run.ts:465`) → only detaches; detached `--rm` keeps the `saved()/others` gate → holds. (2) Second listener (`process-group.ts:179`) racing the TUI's SIGHUP: either order reaches `process.exit` → `exit` → `runOnce` → holds. (3) Secrets in argv for `bun.exe`/`tentacle.exe` → none (tests pin it). (4) Other signal sites (`cli/terminal.ts:30`, `main.ts:2628`, `relay.ts:119`) — non-TUI or W5, out of scope.
- **LOW 1 (pre-existing, not this diff):** a window close / Ctrl+Break between pod/container creation and `startTui` mounting (`run.tsx:152`) has no listener, so the `--rm` net is skipped in that window; the changelog line reads as unconditional. Same on POSIX for SIGTERM/SIGHUP today.
- **LOW 2:** `terminal-exit-net.test.ts:722` hand-rolls a `Bun.sleep(20)` poll instead of `untilAsync` (§9 style; it does poll the condition).
- **Unverified:** a real pty hang-up (`stdout.write(LEAVE_FULLSCREEN)` onto a dead tty inside the SIGHUP handler) — the sandbox refused the pty harness. If the write throws synchronously, `proc.exit(129)` is skipped and the exit becomes an uncaught-exception exit (nets still run via `exit`, code 1). Verify: `script -q /dev/null bun <child>` + `kill -9` the `script`.
- **Executor behaviour:** ran the native red/green and probe as planned, caught two of its own win32 defects (hung test, `BUN.EXE`) and corrected the plan doc; honest about the missing engine end-to-end (0.4).

**Notes/debt (planner):** `pair`'s signal re-raise (`cli/main.ts:258-279`) is
POSIX-only (win32 `kill(self)` ⇒ ENOSYS/hard kill; its `exit` hook still runs
on a normal exit); relay/`run --detach` on win32 = W5; POSIX double SIGHUP
listener in a serve that ran a shell command (above); an environment
kill-on-close Job (sshd, CI) kills the deleter — the user's environment, not
tentacle's net.
