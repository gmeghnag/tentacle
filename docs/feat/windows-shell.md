# feat/windows-shell — the shell tool on native Windows (W3)

> **Status:** implementation (APPROVED — orchestrator, owner-delegated)
> **Branch:** `feat/windows-shell`
> **Type:** feat · **Size:** M · **Blast:** load-bearing · **Suited:** Opus plan + fresh-context Opus review (mandatory, red-teams AGENTS §7 pod/container lifecycle + "secrets via env"), DeepSeek exec; native red/green on the Windows PC is part of Execution
> **Changelog:** `changelog.d/windows-shell.added.md`

## Context

*— claude-opus-5-5, 2026-11-30*

W3 of `docs/eval/windows-support.md` (row W3, line 359). On native Windows
every host-side shell spawn is hard-wired to `/bin/sh`, which does not exist,
and every kill tree is a POSIX process group, which does not exist either:

- the shell tool, hooks and the search tool go through
  `HostExecution.spawnShell` → `shellArgv(shell, …)` with `POSIX_SH =
  {path: "/bin/sh"}` (`packages/exec/src/shell.ts:36`,
  `packages/exec/src/host-execution.ts:421-422`); bash is probed only at
  `/bin/bash`, `/usr/bin/bash`, `/usr/local/bin/bash` (`shell.ts:33`);
- three more sites spawn `["/bin/sh", "-c", command]` directly:
  `apiKeyCommand` (`packages/config/src/load.ts:591`), the A2A harness
  (`packages/agent/src/harness/a2a.ts:78`), the token command
  (`packages/cli/src/flags.ts:658`); hooks run through `env.exec`
  (`packages/agent/src/hooks.ts:765`), contract `core/src/hooks.ts:14`;
- kill = `process.kill(-pgid, sig)` (`packages/exec/src/process-group.ts:101`),
  liveness = `process.kill(-pgid, 0)` (`:159`), exit net = SIGKILL each live
  pgid from `process.on("exit")` (`:108-121`), children spawned
  `detached: true` to get pgid = pid (`host-execution.ts:430`).

**Evidence (native, recorded):** the serial one-file-per-process run on the
owner's Windows PC (main b1b29259, eval addendum "after windows-test-hygiene",
`docs/eval/windows-support.md:583`) has `tools/search` **37**,
`exec/process-tree` **15**, `exec/host-execution` **10** fails, classified as
`/bin/sh` ENOENT (triage addendum, `:571`: W3 owns 108 = `/bin/sh` ENOENT 107 +
confinement 1). After windows-paths-2 (2eaa7a90) the exec/tools rows are
unchanged (`:587`: tools 43 · exec 33).

**Decisions it serves.** Owner Q2 (dd920e05, `windows-support.md:306-308`):
**Git Bash when found, else `pwsh`, else `powershell.exe`; the tool
description names the actual shell; config override `shell.program`; ONE
`shell` tool.** Owner W11 (d251b1c8): `install.ps1` offers `winget install
Git.Git`, so most users have Git Bash. Builds on W2 (14706d52) and
windows-paths-2 (2eaa7a90). W4 (signals, the win32 delete-on-exit child) and
W5 (pipes) are NOT in scope.

**Repro (for the executor, run on current `main` before any edit).** The
planner could not reach the PC this session (ssh needs an approval this
session did not have), so the red above is the recorded one; the executor
re-records it:

```powershell
# on the Windows PC, clone %USERPROFILE%\tentacle-w2 updated from a bundle of main
cd $env:USERPROFILE\tentacle-w2
foreach ($f in "packages/tools/test/search.test.ts","packages/exec/test/process-tree.test.ts","packages/exec/test/host-execution.test.ts") {
  & "$env:USERPROFILE\.bun\bin\bun.exe" test $f 2>&1 | Select-String -Pattern "^\s*\d+ (pass|fail|skip)"
}
```

Expected on main: 37 / 15 / 10 fail (± the slow-box timeouts the runner logs).

## Implementation

*— claude-opus-5-5, 2026-11-30* — **APPROVED** (orchestrator decisions below; none weakens an AGENTS §7 trust rule)

### Load-bearing assumption

**A Job Object created by tentacle with `JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE`,
holding ONLY the shell children (never tentacle's own process), kills each
command's whole tree on kill and on any death of tentacle — and touches
nothing else tentacle spawns.** What is proven: `bun:ffi` opens
`kernel32.dll` on the PC (`windows-support.md`, first-run addendum: "bun:ffi →
kernel32.dll GetCurrentProcessId PASS"), and a `detached` grandchild survives
its parent there. What is NOT yet proven and is the executor's **first
native step** (a probe in `.tentacle/tmp/windows-shell/`, before any source
edit): `OpenProcess(PROCESS_SET_QUOTA|PROCESS_TERMINATE, pid)` +
`AssignProcessToJobObject` on a `Bun.spawn`ed Git Bash child succeeds;
`TerminateJobObject` kills a `sleep` grandchild; hard-killing the owning bun
(`taskkill /F /PID`, no `/T`) kills it via kill-on-close; a `detached` child
spawned by the same bun is NOT killed. If the assign fails (e.g. a job
forbidding nesting), STOP and report: the taskkill fallback below would be
the only net, and that is a plan change.

### Preconditions

- `shell.ts` is the one seam and must stay FFI-free: `@tentacle/tools`
  imports it via `@tentacle/exec/shell` (`shell.ts:20-22`,
  `packages/exec/package.json` `"./shell"`).
- The candidate list is FIXED, never a `PATH` search, so a workspace-planted
  `bash` is never picked (`shell.ts:9-10`). Resolution is once per process,
  in the process that spawns (`shell.ts:11-14`, `:51-57`).
- Model commands use `hostShell()`; everything else uses `POSIX_SH`
  (`host-execution.ts:421`); the search tool's probe and commands are
  non-model `env.exec` (`packages/tools/src/search-tool.ts:75`, `:235`);
  the shell tool sets `modelShell: true` (`packages/tools/src/builtins.ts:660`).
- The tool description is built at **module load** from `hostShell()`
  (`builtins.ts:585-592`) — before any config is loaded.
- Kill contract: a signal-killed command reports `exitCode` null → `exec`
  maps to 124, a background job preserves null (`host-execution.ts:376-377`,
  `:400-401`). A released, empty group is never signalled (pid may be
  recycled); a lingering one is (`host-execution.ts:452-458`,
  `process-group.ts:171-184`).
- The exit net lives on the main thread; a Worker forwards pgids
  (`process-group.ts:9-20`, `:136-139`; `cli/src/worker.ts:33`,
  `cli/src/local-runtime.ts:45`).
- The child env is `scrubSensitiveEnv(process.env)` minus an inherited
  `BASH_ENV` for bash (`host-execution.ts:474-481`).
- Other users of the group API: ssh dialer (`docker/src/ssh-dialer.ts:214,310`)
  and the CLI harness (`agent/src/harness/process.ts:93-100`, injected from
  `cli/src/wiring.ts:98`). They keep `detached: true`; they gain the win32
  job via `trackGroup` with no change of theirs.
- `config` and `agent` do not depend on `@tentacle/exec` today
  (`packages/config/package.json`, `packages/agent/package.json`); `exec`
  depends only on `core` → adding `@tentacle/exec` to both makes no cycle.
- Test markers: a `posixOnly` marker is never for a failure whose cause is
  the SOURCE spawning `/bin/sh` (`scripts/test/support/posix-only.ts:9-11`);
  the macOS/Linux gate allows only the 3 opt-in skips (AGENTS §6).

#### Orchestrator decisions

- **D1 — two shell roles.** `hostShell()` (model role: the shell tool + its
  background jobs) and `posixShell()` (POSIX role: tentacle- or user-written
  `sh` commands — search probe/commands, hooks, `apiKeyCommand`, A2A, token
  command). POSIX: unchanged (`bash` candidates / `/bin/sh`). win32 model
  role: **Git Bash → `pwsh` → `powershell.exe`** (owner Q2). win32 POSIX
  role: **Git Bash only**; none → a typed `NoPosixShellError` ("needs Git
  Bash: install Git for Windows — `winget install Git.Git`") thrown at spawn,
  in place of today's ENOENT. *Why:* those commands are POSIX by contract
  (`core/hooks.ts:14`, the search tool's sh scripts); running them in
  PowerShell would silently mean something else (the eval's top shell risk).
- **D2 — Git Bash = `<GitRoot>\usr\bin\bash.exe`, spawned directly**, roots
  from a fixed list: `%ProgramW6432%\Git`, `%ProgramFiles%\Git`,
  `%LOCALAPPDATA%\Programs\Git` (winget user scope), each required to be an
  absolute drive path. Never `bin\bash.exe` (a launcher that forks the real
  bash at once — that grandchild could start before the job assignment and
  escape it), never `%SystemRoot%\System32\bash.exe` (WSL), never `PATH`.
  Since `--noprofile` skips `/etc/profile`, the child env prepends
  `<GitRoot>\usr\bin;<GitRoot>\mingw64\bin` to PATH (so `find`/`grep`/`sed`
  are Git's, not `System32\find.exe`). `pwsh`: `%ProgramFiles%\PowerShell\7\pwsh.exe`;
  `powershell.exe`: `%SystemRoot%\System32\WindowsPowerShell\v1.0\powershell.exe`.
  `HostShell.kind` gains `"pwsh"` (argv `-NoLogo -NoProfile -NonInteractive
  -Command <cmd>`); Git Bash is `kind: "bash"` (same argv as today).
- **D3 — win32 kill tree = one Job Object per command** (non-inheritable
  handle, `KILL_ON_JOB_CLOSE`), assigned right after `Bun.spawn`. Kill =
  `TerminateJobObject`; liveness ("group alive") = `ActiveProcesses > 0`
  from `QueryInformationJobObject(JobObjectBasicAccountingInformation)`;
  release of an empty job = `CloseHandle`. This keeps the lingering-group
  semantics (`cmd &` after `bash` exited) that a parent-pid walk
  (`taskkill /T`) cannot: an orphan's parent is gone. Same public API
  (`trackGroup`/`killGroup`/`releaseGroup`/`isLingering`), keyed by pid.
- **D4 — never put tentacle's own process in a job.** A process-wide job
  would also kill everything tentacle spawns to OUTLIVE it: the
  delete-on-exit child of `run --rm` (AGENTS §7 lifecycle; win32 is W4's),
  the daemon, a `run --detach` relay. Only `trackGroup`ed pids are assigned.
- **D5 — fallback when the job cannot be made** (dlopen/create/assign fails):
  `%SystemRoot%\System32\taskkill.exe /T /F /PID <pid>` (absolute path, argv
  = the pid only, env = `{SystemRoot}` only — no inherited secrets reach a
  third binary), only while the leader is NOT released (after that the pid
  may be recycled → treated as empty; the orphan gap is stated, not hidden).
  Its exit net = a synchronous `spawnSync(taskkill)` per live pid from
  `process.on("exit")`. No raw terminal write (AGENTS §7 Ink rule): surfacing
  the fallback to the user is debt for a follow-up; if it triggers on the PC,
  Execution records it.
- **D6 — no grace on win32.** A console-less child has no SIGTERM to catch;
  kill is immediate and hard. `HostExecution` records the procs it killed and
  reports them as killed (`exec` → 124, background → null), since
  `TerminateJobObject` yields a plain exit code.
- **D7 — win32 spawn of a shell child: `detached: false`, `windowsHide: true`**
  (`detached` on win32 is `DETACHED_PROCESS`: each console grandchild would
  open a window). The other `detached` spawns (ssh dialer, harness) are W4's.
- **D8 — Worker threads on win32:** `trackGroup` makes the job in the calling
  thread (handles are process-wide; kill-on-close IS the net), no forward.
- **D9 — `shell.program` is split out** to a follow-up
  `feat/windows-shell-program` (add to TODO.md at merge). *Why:* the
  description is fixed at module load (`builtins.ts:585-592`) before config
  exists, so an override needs a new seam (lazy description + passing the
  shell into `HostExecution`, whose `shell` option is test-only today,
  `host-execution.ts:93-98`). Config is only `<configDir>/config.jsonc`
  (`config/src/load.ts:74`), user-owned, so the override carries no
  project-trust question — the split is scope, not a trust choice.

### Design

1. **`shell.ts` (pure, FFI-free).** `resolveShell(isExecutable, host)` and a
   new `resolvePosixShell(isExecutable, host)` where `host = {platform, env}`
   is injected (default `process`), so every win32 branch is unit-tested on
   macOS. `hostShell()` / `posixShell()` cache once per process.
   `posixShell()` returns `HostShell | undefined` (undefined only on win32).
   `shellArgv` adds the `pwsh` case. New `shellEnv(shell, base)`: drops an
   inherited `BASH_ENV` for bash (moved from `host-execution.ts:476-479`)
   and, for Git Bash, prepends the two Git dirs to the PATH key **found
   case-insensitively** (`Path` on Windows; a second `PATH` key would make
   the winner undefined). `HostShell` gains an optional `gitRoot`.
   `POSIX_SH` stays exported for POSIX callers/tests.
2. **`win-job.ts` (new, the only win32 FFI).** Lazy `dlopen("kernel32.dll")`
   on first use, never at module load on POSIX: `CreateJobObjectW(null,
   null)`, `SetInformationJobObject(job, 9, info, 144)` with `LimitFlags` at
   offset 16 = `0x2000`, `OpenProcess(0x0101, 0, pid)` +
   `AssignProcessToJobObject` + `CloseHandle(proc)`, `TerminateJobObject`,
   `QueryInformationJobObject(job, 1, buf, 48)` (`ActiveProcesses` at offset
   40), `CloseHandle(job)`. Every call returns a boolean; failure never throws.
   (Struct sizes/offsets are x64 = arm64; the native probe pins them.)
3. **`process-group.ts`.** A `win32` branch behind the same exports:
   `trackGroup(pid)` → job create+assign (D3) else fallback registry (D5);
   `killGroup(pid, _sig)` → `TerminateJobObject` / taskkill; `groupAlive` →
   `ActiveProcesses > 0`; `untrackGroup` → `CloseHandle`. The `sigaction`
   probe and the SIGHUP/SIGTERM listeners stay POSIX-only (the probe already
   degrades, `:66-68`; W4 owns win32 signals). POSIX code path unchanged.
4. **`host-execution.ts`.** `spawnShell`: role pick (model → `this.shell`,
   else `posixShell()`; undefined → throw `NoPosixShellError`); win32 spawn
   options per D7; env via `shellEnv`. `terminate`: on win32 kill once, no
   SIGKILL timer, mark killed (D6). `exec`/`spawnBackground` map killed → 124
   / null.
5. **Direct sites** (`config/load.ts:591`, `agent/harness/a2a.ts:78`,
   `cli/flags.ts:658`): `Bun.spawn(shellArgv(posixShell() ?? throw…, cmd),
   {env: shellEnv(…, process.env)})` — the env is the inherited one as today
   (these are the user's own commands; scrubbing is not this task), plus the
   Git PATH. `apiKeyCommand`'s injected runner seam is unchanged.
6. **Description** (`builtins.ts:585-590`): bash → `Bash command to run via
   <path> -c.` plus, for Git Bash, `(Git Bash on Windows: write paths as
   C:/x or /c/x)`; pwsh → `PowerShell command to run via <path> -Command (not
   bash: use PowerShell syntax).`; sh unchanged.

### Files

In dependency order:

1. `packages/exec/src/shell.ts` — roles, win32 candidates, `pwsh` argv, `shellEnv`.
2. `packages/exec/src/win-job.ts` — new, kernel32 FFI.
3. `packages/exec/src/process-group.ts` — win32 branch.
4. `packages/exec/src/host-execution.ts` — role pick, spawn options, killed mapping, `NoPosixShellError`.
5. `packages/exec/src/index.ts` — export `NoPosixShellError`, `posixShell`.
6. `packages/config/src/load.ts` (+ `packages/config/package.json` dep `@tentacle/exec`).
7. `packages/agent/src/harness/a2a.ts` (+ `packages/agent/package.json` dep `@tentacle/exec`), `bun.lock`.
8. `packages/cli/src/flags.ts`.
9. `packages/tools/src/builtins.ts` — description.
10. `packages/core/src/hooks.ts:14` — comment: "POSIX shell (`/bin/sh`; Git Bash on Windows)".
11. Tests (below); `changelog.d/windows-shell.added.md`.

No protocol, persistence, or wire change → no `protocol.d/` note.

### Failure modes

- **No Git, no pwsh** → model role falls back to `powershell.exe` (always
  present); POSIX role → `NoPosixShellError` with the install hint: the
  search tool/hook/`apiKeyCommand` fail loudly with a readable cause, as they
  fail today with ENOENT. Never a silent run in the wrong shell.
- **Job create/assign fails** → D5 fallback; leader-alive kill still works;
  lingering orphans after the leader exits are not killed (stated gap).
- **Assign races a fast grandchild** → mitigated by D2 (no launcher; MSYS
  bash initialises before it forks the command); the native test spawns
  `sleep N &` trees and asserts none survive (below).
- **Pid recycled between spawn and `OpenProcess`** → a command that exits in
  microseconds; the worst case is assigning a stranger to a job we then
  close when empty (no kill: `untrackGroup` on an empty job only closes it;
  `killGroup` after release is refused, `host-execution.ts:452-454`).
- **Hard death of tentacle** (TerminateProcess, crash) → OS closes job
  handles → trees die. Stronger than POSIX (where SIGKILL bypasses the net).
- **Detached children that must outlive tentacle** (D4) — not in any job:
  pinned by a test.
- **Handle inheritance** — job handles are created non-inheritable, so no
  child keeps a job alive past tentacle.
- **Env key case** — `Path` vs `PATH` handled case-insensitively (D2/Design 1).
- **Worker termination** — jobs stay until process exit, then die (same as
  POSIX, where the main-thread net acts at exit).
- **Secrets** — taskkill argv carries only a pid, env only `SystemRoot`; no
  new argv anywhere carries a secret (the `sh -c <command>` argv is today's).
- **Version skew** — none: host-only, no wire/on-disk change.

### Tests

Red = the named files on **main** (natively: search 37, process-tree 15,
host-execution 10; on macOS: the new pure tests fail on the old signatures —
on an assertion, not an import error: add the new exports as stubs first if
needed). Green = after, on macOS AND natively. No new skip on macOS/Linux
(baseline: 3 opt-in only), no new `posixOnly` for a source-`/bin/sh` cause.

- `packages/exec/test/shell.test.ts` (pure, injected `{platform, env}` +
  `isExecutable`): Git in `ProgramW6432` / `ProgramFiles` / `LOCALAPPDATA`;
  `bin\bash.exe` and `System32\bash.exe` never picked even if executable;
  a relative/empty root env ignored; no Git → `pwsh` → `powershell.exe`;
  `resolvePosixShell` undefined on win32 without Git and `/bin/sh` on POSIX;
  `shellArgv` for `pwsh`; `shellEnv` prepends to an existing `Path` key
  without adding `PATH`, drops inherited `BASH_ENV`, keeps an explicit one.
- `packages/exec/test/process-tree.test.ts` — made cross-platform: `alive(m)`
  = `pgrep -f` on POSIX, a PowerShell CIM query by command-line marker on
  win32 (excluding itself; poll 250 ms there); cleanup likewise. Existing
  cases become the win32 green. Add: (a) a `sleep N &` lingering tree is
  killed after `bash` exited; (b) via the existing `fixtures/exit-net.ts`,
  hard-kill the fixture process (POSIX: SIGKILL is out of the net's reach —
  so on POSIX this case asserts the *normal-exit* net as today; win32:
  `taskkill /F /PID` without `/T`) → its shell tree is gone; (c) a
  `detached` non-shell child spawned by the fixture is STILL alive after (D4).
- `packages/exec/test/host-execution.test.ts` — the `/bin/sh` expectations
  (`:138-173`) read the role's resolved path; killed `exec` → 124 and
  background → null on both platforms; `NoPosixShellError` via an injected
  no-Git host.
- `packages/tools/test/search.test.ts` — the test's own `/bin/sh` spawns
  (`:49`, `:203`, `:246`, `:820`, `:887`) go through `shellArgv(posixShell())`
  + `shellEnv`, so the test PATH still finds Git's tools on win32.
- `packages/tools/test/` builtins description: Git Bash / pwsh wording.
- **Mutation (§9), each must turn a test red, then revert:** assign
  tentacle's own pid instead of the child's → (c) fails; skip the assign →
  (b) fails; return `"PATH"` unconditionally in `shellEnv` → the env test
  fails; pick `bin\bash.exe` → the candidate test fails.
- **Native gate:** the three named files + `exec/*` + `config/load` +
  `cli/flags*` + `agent/harness*` via `run-suite.ps1` on the PC (light
  load, never reboot), before/after counts pasted into Execution; full
  `bun run check` on macOS.

## Execution

*— claude-opus-5-5, 2026-11-30* (resuming DeepSeek's partial tree after the watchdog stop)

**Load-bearing check: NOT RE-RUN — open.** (Fix round 1: still open — this
executor has no PC credential either; the exact native close, and which part the
win32 kill-unit unit tests now cover off-Windows, is under "Fix round 1"
below.) This session could not reach the
PC: every `ssh … giuli@192.168.1.2` needed an approval the session did not
have. DeepSeek's probe scripts are in `.tentacle/tmp/windows-shell/`
(`probe0-3.ts`, `probe3.ps1`, `dbg.ts`; `probe1.ts` = create job → spawn Git
Bash `sleep & sleep` → assign → `TerminateJobObject` → CIM count), but their
OUTPUT was recorded nowhere I could find, so the assumption stays **unproven**.
DeepSeek had written "measured natively: 700 ms later left the grandchild out,
at once caught all four pids" into `win-job.ts`; I could not verify it, so I
replaced it with the documented fact (members' FUTURE children only). The
native red (37/15/10) and the native green are likewise **not recorded**. Next
step: on the PC, `probe1.ts` (assign at once, no 700 ms sleep) + the native gate
listed under Tests.

**As built (macOS), in plan order** — DeepSeek's edits kept, except where noted:

1. `exec/src/shell.ts` — roles (`resolveShell`/`resolvePosixShell` with an
   injected `{platform, env}`, `hostShell`/`posixShell` cached, and
   `requirePosixShell`), `NoPosixShellError`, Git roots from
   `ProgramW6432`/`ProgramFiles`/`LOCALAPPDATA\Programs` (drive paths only),
   `usr\bin\bash.exe` only, `pwsh` → `powershell.exe`, `shellArgv` `pwsh`,
   `shellEnv` (finds the PATH key case-insensitively, drops `BASH_ENV` for bash).
   My fix: `winPath` was a strict-mode type error (`first` possibly undefined).
2. `exec/src/win-job.ts` — new, as designed (lazy `dlopen`, booleans, never throws).
   `taskkillTree`: absolute path, argv = flags + pid, env = `{SystemRoot}`.
3. `exec/src/process-group.ts` — win32 branch as designed. **My fix (a D5
   bug):** with no job, `groupAlive` asked `process.kill(pid, 0)` of the leader,
   but `groupAlive` only runs AFTER the leader exited, so a recycled pid would
   have kept the group lingering and a later kill would have taskkilled a
   stranger's tree. It now answers "empty" (the stated orphan gap).
4. `exec/src/host-execution.ts` — role pick, win32 `windowsHide` (no `detached`),
   `shellEnv`, kill once with no SIGKILL timer on win32, `killed` → 124 / `null`.
   **Drift:** a test-only seam `posixShell?: HostShell | null` (beside the
   existing test-only `shell`), because the plan's "NoPosixShellError via an
   injected no-Git host" had no seam in `HostExecution` — DeepSeek's version of
   that test returned early on every host with Git Bash, so it proved nothing.
5. `exec/src/index.ts` — no edit needed (`export * from "./shell.ts"`).
6–8. `config/load.ts`, `agent/harness/a2a.ts`, `cli/flags.ts` → `requirePosixShell()`
   + `shellArgv` + `shellEnv(…, process.env)`; deps + tsconfig paths, `bun.lock`.
9. `tools/builtins.ts` description (pwsh; Git Bash path hint). 10. `core/hooks.ts` comment.
11. Tests + `changelog.d/windows-shell.added.md`.

**Test drift (mine):**
- `process-tree.test.ts`: DeepSeek's hard-kill test was `test.skipIf(!IS_WINDOWS)`
  → a new non-opt-in skip on macOS (forbidden). It is now one cross-platform test
  (win32: `taskkill /F` without `/T`; POSIX: SIGTERM = the normal-exit net, as the
  plan says). The platform branches became one `TreeProbe` chosen once
  (`alive`/`killPid`/`killTentacle`/`pollMs`), so no per-test win32 `if`
  remains. Fixture path is `join(import.meta.dir, …)` (`URL.pathname` is `/C:/…`
  on win32).
- Two signal tests are `posixOnly("os")` (SIGHUP/SIGTERM delivery + POSIX exit
  codes; W4 owns win32 signals) → pinned in `scripts/test/posix-only.test.ts`
  (`process-tree.test.ts: 2`), with the reason in a comment.
- `host-execution.test.ts` / `shell.test.ts`: win32 `if` gates rewritten to
  branch on the resolved shell instead; the vacuous "keeps an explicit
  BASH_ENV" pure test (it only tested an object spread) replaced by "no PATH
  key → one is added" (the explicit-overlay case is pinned by the existing
  HostExecution test).

**Mutations (§9), macOS, each reverted after:**
- `shellEnv` key forced to `"PATH"` → `(fail) shellEnv > Git Bash prepends its two dirs to the EXISTING Path key, adding no PATH key` (23 pass / 1 fail).
- Git Bash path `bin\bash.exe` → 4 fail (`Git Bash is <root>\usr\bin\bash.exe…`, `winget's USER scope…`, `bin\bash.exe and System32\bash.exe… never picked`, `resolvePosixShell > win32: Git Bash only`).
- `posixShell: null` ignored → `(fail) … refuses with NoPosixShellError, not ENOENT (D1)`.
- background `killed` → `null` mapping dropped → `(fail) … a background job killed while running keeps a null exit code`.
- **Not run (win32-only):** assign tentacle's own pid → (c); skip the assign → (b).

**Results (macOS):** `scripts/test/posix-only.test.ts` + `packages/exec/test/` +
`tools/test/{search,builtins}` + `config/test` → **1072 pass, 0 fail, 0 skip**;
`agent/test/harness-*` → **217 pass, 0 fail**; `cli/test/{connect,a2a-wiring}` +
`config/test/config-keys` (the token command / `resolveTls`) → **68 pass, 0 fail**.
`tsc -p packages/exec` clean. In the other packages' `tsc -p`, every error is
in a file this task did not touch. `biome check` on the 20 changed files clean.
The full gate is left to the orchestrator's script.

### Fix round 1

*— claude-code_2-1-332_agent (AI_AGENT env; the exact model id is not surfaced to the executor), 2026-11-30*

Responds to Review round 1. **Finding 2 (MEDIUM) FIXED**; **finding 1 (HIGH)
PARTIAL — blocked on PC access** (below).

**Finding 2 — a win32 kill unit is no longer keyed by a recyclable pid.**
`trackGroup(pid)` now returns a `GroupRef` (`process-group.ts:51`, `:187`;
POSIX: the pgid, win32: an opaque, never-reused ref) and every kill-side call
takes that ref instead of the pid. The win32 map moved into `WinJobRegistry`
(`win-job.ts:201-254`), whose units are keyed by the ref (`track` never reuses
one) and which `process-group.ts`'s win32 branch delegates to
(`:187`, `:141-149`) — so a recycled pid cannot overwrite a live unit, and a
stale ref is REFUSED (`isGroupRef`, `process-group.ts:133-135`) rather than
addressing somebody else's tree. Call sites now carry the ref:
`host-execution.ts:361` (`WeakMap<Subprocess, GroupRef>`), `:481-490`,
`:506-523`; `docker/src/ssh-dialer.ts:205`, `:223`, `:228`, `:317-325`; the
harness seam `agent/src/harness/process.ts:56-60` (+ `:266`, `:284-286`,
`:317`) with its fakes in `harness-process.test.ts:140`,
`harness-permissions.test.ts:213`, `subagent-harness.test.ts:170`.
`win-job.ts` also takes the `kernel32` ops as an injected `WinJobOps`
(`win-job.ts:174-182`), so this logic is now provable on macOS
(`packages/exec/test/win-job.test.ts`, new).

**Red before green** (the pre-fix semantics — `units.set(pid, …)` and
`return pid`, exactly today's `winJobs.set(pgid, …)`), same test file:
```
(fail) … a recycled pid gets its OWN unit: killing the first never reaches the second
  Expected: not 4242 — at win-job.test.ts:60
(fail) … untracking closes that unit's handle only; a released ref is then dead
  [ - true, false, + true ] at win-job.test.ts:78   # untrack(P) closed B's job, A's leaked
 1 pass · 2 fail
```
After the fix: `4 pass, 0 fail` (win-job.test.ts), and
`process-group.test.ts` pins the new contract (`trackGroup` returns the pgid on
POSIX — red on the old `void`).

**Mutations (§9), each reverted (`cp` from
`.tentacle/tmp/windows-shell/win-job.green.ts`, `git diff` checked):**
- units keyed by pid again → the 2 fails above.
- `active()` reads a failed query (`-1`) as empty (`> 0` instead of `!== 0`) →
  `(fail) an unanswerable job query counts as ALIVE, so a release never closes
  a live tree`. That closes the reviewer's asymmetry nit: `-1` now means
  "cannot tell" = alive, as POSIX `EPERM` does — the dangerous direction was
  `releaseGroup` → `untrackGroup` → `closeJob`, i.e. kill-on-close killing a
  tree the query could not see.
- **Not runnable on macOS:** `HostExecution.terminate`/`spawnShell` using
  `proc.pid` instead of the ref (POSIX: identical value), and `isGroupRef`
  accepting a bare pid — win32-only, so they belong to finding 1's native list.

**Finding 1 — still open, and I could not close it: no credential.**
`ssh -o BatchMode=yes giuli@192.168.1.2 'echo SSH_OK'` →
`Permission denied (publickey,password,keyboard-interactive)`; no key of this
host is authorised and no password is available (an interactive prompt would
hang the run). Recorded fact, not an attempt to hide it: **nothing has been run
on Windows.** Also stale in Execution above: the probe scripts that Execution
refers to are NOT in `.tentacle/tmp/windows-shell/` (only `old-shell.ts`,
`red.test.ts`) — that directory was session-local to another worktree, so the
native run must be repeated, not re-read.

What the fix DOES remove from the native-only list: the win32 kill-unit
*logic* (arming order, what a kill/untrack touches, ref vs pid, the `-1`
reading) is now unit-tested on macOS with fakes. Still native-only, unchanged:
the FFI struct offsets (`win-job.ts`), `AssignProcessToJobObject` succeeding
against a `Bun.spawn`ed Git Bash, `TerminateJobObject` reaching a `sleep &`
grandchild, kill-on-close on `taskkill /F /PID` (no `/T`), and D4 (a
`detached` sibling survives).

**Exact next step for whoever has the PC** (`%USERPROFILE%\tentacle-w2`, light
load, never reboot) — this is the whole native close, no probe file needed,
because `process-tree.test.ts` already encodes the assumption:
```powershell
$bun = "$env:USERPROFILE\.bun\bin\bun.exe"
# 1. native RED: the SAME four files on main (b1b29259) — the plan's recorded
#    counts (Tests above): search 37, process-tree 15, host-execution 10 fails.
# 2. native GREEN: on feat/windows-shell, expect 0 fail (`win-job.test.ts` is
#    new — POSIX too, so it runs here already):
foreach ($f in "shell","process-tree","host-execution","win-job") {
  & $bun test "packages/exec/test/$f.test.ts" 2>&1 | Select-String -Pattern "^\s*\d+ (pass|fail)"
}
& $bun test packages/tools/test/search.test.ts 2>&1 | Select-String -Pattern "^\s*\d+ (pass|fail)"
# 3. the two win32-only mutations (each must turn its test red, then revert):
#    (c) win-job.ts armJob: OpenProcess(…, pid) → OpenProcess(…, process.pid)   → process-tree (c) fails
#    (b) win-job.ts armJob: `assigned = true` without AssignProcessToJobObject   → process-tree (b) fails
# 4. optional, the one thing no test pins: `bun -e` a `WinJob` log of
#    sizeof/offsetof after armJob → {handle} at +0, x64 = arm64.
`process-tree.test.ts` (b) is exactly kill-on-close (hard-kill the fixture,
`taskkill /F /PID` with no `/T`, and its shell tree must be gone) and (c) is
D4; the plain cases are `TerminateJobObject` reach.

**Results (macOS, narrow):** `packages/exec/test/` +
`docker/test/ssh-dialer` + `agent/test/harness-process` +
`harness-permissions` + `subagent-harness` + `cli/test/worker-exit-net` +
`cli/test/harness-wiring` → **262 pass, 0 fail, 0 skip**. `tsc --noEmit -p`
clean for `exec` and `docker`; for `agent`, clean in every file this task
touched (`harness/a2a-map.ts`, `harness-a2a-registry.test.ts` keep their
pre-existing lib errors). `biome check` on the 10 changed files: clean. The
full gate is the orchestrator's.

### Fix round 2

*— claude-code_2-1-332_agent (AI_AGENT env; the exact model id is not surfaced to the executor), 2026-11-30*

Responds to Review round 2. **Finding 1 (HIGH) CLOSED** — the PC was reachable
this time: the key the task scope names (`ssh -i ~/.ssh/win-pc-key
giuli@192.168.1.2`, PowerShell 5.1, bun 1.4.5) works, and the clone
`%USERPROFILE%\tentacle-w2` (at `e6270f95`, the paths-2 + TUI-glyph main) was
given the branch from a local `git bundle`. **The native green was NOT green**:
13 real win32 failures. All are fixed below.

**Native red on `main` (e6270f95, first run):** `tools/test/search` **62 pass /
37 fail** · `exec/test/process-tree` **0 / 15** · `exec/test/host-execution`
**8 / 15** (the plan's recorded 37/15/10, ± the drift of main since `b1b29259`).

**Native green on the branch BEFORE this round (`6b0e67f4`):** shell 24/0 ·
process-tree 11 pass · 4 skip · **2 fail** · host-execution 26/0 · win-job 4/0 ·
search 88 pass / **11 fail**.

The 13, and what each one was:

1. **8 × `T-S2` hostile PATTERNS** (`search.test.ts`): the row wrote its
   `hit.txt` with an UNAWAITED `Bun.write`, so `find`+`grep` ran against a file
   that Windows had not written yet — `engine=grep`, "no matches". This was a
   latent race that only win32 loses. Fix: `writeFileSync` (already imported).
2. **2 × `T-S9` (rg rows)**: the availability guard was `Bun.which("rg")`, which
   on the PC resolves an `rg` the resolved Git Bash cannot execute, so the guard
   never fired and the row failed with `rg: command not found` instead of
   skipping. Fix: ask the POSIX role (`shRun("command -v rg").exitCode === 0`) —
   the same shell the row then runs in.
3. **1 × `T-S2` symlink OUT of the workspace (fallback)**: the row relied on the
   fixture's `etc-link`, which is `/etc` only on POSIX; on win32 the fixture
   points it INSIDE (at `src`), so there was nothing to refuse and `isError`
   was false. Fix: the row builds its own genuine outside target — a SIBLING of
   the fixture root (`ROOT/outside`, outside the workspace on every platform)
   linked as `fx/out-link`. The rg-engine row uses it too, so that one now
   passes on a host without rg (the shell's confinement pre-check answers before
   rg is reached) *and* on one with it.
4. **1 × process-tree "a tree that ignores SIGTERM is SIGKILLed after the grace
   period"**: it asserted a POSIX fact — the tree is still alive INSIDE the
   grace window — and win32's kill is hard and immediate (D6), the tree was
   already gone. Fix: the window is now a `TreeProbe` capability (`graceMs`: 300
   POSIX / 0 win32), so the win32 run asserts the same `trap '' TERM` tree dies
   at once. **No new skip** — and no new `posixOnly`.
5. **1 × process-tree "kill on an exited job whose group is empty … returns
   false"**: measured natively (`probe4.ts`, `jobActiveProcesses` around a
   `bash -c true`): a Job Object can still LIST the leader it just reaped — one
   run read `active=1` at exit and `0` one tick later, the next read `0` at once
   — so `TerminateJobObject` on an already-empty job succeeded and
   `BackgroundJobs.kill` answered `true`. Fix in `win-job.ts`:
   `WinJobRegistry.kill` refuses to signal a job the query CONFIRMS empty (`0` →
   `false`, as POSIX `ESRCH`); `-1` ("cannot tell") still attempts the kill. The
   test's win32 branch polls the same answer, bounded at 1 s — far under
   `LINGER_PROBE_MS` (5 s), so the `false` can only come from the job's own
   accounting, never from the linger timer untracking the unit.

**Native green AFTER this round (final, run twice for the process-tree file):**
shell **24/0** · process-tree **13 pass · 4 skip · 0 fail** · host-execution
**26/0** · win-job **5/0** · search **99/0**. The 4 skips are the pinned
`posixOnly("os")` signal tests (W4 owns win32 signals), so `pin` unchanged:
`scripts/test/posix-only.test.ts` 7 pass, 0 fail. The FFI struct offsets are now
also confirmed by measurement, not only by reading: the accounting dump showed
`ActiveProcesses` at offset 40 going 0 → 1 → 2 as two children joined one job,
and `AssignProcessToJobObject` returned 1 for a `Bun.spawn`ed Git Bash — and
`process-tree`'s D3/D4 tests (kill-on-close via `taskkill /F` with no `/T`, and
a `detached` sibling surviving) pass natively.

**Mutations (§9), each reverted (pristine copy restored; `git status` shows only
the four round-2 files):**
- **native** `WinJobRegistry.kill` → unconditional `terminate`:
  `win-job.test.ts` **1 fail** ("a job the query confirms EMPTY signals
  nothing"); process-tree's win32 branch went red in its earlier form (1 fail)
  but **not** in the final form — that branch's answer depends on WHEN win32
  settles its accounting, so the deterministic pin of the rule is the unit test,
  and the test says so in a comment. Recorded, not hidden.
- **native** `writeFileSync` → unawaited `Bun.write`: **8 fail** (the
  hostile-pattern rows).
- **native** rg guard → `Bun.which("rg")` only: **1 fail** (the ripgreprc row).
- **native** `out-link` retargeted INSIDE (`fx/src`): **2 fail** (both
  symlink-out rows).
- **native** win32 `graceMs` 0 → 300: **1 fail** (`ignores SIGTERM`).
- **macOS** before the fix: the new `win-job.test.ts` case was red on the
  assertion (`Expected: false / Received: true`), then green.
- macOS re-run after every edit: process-tree + win-job + search **121 pass, 0
  fail, 0 skip**; `exec/test/{shell,host-execution}` 55 pass; `biome check` on
  the 4 changed files clean. Full gate is the orchestrator's.

**Drift from the Implementation:** (i) the plan's Tests said `search.test.ts`
needed only its own `/bin/sh` spawns moved to `shellArgv`; the native run showed
three more test-side issues (1–3 above) — test-only. (ii) `TreeProbe` gained
`graceMs` and `emptyKillAnswersFalse`. (iii) One production change beyond the
plan: `win-job.ts` `kill`'s "confirmed empty → no signal" rule, inside D6's
existing "the win32 kill is the job's" contract (no wire, no persistence, no
`/bin/sh`).

**Left open / caveats:** the ~1 ms win32 window in which a stop of an
already-exited leader may still answer `true` (harmless: nothing live is in that
job) — the OS has no atomic answer there; `pwshPath` still lacks the drive-path
check (round 1's nit); `rg` is not installed on the PC, so the rg-engine rows run
where rg exists (now correctly guarded). The PC clone sits on
`feat/windows-shell` @ `6b0e67f4` + these four files uncommitted; the earlier
session's dirty tree there was saved to `%USERPROFILE%\w2-dirty.bak.patch` (and
`win-job.bak.ts`) before it was reset for the red run, and the probe leftovers
were removed.

## Review

*— claude-opus-5-5, 2026-11-30* (fresh context; same model as the plan
author and the Execution resumer — shared blind spots possible)

**Verdict: REQUEST-CHANGES.** The macOS side is clean; the win32 side, which
is the whole point of the task, is unverified, and one pid-keying hazard is
new on win32.

**Findings**

1. **HIGH — the load-bearing assumption is unproven, and there is no native
   red/green** (Execution, "Load-bearing check: NOT RE-RUN — open"). The plan
   makes the native probe the executor's *first* step and says native
   red/green is part of Execution. Today nothing has run on Windows: the FFI
   struct offsets (`win-job.ts:37-44`), whether assign succeeds,
   kill-on-close on a hard kill, D4 (a `detached` sibling survives), and the
   process-tree tests' CIM probe (`process-tree.test.ts` `WIN32_PROBE`). On
   macOS the `killed` → 124/null mapping (`host-execution.ts:403`, `:435`)
   cannot go red either, because POSIX already reports `exitCode` null. The
   reviewer could not reach the PC (ssh needs an approval this session lacks).
   **To close:** run `probe1.ts`, the three files on `main` (red) and on the
   branch (green), and mutations (c) "own pid" and (b) "skip assign"
   natively, then paste the output.
2. **MEDIUM — win32 kill units are keyed by a recyclable pid**
   (`process-group.ts:181` `winJobs.set(pgid, …)`, plus
   `killGroup`/`isLingering`). On POSIX a lingering pgid cannot be reused,
   which `host-execution.ts:488-491` relies on. On Windows a pid can be reused
   as soon as the leader's handles close, even while job A still holds
   orphans. Failure scenario: (1) a background `srv &` leaves job A
   lingering under pid P; (2) a new command gets pid P; (3) `trackGroup(P)`
   overwrites A's entry, leaking A's job with no close; (4) the user stops
   background job A, so `terminate` → `isLingering(P)` → `killGroup(P)`, which
   terminates **job B**, the wrong command, and leaves A's tree running
   until tentacle exits. Fix: give each proc its own handle for its job
   (e.g. `trackGroup` returns a token, or HostExecution holds the `WinJob`),
   or at least never overwrite a live entry.

**Gate (macOS):** touched files (exec shell/host-execution/process-tree,
tools builtins/search, config/test, agent harness, posix-only) → **972 pass, 0
fail, 0 skip**. `bun run lint`: clean. `bun run typecheck`: clean. The full
`bun run test` was not re-run by this reviewer.

**Mutations (macOS), each reverted (`git diff --quiet` afterwards):**
- PATH key matched case-sensitively → 1 fail (`shellEnv … EXISTING Path key`).
- `bin\bash.exe` instead of `usr\bin\bash.exe` → 4 fails.
- `DRIVE_PATH` filter dropped → 1 fail (relative root ignored).
- `BASH_ENV` never dropped → 3 fails (`shell.test` + `host-execution.test`).

**Premises checked:** the `ActiveProcesses` offset 40 / size 48 and the
`LimitFlags` offset 16 / size 144 (x64) match the Win32 struct layouts
(checked by reading, not run). No `"/bin/sh"` literal is left in `src`. Hooks
run through `env.exec`, the POSIX role (`agent/src/hooks.ts:765`). `exec`
still depends only on `core`, so the new `config`/`agent` → `exec/shell`
edges make no cycle, and `shell.ts` stays FFI-free.

**Attacks tried:**
- Secrets in argv/env: taskkill gets only the pid and `{SystemRoot}`. Holds.
- POSIX behaviour change at the 3 direct sites: `shellEnv(sh, process.env)`
  is an identity copy. Holds.
- Planted shell via env/PATH: the roots are fixed and must be drive paths.
  Holds, though `pwshPath` does not apply the same drive check (nit).
- A failed job query (`-1`) counts as empty, so closing the handle kills a
  lingering tree. On POSIX the same uncertainty (`EPERM`) counts as alive
  (nit: asymmetric).
- Pid reuse → finding 2.

**Executor behaviour:** honest. Execution openly says the native check is not
done, and it removed an unverified "measured natively" claim instead of
keeping it.

### Round 2

*— claude-opus-5-5, 2026-11-30* (same fresh-context reviewer as round 1)

**Verdict: REQUEST-CHANGES**, only because finding 1 is still open. Finding 2
is fixed.

- **Finding 2 (MEDIUM): FIXED.** `trackGroup` now returns a `GroupRef`.
  `WinJobRegistry` keys units by a ref that is never reused
  (`win-job.ts:201-254`), and every caller addresses the ref, not the pid:
  `host-execution.ts` keeps a `WeakMap`, and `ssh-dialer.ts`,
  `harness/process.ts` and `cli/wiring.ts:375` are wired through. A grep finds
  no call left that passes a `.pid` to kill/release/lingering. POSIX
  behaviour is unchanged (the ref is the pgid; Worker forwarding is intact).
  Mutations, each reverted with a clean `git status`:
  - ref = pid → 2 fails in `win-job.test.ts`;
  - `active()` using `> 0` → 1 fail. The `-1` nit is closed too: a failed
    query now counts as alive, the same conservative answer POSIX gives.
- **Finding 1 (HIGH): STILL OPEN.** Nothing has run on Windows yet. Still
  untested there: the FFI offsets, assign / `TerminateJobObject` /
  kill-on-close, D4, the `WIN32_PROBE`, the killed → 124 mapping, and the
  `isGroupRef` / ref-vs-pid wiring in `HostExecution`. The fake-backed
  registry tests narrow the gap; they do not close it. **To close:** run the
  PowerShell block in Fix round 1 on the PC, with the red counts on `main`,
  the green counts on the branch, and mutations (b) and (c). That needs the
  PC credential (the owner, or a session that has it).
- **Gate (macOS):** `exec/test` + ssh-dialer + the harness tests + cli
  `worker-exit-net` / `harness-wiring` + tools search/builtins + posix-only →
  **402 pass, 0 fail, 0 skip**. `bun run lint` is clean (2929 files) and
  `bun run typecheck` is clean. I did not run the full `bun run test`.
- **Executor:** honest. It says outright that nothing ran on Windows, and it
  flags the Execution pointer to the probe scripts as stale.

### Round 3

*— claude-opus-5-5, 2026-11-30* (same fresh-context reviewer as rounds 1–2)

**Verdict: PASS.**

- **Finding 1 (HIGH): CLOSED on the recorded evidence.** Fix round 2 records
  a Windows run on the PC:
  - red on `main`: 37 / 15 / 7 fails;
  - green on the branch: shell 24/0, process-tree 13 pass / 4 skip (the pinned
    `posixOnly` ones) / 0 fail, host-execution 26/0, win-job 5/0, search 99/0;
  - the `ActiveProcesses` offset measured, assign = 1, and D3/D4 (kill-on-close
    without `/T`, a detached sibling surviving) passing;
  - 5 Windows mutations, each red.

  The record is specific and also reports its misses: one mutation stayed
  green in the final form, and the 13 failures were found and fixed. **I did
  not re-run it** (my ssh still needs an approval this session lacks), so this
  rests on Execution's record.
- **New `WinJobRegistry.kill` rule** (`win-job.ts:225-235`: a job the query
  confirms empty → `false`; `-1` still kills). It is correct. A tracked live
  leader can't read 0, so nothing live is skipped, and `terminate` → `false`
  leaves the real exit code. Mutations, each reverted with a clean
  `git status`:
  - unconditional `terminate` → 1 fail;
  - `<= 0` → 1 fail (pins the `-1` direction).
- **Test-only changes:**
  - `out-link` is now a real outside target (`ROOT/outside`). Mutated to point
    inside → **2 fails on macOS**, so both rows, including the rg one, really
    run here; nothing became a silent skip.
  - The rg guard via `shRun` keeps `rg` found on macOS.
  - `graceMs` / `emptyKillAnswersFalse` leave the POSIX assertions exactly as
    before.
  - `writeFileSync` fixes a real race the old unawaited `Bun.write` had.
- **Gate (macOS):** `exec/test` + tools search/builtins + posix-only → **313
  pass, 0 fail, 0 skip**. `bun run lint` is clean and `bun run typecheck` is
  clean. The full `bun run test` is the orchestrator's merge gate.
- **Nits left (not blocking):** `pwshPath` has no drive-path check; a stop in
  the ~1 ms after the leader exits may still answer `true` on Windows (stated
  in the doc).
- **Executor:** thorough and honest. It recorded the native red/green, the
  mutation that stayed green, and the plan drift.
