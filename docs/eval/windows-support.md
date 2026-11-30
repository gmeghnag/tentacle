# eval/windows-support — tentacle on Windows: WSL2 first, then native

> **Status:** review (eval verdict below; Implementation/Execution empty until promoted)
> **Branch:** none — an `eval`, committed directly to `main` (AGENTS §10)
> **Size:** L overall → split into 13 slices (W0–W12) · **Blast:** load-bearing where marked (shell tool, lifecycle/signals, local IPC, persistence fs semantics) · **Suited:** Opus for this eval and for every load-bearing slice; a weaker model may take the `contained` ones
> **Changelog:** none (an eval; each promoted slice names its own fragment)

## Context

*— claude-opus-5-5, 2026-11-29*

**Question.** What does it take for tentacle to run on Windows, and in what
order: (1) **WSL2 officially supported**, (2) **native Windows** (PowerShell /
Windows Terminal, no WSL)? Pods and Kubernetes stay Linux — a Windows laptop
drives Linux workloads, it never hosts a Windows pod. Brief: TODO.md
`eval/windows-support` (owner 2026-11-16).

**Method.** Evidence first: an `rg` inventory of every POSIX assumption
(counts below, script pasted in Repro), file:line samples per concern, and two
empirical probes — cross-compiling the REAL binary for `bun-windows-x64` and
`bun-windows-arm64` with the repo's own `buildBinary`. Nothing was run ON
Windows (no Windows host here): every "works on Windows" below is either
cited, proven by the cross-compile, or explicitly marked **unverified → probe**.
The Bun docs pages could not be fetched from this session (WebFetch denied for
bun.com), so Bun-on-Windows API claims are NOT cited from docs; they are
listed as runner probes instead (`probe.ts`, pasted below).

### Key facts (verified)

1. **The binary already cross-compiles for Windows, both arches.** Bun 1.4.3,
   the repo's `buildBinary` (same entrypoints + worker + embedded yoga):
   `tentacle-bun-windows-x64.exe` 115.5 MB, `tentacle-bun-windows-arm64.exe`
   102.4 MB (Bun reports the arm64 runtime as `bun-windows-aarch64-v1.4.3`).
   Not executed (no Windows host). So "does Bun support the target" is settled;
   "does every API we call behave" is not.
2. **The `serve` daemon and `connect` are already transport-portable:**
   `serve` listens on TCP WebSocket (`packages/daemon/src/ws-server.ts:371`,
   `hostname: options.host`) with the Noise channel; the in-process runtime is
   a Bun Worker over a port channel (`transport/src/port-channel.ts`). No unix
   socket on the core session path (§7 "TUI always over RPC" holds unchanged).
3. **Unix sockets exist only at the edges:** the detached-run control socket
   (`cli/src/control-socket.ts:202/227/254`, path `join(dir,"control.sock")`
   `cli/src/attach-run.ts:155`), the browser hub (`cli/src/browser-host.ts:46`
   `hub.sock`, `:334-338`), the pod resident (`cli/src/pod-resident.ts:77`,
   pod-side — stays Linux), and Docker/Podman endpoints
   (`docker/src/engine-endpoint.ts:58` `/var/run/docker.sock`,
   `docker/src/podman-endpoint.ts:41-78`, `docker/src/byte-duplex.ts:359`).
4. **The shell is hard-wired to `/bin/sh -c` in 5 spawn sites**, all host-side:
   the shell tool `exec/src/host-execution.ts:405`, `apiKeyCommand`
   `config/src/load.ts:584`, hooks (contract `core/src/hooks.ts:14`), A2A
   harness `agent/src/harness/a2a.ts:78`, `cli/src/flags.ts:623`. Pod-side
   `sh -c` (`cli/src/pod-binary.ts:161/327`, `cli/src/workload-shell-backend.ts:200`,
   `cli/src/engine-k8s.ts:384`) runs IN the Linux pod: unaffected.
5. **Kill trees are POSIX process groups**: `detached:true` → pgid
   (`exec/src/host-execution.ts:413`), `process.kill(-pgid, sig)`
   (`exec/src/process-group.ts:101`), liveness `process.kill(-pgid,0)` (`:159`),
   an exit net of SIGKILLs plus SIGHUP/SIGTERM→exit listeners (`:124/127`), and
   a libc `sigaction` probe via `bun:ffi` (`:52-68`) — which is wrapped in
   `try/catch` and degrades to "not ignored", so it does not crash on Windows.
6. **Only one module knows `win32` today:** `tui/src/clipboard.ts:10/20`
   (`clip`, `powershell Get-Clipboard`). The opener is `open` or `xdg-open`
   (`tui/src/os-open.ts:70`); 25 `process.platform` sites in 20 files.
7. **The config dir already resolves on Windows** to
   `%USERPROFILE%\.config\tentacle`: `env.HOME ?? homedir()` then
   `join(home, ".config", "tentacle")` (`config/src/load.ts:557-571`).
8. **The pod binary is chosen by the POD's arch, not the laptop's**
   (`cli/src/pod-binary.ts:39/54-55`): a Windows laptop downloads the Linux
   asset like a Mac does. k8s auth is `fetch`/`WebSocket` with per-call TLS
   (§7) — no `kubectl`, nothing POSIX.
9. **CI runs no tests at all today, on any OS.** `.github/workflows/build.yml`
   is the only workflow: it compiles 4 targets (linux x64/arm64, darwin
   arm64/x64) and smokes `--version`. The gate (`bun run check`) is local only.
   A Windows runner therefore cannot be "added to the test matrix" — there is
   no test matrix yet.
10. **Path confinement already uses `sep`** (`exec/src/host-execution.ts:264`
    `target.startsWith(root + sep)`), and `isSecretPath` lowercases and splits
    on both separators (`core/src/secret-path.ts:37-40`). `projectKey` hashes
    `realpathSync(resolve(cwd))` case-sensitively
    (`agent/src/session-store.ts:151-163`).

### Inventory (rg counts; `src` = non-test lines/files, `test` = under `**/test/**`)

| Concern | Pattern | src lines / files | test lines / files |
|---|---|---|---|
| shell | `/bin/sh`, `["sh","-c"]` | 21 / 15 | 89 / 39 |
| process groups | `detached:true`, `setsid` | 12 / 8 | 17 / 13 |
| | `process.kill(-pgid)` | 2 / 1 | 3 / 2 |
| | spawn of `ps`/`kill`/`pkill`/`lsof` | 24 / 13 | 80 / 38 |
| IPC | `unix:`, `.sock`, `socketPath` | 53 / 14 | 245 / 52 |
| signals | SIGHUP | 9 / 4 | 24 / 11 |
| | SIGTERM | 47 / 25 | 95 / 45 |
| | SIGINT | 29 / 15 | 52 / 22 |
| | SIGKILL/QUIT/USR/WINCH/TSTP/CONT | 30 / 15 | 71 / 32 |
| | `process.on("SIG…")` | 12 / 7 | 12 / 7 |
| paths | `` `${x}/y` `` template joins | 47 / 22 | 307 / 71 |
| | `split/startsWith/endsWith("/")` | 51 / 32 | 70 / 46 |
| | `realpath` | 66 / 15 | 127 / 29 |
| | `HOME` / `homedir()` | 19 / 12 | 35 / 22 |
| | `"/tmp` literal | 8 / 5 | 654 / 251 |
| perms/locks | `0o6xx/0o7xx`, `chmod` | 114 / 29 | 318 / 72 |
| | `"wx"` exclusive create (locks) | 15 / 9 | 18 / 11 |
| | `process.kill(pid, 0)` liveness | 6 / 6 | 10 / 10 |
| | `getuid/geteuid` | 7 / 7 | 21 / 13 |
| opening | the opener (`open`/`xdg-open`) | 2 sites: `tui/src/os-open.ts:70`, `cli/src/browser-link.ts:17` (`open -g -a "Google Chrome"`) | — |
| secrets | Keychain / `security` | 22 / 7 | 49 / 12 |
| containers | `docker.sock`/`podman.sock`/`unix://` | 27 / 10 | 148 / 40 |
| browser | NativeMessagingHosts | 5 / 5 | 5 / 5 |
| atomic writes | `rename(`/`renameSync(` | 27 files | — |
| already portable | `process.platform` / `"win32"` | 25/20 · 2/1 | 40/30 · 4/3 |

**Tests:** of 1127 test files, **340** match at least one POSIX pattern above
(an upper bound — many `"/tmp"` are fake-fs strings that never touch disk), and
**22** assert a file mode (`.mode … 0o…`), which Windows does not have.

### Per-concern analysis

Each row: what breaks · smallest seam · risk · size.

- **Shell tool (load-bearing).** `/bin/sh` does not exist on native Windows, so
  the agent's main tool, hooks, `apiKeyCommand`, A2A and `flags` all fail at
  spawn. Seam: one pure `shellArgv(command, host)` returning the argv + the
  shell's name for the tool description; all 5 host sites call it. Choice of
  shell is an owner question (Q2): Git Bash keeps the model's POSIX habits and
  every existing hook script; PowerShell is always present but changes quoting,
  pipelines and exit codes, and the model must be told. Risk high (the model's
  commands silently mean something else in another shell). M.
- **Kill trees + exit net (load-bearing).** No process groups: `kill(-pgid)`
  is meaningless; `detached:true` on Windows means a new console/process
  group, not a pgid. Seam: a `process-tree` module with two adapters — POSIX
  (today's pgid code, moved) and win32: kill = `taskkill /T /F /PID <pid>`;
  exit net = a **Job Object** with `JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE` via
  `bun:ffi` to `kernel32` (precedent: `process-group.ts` already uses
  `bun:ffi`), which kills every descendant when tentacle dies, even on a hard
  kill — stronger than today's POSIX net. Unverified: that Bun's `bun:ffi` can
  open `kernel32.dll` and that `AssignProcessToJobObject` on a Bun-spawned
  child succeeds (probe). Risk high (an orphaned `npm run dev` outliving
  tentacle; the §7 "only the net stops a job" note). M.
- **Signals / lifecycle (load-bearing, §7 pod/container lifecycle).** Node
  semantics on Windows (from nodejs.org/api/process.html "Signal events",
  read via a summary, not verbatim): SIGTERM cannot be received (it can be
  listened to but is never raised); SIGHUP is raised on console close and the
  process is killed ~10 s later; SIGBREAK on Ctrl+Break; Ctrl+C → SIGINT.
  `process.kill(pid,"SIGTERM")` is a hard terminate. Affected: the SIGTERM
  grace-then-SIGKILL of the shell tool (no grace on Windows), the
  SIGHUP→exit listeners (`process-group.ts:124`), the relay's SIGTERM/SIGINT
  (`cli/src/relay.ts:119-120`), and the detached delete-on-exit child
  (`k8s/src/pod-cleanup.ts:196`, `docker/src/container-cleanup.ts:99`), which
  must survive the TUI's death and Ctrl+C in the same console. Seam: a
  `signals` table per platform (which to listen to; SIGBREAK added; SIGHUP's
  10-s budget documented) + the cleanup child spawned with a flag set that
  leaves the console group (unverified in Bun → probe). The "window closed =
  only detach" rule (§7) maps onto SIGHUP-on-console-close; the 10-s cap must
  fit the save confirmation. Risk high. M.
- **Local IPC (load-bearing for detached runs).** `control.sock` and
  `hub.sock` need a Windows equivalent. Seam: `localEndpoint(kind, dir)` →
  a unix path on POSIX, `\\.\pipe\tentacle-<hash(dir)>-<kind>` on win32; the
  `node:net` server/client code is unchanged if Bun honours pipe paths in
  `listen(path)`/`createConnection(path)` (Node does; **Bun unverified → probe**).
  Security: today the socket is `chmod 0600` (`cli/src/pod-resident.ts:326`
  pattern); a named pipe's default DACL is NOT owner-only, so the pipe needs an
  explicit security descriptor or an auth token in the first frame. Fallback if
  pipes fail: `127.0.0.1` TCP + a random token in a 0600-equivalent file.
  Until W5, `run --detach` and the browser refuse on win32 with an honest
  message. Risk high (a local same-user takeover channel). M.
- **Paths.** Most `` `${x}/y` `` joins are harmless (Win32 accepts `/`), but
  string comparisons are not: `startsWith(`${home}/`)` in
  `cli/src/pod-stderr-log.ts:97`, `cli/src/kept.ts:302`,
  `agent/src/tool-output.ts:280`, `cli/src/workspace-mount.ts:599`. Case
  insensitivity: `projectKey` gives two stores for `C:\Repo` and `c:\repo`;
  confinement `startsWith(root + sep)` fails closed on a case mismatch (safe,
  annoying). NTFS quirks are a secret-path bypass class: a trailing dot/space
  (`.env.`), 8.3 short names (`ENV~1`), alternate data streams (`.env::$DATA`)
  all name the same file but not the same string. Seam: `canonicalPath(p)` =
  `realpathSync.native` + lowercase drive letter (+ case-fold for comparisons
  on win32), used by `projectKey`, confinement and `isSecretPath`'s caller.
  Risk medium (security for the NTFS quirks). M.
- **File permissions / secrets files.** 114 src lines set `0o600/0o700`;
  on Windows `chmod` only toggles read-only, so modes are silently ignored.
  Under `%USERPROFILE%` the inherited ACL is already user + SYSTEM +
  Administrators, which is the honest Windows meaning of 0600. Seam:
  `secureFile` (write private, `assertPrivate`): POSIX = mode; win32 = require
  the path under the profile, optionally verify the ACL (no world/Users ACE).
  The 22 mode-asserting tests become `skipIf(win32)` + a win32 ACL test. Risk
  medium. S–M.
- **Locks and atomic writes (load-bearing, §7 persistence).** `"wx"`
  exclusive create works on Windows (O_EXCL). Unverified on Bun/Windows:
  `process.kill(pid, 0)` as a liveness probe (6 sites, e.g.
  `daemon/src/session-persister.ts:656`, `daemon/src/session-log-store.ts:234`);
  `rename` over a file another handle has open (the segment rewrite) — Windows
  can refuse with EPERM/EBUSY, and antivirus/indexers cause transient failures.
  Seam: a `fsAtomic` helper with a bounded retry on EPERM/EBUSY/EACCES, used by
  the persister/log store. Risk high (a refused rewrite must surface, never
  drop — the §7 "never silently lost" rule). M.
- **Opening things.** `open`/`xdg-open` → `cmd /c start "" <path>` (or
  `explorer.exe`); `browser-link.ts:17` is mac-only already (`:31`). Seam:
  `opener(platform)` (pure). Risk low. S.
- **Keychain → Windows.** `connect-keys.ts` has `keychain | file` and is
  platform-parametrised (`:151`). Windows: `file` works today (ACL'd by the
  profile); DPAPI (`CryptProtectData`, user-bound, no dialog) via `bun:ffi`
  `crypt32` is the upgrade; Credential Manager has a 2.5 KB blob limit and no
  advantage here. Risk low. S.
- **Docker / Podman.** Docker Desktop: `npipe:////./pipe/docker_engine`;
  Podman machine: `\\.\pipe\podman-machine-default`. Seam: the endpoint
  candidates (`podman-endpoint.ts` already takes `platform`, `:25`) + a pipe
  dial in `byte-duplex.ts` (does `Bun.connect({unix})` accept a pipe path?
  **unverified → probe**; fallback: the existing `ssh://` dialer
  `docker/src/ssh-dialer.ts` or `tcp://`). Risk medium. M.
- **Browser native messaging.** The host is a `#!/bin/sh` wrapper
  (`cli/src/browser-install.ts:60`) and a manifest in Chrome's macOS/Linux dir
  (`:39-43`). Windows: the manifest anywhere + registry key
  `HKCU\Software\Google\Chrome\NativeMessagingHosts\<name>` (default value =
  manifest path) and a `.cmd`/`.exe` host; depends on W5 (hub pipe). Risk low.
  S–M.
- **Installer / update / signing.** `scripts/install.sh` has no Windows
  twin; `update` renames the new binary over `process.execPath`
  (`cli/src/update.ts:401`) — Windows refuses to overwrite a running `.exe`
  but allows renaming it aside first (rename-aside, then move in, delete the
  old one next start). Release: add the two `.exe` assets + SHA256SUMS
  (`build.yml` asset list), `install.ps1` (`irm … | iex`), scoop/winget
  manifests. Unsigned binaries trigger SmartScreen "unknown publisher"; an
  Authenticode cert (or Azure Trusted Signing) is a cost/identity decision
  (Q5). Risk medium (first-run trust). M.
- **Ink TUI on Windows Terminal.** We emit `?1049h` alt-screen, `?1000/1002/1006h`
  SGR mouse, `?2004h` paste (`tui/src/terminal.ts:20-22`) and use raw mode
  (`tui/src/run.tsx:169`). Windows Terminal is a VT terminal (ConPTY) and
  supports these; legacy `conhost` is weaker. The OSC background probe
  (`tui/src/terminal-background-probe.ts`) needs a timeout path that already
  exists. Unverified: Bun's `setRawMode` on a Windows console, key sequences
  (Alt, Ctrl+Backspace, Shift+Enter) as Ink parses them, wide glyphs/emoji
  width in the default Cascadia font. Seam: none new — record frames on the
  runner with the existing `ink-testing-library` harness won't catch it (no
  real tty); a manual checklist on Windows Terminal is required. Risk medium.
  S–M.
- **Tests.** 340/1127 files touch POSIX patterns. Porting them all first is
  the wrong order. Seam: one helper `posixOnly = test.skipIf(process.platform === "win32")`
  with a reason, and a **pinned skip count** for the Windows job (like
  `scripts/test/test-gate.test.ts` pins gate behaviour) that may only go
  down. Pure platform modules are tested on macOS/Linux by passing
  `platform: "win32"` — most Windows logic is then covered without a Windows
  host; the runner only proves the thin effect adapters.

### What WSL2 needs (step 1)

By reasoning, little: WSL2 is a real Linux kernel, so the shell, process
groups, signals, unix sockets, modes, locks and the binary
(`tentacle-bun-linux-x64`/`arm64`) are the Linux paths that already run in
pods and CI builds. It "already ran on a friend's Ubuntu-in-WSL" (TODO). The
gaps are host-integration only:

- **Opener:** `xdg-open` is usually absent → detect WSL (`WSL_DISTRO_NAME`
  env, or `/proc/sys/kernel/osrelease` containing `microsoft`) and use
  `wslview` or `explorer.exe` (with `wslpath -w`). S, contained.
- **Clipboard:** no `wl-copy`/`xclip` by default → `clip.exe` /
  `powershell.exe -NoProfile -Command Get-Clipboard` via interop. S, contained.
- **Keep-awake:** `caffeinate` is mac-only; Linux/WSL already logs
  "unavailable" (`cli/src/keep-awake.ts:47`) — fine.
- **Browser:** Chrome runs on the Windows side and cannot exec a WSL host
  directly; a Windows `.cmd` host calling `wsl.exe -e tentacle <host-subcommand>`
  would bridge stdio. Out of scope for "official WSL2"; document as unsupported.
- **Docker:** Docker Desktop's WSL integration exposes `/var/run/docker.sock`
  inside the distro → the Linux default path works. Podman inside WSL works
  natively.
- **`/mnt/c` projects:** DrvFs has no POSIX modes (unless mounted with
  `metadata`), slow I/O and case quirks. Recommend the project live in the
  Linux filesystem (`~/…`); document it.

**Manual WSL2 checklist** (run once on a real Windows 11 + WSL2 Ubuntu, then
record in the promoted doc): install via `install.sh`; `tentacle` local TUI
session (mouse wheel, selection, paste, Shift+Enter, resize) in Windows
Terminal; shell tool incl. a background job + Ctrl+C + quit (no orphan:
`ps -ef`); `/sessions` + `--resume`; `serve` in WSL + `connect` from the Mac
and from the phone (port reachability: WSL2 NAT vs mirrored networking);
`run --image` with Docker Desktop WSL integration and with podman; `run --rm`
then close the Windows Terminal tab (SIGHUP path) → workload removed;
`run --detach` + `attach`; a k8s `run` with a kubeconfig in `~/.kube`; open a
link/file (opener fix); copy/paste (clipboard fix); `update`.

### CI plan

Without CI, Windows re-breaks at every merge (TODO). Today there is no test CI
at all (fact 9), so:

1. **CI-0 (prerequisite, any OS):** a `test` workflow on `ubuntu-latest`
   running `bun run check` on push to `main` and on PRs. This is valuable
   without Windows and is the base the Windows job extends.
2. **CI-1 (W1):** a `windows-latest` job: `bun install --filter '!@tentacle/mobile'`,
   `bun run typecheck`, the platform-layer tests, `bun run compile` →
   `tentacle-bun-windows-x64.exe --version` smoke, and the `probe.ts` facts
   (named pipe listen, signal listeners, realpath.native) as asserted tests.
   Cross-compile `bun-windows-arm64` (build only).
3. **CI-2 (grows per slice):** the full `bun run test` on Windows with the
   pinned skip count; a slice is not done until its tests run green there.
   Windows minutes cost 2× Linux on private repos (owner Q4).

### Owner questions (each with a recommendation)

1. **Order and first native milestone.** Recommend: W0 (WSL2 official) now;
   then the native **"Windows as a client"** milestone — `connect` to a `serve`
   on a Mac/Linux/WSL host plus the local TUI — which needs only W1, W2, W6,
   W10, W11 (no local shell tool, no daemon IPC); the full local agent (W3–W5,
   W7) after it.
2. **Which shell runs the shell tool on native Windows?** Recommend Git Bash
   when found (Git for Windows; keeps POSIX commands and hook scripts), else
   `pwsh`, else `powershell.exe`; the tool description names the actual shell;
   a config override `shell.program`.
   **Owner decision (2026-11-29): Git Bash, as recommended** — Git Bash when found, else `pwsh`, else
   `powershell.exe`; the shell tool's description names the actual shell; config override `shell.program`.
   ONE `shell` tool (no separate PowerShell tool). Applies to W3.
   **Owner (2026-11-29), W11:** `install.ps1` checks for Git for Windows and, when missing, OFFERS
   `winget install Git.Git` (one line, asked, never installed silently) so most users land on Git Bash.
3. **Config dir on Windows.** Recommend keeping `%USERPROFILE%\.config\tentacle`
   (what `config/src/load.ts:570` already does; one doc for all OSes) over
   `%APPDATA%\tentacle`.
4. **CI.** Recommend adding CI-0 (Linux `bun run check`) now, and a
   `windows-latest` job as a hard prerequisite of the first native slice;
   accept the 2× minutes (or run Windows on `main` pushes + nightly only, not
   every PR, if cost matters).
5. **Code signing.** Recommend unsigned for the beta (scoop + winget +
   `install.ps1`, SmartScreen warning documented), Azure Trusted Signing or an
   OV cert before any public Windows release.
6. **arm64.** Recommend shipping `windows-arm64` from the start (the
   cross-compile is proven and free) labelled "untested" until an arm64
   machine runs the manual checklist.

## Implementation

*(empty until promoted — AGENTS §10. The proposal below is the eval's
recommendation, not an approved plan; each slice gets its own §8 plan when
promoted.)*

### Proposed platform layer

One module per concern, pure decision + thin effect adapter, `platform`
injected (default `process.platform`) so every branch is unit-tested on any OS
(AGENTS §7 "logic lives in pure modules"). Location: `packages/core/src/platform/`
(core already hosts `secret-path.ts` and is a leaf dependency) — confirm the
package graph at promotion.

| Module | Pure decision | Effect adapter |
|---|---|---|
| `shell.ts` | `shellArgv(cmd, host)` → argv, shell name | — |
| `process-tree.ts` | which kill strategy | pgid kill / `taskkill /T` + Job Object (ffi) |
| `signals.ts` | listen set per platform, grace rules | — |
| `local-endpoint.ts` | unix path vs `\\.\pipe\…` name, auth mode | pipe security descriptor |
| `paths.ts` | `canonicalPath`, case-fold compare, `startsWithDir` | `realpathSync.native` |
| `secure-file.ts` | private-write policy | chmod / ACL check |
| `fs-atomic.ts` | retry policy for EPERM/EBUSY | rename with retry |
| `opener.ts` | argv for open (darwin/linux/WSL/win32) | — |
| `host-env.ts` | `isWsl`, terminal kind | reads env / `/proc` |
| `secret-store.ts` | keychain / DPAPI / file choice | `security` / crypt32 ffi |

### Proposed slices (dependency order)

| # | Slice | Size | Blast | Depends |
|---|---|---|---|---|
| W0 | WSL2 official: docs, opener + clipboard WSL fixes (`host-env`, `opener`), manual checklist run | S | contained | — |
| W1 | CI: Linux `check` job (CI-0) + Windows job (build, `--version`, typecheck, probe tests) | S | contained | — |
| W2 | Platform core: `paths` (projectKey, comparisons in 4 sites), config dir, opener/clipboard win32, `posixOnly` + pinned skip count | M | cross-module | W1 |
| W3 | Shell tool on Windows: `shell` + `process-tree` (taskkill, Job Object exit net); 5 host spawn sites | M | **load-bearing** | W2 |
| W4 | Signals & lifecycle: `signals`, SIGBREAK/console close, detached delete-on-exit child on win32 | M | **load-bearing** (§7 lifecycle) | W3 |
| W5 | Local IPC: `local-endpoint` named pipes (+ ACL/token) for control + hub sockets; `run --detach` on win32 | M | **load-bearing** | W4 |
| W6 | Secrets & perms: `secure-file`, `secret-store` (file now, DPAPI) | S–M | cross-module | W2 |
| W7 | Persistence fs semantics: `fs-atomic` retry, liveness probe, locks verified on Windows | M | **load-bearing** (§7 persistence) | W2 |
| W8 | Docker/Podman named-pipe endpoints | M | cross-module | W2 |
| W9 | k8s from Windows: kubeconfig path, exec-credential `.exe` plugins, pod-binary download | S | cross-module | W2 |
| W10 | TUI on Windows Terminal: raw mode, keys, mouse, glyphs; manual checklist + fixes | S–M | contained | W1 |
| W11 | Distribution: `.exe` release assets, `install.ps1`, scoop/winget, `update` rename-aside, signing | M | cross-module | W1 |
| W12 | Browser native messaging on Windows (registry + `.cmd` host) | S–M | contained | W5 |

### Probe to run on the Windows runner (W1)

`probe.ts` (pasted in Repro) prints platform/home/tmp, `realpathSync` vs
`.native`, whether `node:net` listens on `\\.\pipe\tentacle-probe`, and
whether SIGINT/SIGTERM/SIGHUP/SIGBREAK listeners install. Extend in W1 with:
`Bun.connect({unix: "\\\\.\\pipe\\…"})`, `process.kill(pid, 0)` on a live and
a dead pid, `rename` over a file held open by a second process, `Bun.spawn`
`detached` surviving the parent, and `bun:ffi` `dlopen("kernel32.dll")`.

## Execution

*(empty until promoted)*

## Review — eval verdict

*— claude-opus-5-5, 2026-11-29*

**Verdict: GO, staged.** Make WSL2 official now (W0, S, contained — it is the
Linux path plus two host-integration fixes); add CI before any native code
(W1; there is no test CI on any OS today); then native Windows in 11 slices,
first as a `connect` client + local TUI (W2, W6, W10, W11), the full local
agent after (W3–W5, W7). Pods/k8s stay Linux and need almost nothing (W9).

**What holds.** The core session path is already portable (TCP WebSocket
`serve`, Worker runtime); the Windows binary cross-compiles for both arches
with the real `buildBinary`; POSIX code is concentrated at the edges (5 shell
spawn sites, 1 process-group module, 3 laptop-side sockets, ~30 permission
files) so the platform layer is a seam, not a rewrite.

**Top 3 blockers.** (1) The shell tool + kill tree: no `/bin/sh`, no process
groups — needs a shell choice (Q2) and a Job-Object exit net. (2) Signals and
the §7 lifecycle: no SIGTERM, SIGHUP gives ~10 s, the delete-on-exit child must
leave the console group. (3) Local IPC security: named pipes are not
owner-only by default; the control socket's 0600 guarantee must be rebuilt
(ACL or token).

**What is NOT verified (and how).** Nothing ran on Windows. Bun-on-Windows API
behaviour (named pipes in `node:net`/`Bun.connect`, `kill(pid,0)`, `rename`
over open files, `detached`, `bun:ffi` to kernel32, `setRawMode`) is unproven
— the Bun docs could not be fetched here; settle each with the W1 runner probe
before planning W3–W8. The Node signal semantics come from a fetched summary,
not verbatim text.

**How the model behaved.** Evidence-first: one inventory script, one empirical
cross-compile (after two wrong build-id attempts), no Windows claim made without
either a citation or a "probe" label. Gap: the inventory regexes are
approximate (e.g. the opener count was noisy and was replaced by the 2 real
sites); counts are an order of magnitude, not exact.

**Repro** (2026-11-29; worktree at `b350c197`; the build probe imported
`buildBinary` from the main checkout because the worktree has no
`node_modules`):

`.tentacle/tmp/windows-support/inventory.ts` — `bun inventory.ts <repo root>`:

```ts
const root = process.argv[2] ?? ".";
const dirs = ["packages", "apps/relay", "apps/apps-host", "scripts"];
const base = ["--glob", "*.ts", "--glob", "*.tsx", "--glob", "!**/node_modules/**", "--glob", "!**/dist/**"];
const noTest = ["--glob", "!**/test/**", "--glob", "!**/*.test.ts", "--glob", "!**/*.test.tsx"];
const onlyTest = ["--glob", "**/test/**"];
function rg(args: string[]): string {
  return Bun.spawnSync(["rg", ...args], { cwd: root }).stdout.toString();
}
function sumCounts(out: string): number {
  return out.split("\n").filter(Boolean).reduce((n, l) => n + Number(l.slice(l.lastIndexOf(":") + 1)), 0);
}
function cnt(label: string, re: string): void {
  const s = sumCounts(rg(["-c", ...base, ...noTest, "-e", re, ...dirs]));
  const f = rg(["-l", ...base, ...noTest, "-e", re, ...dirs]).split("\n").filter(Boolean).length;
  const t = sumCounts(rg(["-c", ...base, ...onlyTest, "-e", re, ...dirs]));
  const tf = rg(["-l", ...base, ...onlyTest, "-e", re, ...dirs]).split("\n").filter(Boolean).length;
  console.log(`${label.padEnd(36)} src=${String(s).padEnd(5)} srcFiles=${String(f).padEnd(4)} test=${String(t).padEnd(5)} testFiles=${tf}`);
}
// groups: [label, regex] — see the Inventory table for the full list, e.g.
// ["bash|sh -c / /bin/sh", '"(ba)?sh",\\s*"-c"|\\[\\s*"(ba)?sh"|/bin/(ba)?sh'],
// ["unix socket", "unix:\\s|\\.sock\\b|socketPath"], ["SIGTERM", "SIGTERM"],
// ["mode 0o6xx/0o7xx / chmod", "0o[0-7]{3}|chmod"], ['"wx" locks', '"wx"|O_EXCL'],
// ["process.kill(pid, 0)", "process\\.kill\\([^,()]+,\\s*0\\)"], …
```

Output (abridged to the table above; full lines):

```
bash|sh -c / /bin/sh                 src=21    srcFiles=15   test=89    testFiles=39
detached spawn / setsid              src=12    srcFiles=8    test=17    testFiles=13
process-group kill (-pid)            src=2     srcFiles=1    test=3     testFiles=2
unix socket (unix:/.sock/socketPath) src=53    srcFiles=14   test=245   testFiles=52
SIGHUP                               src=9     srcFiles=4    test=24    testFiles=11
SIGTERM                              src=47    srcFiles=25   test=95    testFiles=45
SIGINT                               src=29    srcFiles=15   test=52    testFiles=22
mode 0o6xx/0o7xx / chmod             src=114   srcFiles=29   test=318   testFiles=72
"wx" exclusive create (locks)        src=15    srcFiles=9    test=18    testFiles=11
process.kill(pid, 0) liveness        src=6     srcFiles=6    test=10    testFiles=10
docker.sock / podman.sock / unix://  src=27    srcFiles=10   test=148   testFiles=40
process.platform                     src=25    srcFiles=20   test=40    testFiles=30
"win32"                              src=2     srcFiles=1    test=4     testFiles=3
```

Test-file totals: `rg --files -g '*.test.ts' -g '*.test.tsx'` → 1127; files
matching any of `/bin/sh|"sh"|SIGTERM|SIGKILL|SIGHUP|SIGINT|\.sock\b|unix:|0o[67][0-7]{2}|chmod|"/tmp|process\.kill\(|detached`
→ 340; files asserting a mode → 22.

`.tentacle/tmp/windows-support/build-win.ts` — `bun build-win.ts <main checkout> <target>`:

```ts
const [root, target] = [process.argv[2], process.argv[3]];
const { buildBinary } = await import(`${root}/packages/cli/src/pod-binary-build.ts`);
const out = `${import.meta.dir}/out/tentacle-${target}`;
const ok = await buildBinary(out, target, "0000ea100000");
console.log(`buildBinary(${target}) -> ${ok ? "OK" : "FAILED"} ${out}`);
const f = Bun.file(target.includes("windows") ? `${out}.exe` : out);
console.log("exists:", await f.exists(), "size:", (await f.exists()) ? f.size : 0);
```

```
buildBinary(bun-windows-x64) -> OK …/out/tentacle-bun-windows-x64
exists: true size: 115553280
buildBinary(bun-windows-arm64) -> OK …/out/tentacle-bun-windows-arm64
exists: true size: 102424064
```

(A minimal probe compiled the same way reported `bun-windows-x64-v1.4.3` and
`bun-windows-aarch64-v1.4.3` runtimes.)

`.tentacle/tmp/windows-support/probe.ts` — to run on Windows (compiled
`out/probe-win-x64.exe` / `out/probe-win-arm64.exe` exist, unrun):

```ts
import { createServer } from "node:net";
import { homedir, tmpdir } from "node:os";
import { realpathSync } from "node:fs";
console.log(JSON.stringify({ platform: process.platform, arch: process.arch, home: homedir(), tmp: tmpdir() }));
console.log("realpath(cwd):", realpathSync(process.cwd()), "native:", realpathSync.native(process.cwd()));
const pipe = process.platform === "win32" ? "\\\\.\\pipe\\tentacle-probe" : `${tmpdir()}/tentacle-probe.sock`;
const s = createServer(() => {});
s.on("error", (e) => console.log("listen error:", e.message));
s.listen(pipe, () => { console.log("listening on", pipe); s.close(); });
for (const sig of ["SIGINT", "SIGTERM", "SIGHUP", "SIGBREAK"] as const) {
  try { process.on(sig, () => {}); console.log("listener ok:", sig); }
  catch (e) { console.log("listener failed:", sig, (e as Error).message); }
}
```

### Addendum — first run ON Windows (2026-11-29, owner's test PC)

`bun scripts/windows-probe.ts` (from feat/windows-ci) on Windows 11 Home build 26300, AMD64, Bun 1.4.5, over SSH (PowerShell 5.1). Exit 1 (one FAIL):

| Probe | Result |
|---|---|
| realpath (`realpathSync` vs `.native`) | PASS — agree |
| named pipe via `node:net` | PASS — echo over `\\.\pipe\…` |
| named pipe via `Bun.connect` | PASS |
| signal listeners SIGINT / SIGTERM / SIGHUP / SIGBREAK | PASS — install + remove |
| `process.kill(pid, 0)` live / dead | PASS / PASS (`ESRCH`) |
| **rename over a file another process holds open** | **FAIL — `EPERM: operation not permitted`** |
| `detached` + `unref` grandchild survives its parent | PASS |
| `bun:ffi` → `kernel32.dll` `GetCurrentProcessId` | PASS |

Read: W5 (local IPC over named pipes) and the W3/W4 process primitives stand on what Bun provides; the ACL/token question for pipes (W5) is still open — the probe proves the pipe works, not who may dial it. **The one real gap is W7**: an atomic `rename` over an open file fails with `EPERM` on Windows, which is exactly the persistence path (session-log segment rewrite, sidecar write, `update` rename-aside while a reader holds the file). W7 must design a retry/backoff + share-mode strategy (or write-then-swap with readers that reopen), not assume POSIX rename semantics. Signal listeners installing ≠ signals being delivered: delivery (Ctrl+C, console close, `taskkill`) is still a W4 manual check.

### Addendum — the test suite run natively on Windows (2026-11-29)

Same PC, `main` 07d6631a cloned from a bundle (`core.autocrlf=false`), `bun install --filter '!@tentacle/mobile'`, run SERIALLY one `bun test <file>` per file (120 s timeout; the parallel runner is too heavy for 2 cores), 1498 s. **15,447 pass · 366 fail · 6 skip, in 113 of 1136 files**; no file timed out or crashed. Classes from a regex over each failure's error text (heuristic):

| Class | Failing tests |
|---|---|
| paths / drive letters / separators (catch-all) | ~146 |
| `/bin/sh` / `sh -c` spawn | 96 |
| file modes (expect 0o600=384, Windows reports 0o666=438) | 44 |
| other POSIX binaries (`sleep`, `pkill`, `mkfifo`) | 32 |
| signals / process groups | 12 |
| unix sockets | 8 |
| timeouts (slow box) | 7 |
| symlinks | 5 |
| case-insensitive FS | 4 |
| rename over an open file → EPERM (W7) | 4 |
| line endings | 1 |
| unclassified | 3 |

5 files under `apps/mobile` fail with `Cannot find module '@tentacle/core'` — most likely the filtered install, not Windows (unverified on macOS). The 6 skips were not matched against the 3 opt-in baseline skips. Read: ~97.7 % of the suite already passes natively; W2's first moves are a shell seam (`shellArgv`) + a `posixOnly` marker for tests that spawn `sh`/`sleep`/`pkill`, the `paths` module, and win32-aware mode assertions with a pinned skip count.

### Addendum — native recount after W2 (2026-11-29 evening)

Same PC and method (serial, one `bun test <file>` per file, 120 s timeout), a clean clone of `main` d251b1c8 (W2 = 14706d52 included), runner `run-suite.ps1` (orchestrator tmp, not committed). This run listed every `*.test.ts(x)` tracked file (1517); the first run had 1136, so the comparison is over the **1136 files both runs have**:

| | pass | fail |
|---|---|---|
| before W2 (07d6631a) | 15,447 | 366 |
| after W2 (d251b1c8) | 15,506 | **321** (−45, −12 %) |

Biggest drops: `scripts/test/install` −14, `cli/kept-cmd` −9, `tui/os-open` −8, `cli/pod-install-dir` −6, `config/load` −3. New fails on the same files: `cli/engine-runtime` +3, `cli/tool-output-wiring` +1 (not yet triaged: a W2 side effect, a later commit, or the slow box). The 381 files only in the new list add 216 fails — **all `apps/mobile`** (193 load errors from the filtered install + 23 real test fails; corrected by the triage below: `tools/search`, `cli/main`, `scripts/release` are in the common set and failed before W2 too). Total over all 1517 files: **18,173 pass · 537 fail · 37 skip, 0 timeouts, 1343 s**. Read: W2 moved the needle less than the class table promised (~146 path fails expected) — the remaining path-class fails need a per-file triage before W10/W6 plans rely on "paths are done".

### Addendum — triage of the 537 native fails (2026-11-30, night)

Every fail classified by root cause from its own error output (Sonnet agent; full report with file:line evidence: `.tentacle/tmp/windows-recount/TRIAGE.md`, scripts `windows-triage-scripts/`, gitignored). Counts sum to 537.

| Owner of the fix | Fails | What |
|---|---:|---|
| runner (not Windows) | 197 | `apps/mobile` deps missing after `--filter '!@tentacle/mobile'` (the recount runner did not exclude mobile) |
| TEST-ONLY | 130 | POSIX mode asserts 39, path literals in tests 37, POSIX binaries spawned by tests 31, other POSIX 14, `URL.pathname` as a path 6, stale W2 expectation 3 |
| W3 (shell) | 108 | `/bin/sh` ENOENT 107 (`tools/search` 37, `exec/process-tree` 15, …), confinement case 1 |
| W8 | 36 | container workspace-mount gate is POSIX-only (`cli/src/workspace-mount.ts:599,672`, 34 — a SECURITY gate, not in W8's pipe-only row) + docker dial errors 2 |
| W2 leftovers | 32 | `scripts/release.ts:101-107` glob keys 19, basename `split("/")` in `tools/src/builtins.ts:113` + `image-file.ts:52` 10, WS close code 1006 on Bun/win32 3 (`client/src/ws-channel.ts:206-233`: a bad token reads as transient) |
| W7 / W4 / W5 / W6 / W9 / W11 / W12 / W10 | 8 / 5 / 5 / 3 / 3 / 3 / 2 / 1 | as the slice table; W6's 3 = `agent/src/tool-output.ts:107` POSIX-mode check → spills land in the project on win32 |
| flaky 2 · unclassified 2 | 4 | `agent/resume`, `cli/diagram-wiring`; `cli/packages-cmd` N2, `daemon/ws-server` backpressure |

**Why W2 removed only 45:** (i) the first table's "~146 paths" was a catch-all regex (any `C:\` stack trace); of those 146, 14 no longer fail, 88 are really path-shaped but mostly out of W2's scope (mount gate D2, test literals D8, kubeconfig W9; `release`/basename/`.pathname` were in no plan), 44 are not paths; (ii) W2 applied few of the planned `posixOnly` markers (57 planned). **The 4 regressions are W2's, deterministic:** `cli/engine-runtime` +3 = a stale test expectation after `tildePath` shortens on win32; `cli/tool-output-wiring` +1 = W2 made `lies()` correct and so exposed the W6 mode-check bug (spills now refused on win32). **Side finding:** `scripts/test-env-guard.ts:61` sets only `HOME`; `os.homedir()` on win32 reads `USERPROFILE`, so tests see the real profile on Windows.

**Recommended order (upper-bound reductions from 537):** runner excludes mobile (−220 → 317) · `windows-test-hygiene` (markers, literals, `.pathname`, stale; −107 → 210) · `windows-paths-2` (basename, `release.ts`; −29) · WS close code (−3; before any "Windows as a client" claim) · W3 (≤ −108) · W8 incl. the mount gate (re-size as load-bearing) · W7 · W4 · W5 · W6 (small, can move up) · W9/W11/W12/W10. Owner decides the order.

### Addendum — native recount after windows-test-hygiene (2026-11-30)

Same serial native runner, now excluding `apps/mobile` (the earlier filter was a no-op), on main b1b29259: **1146 files · 15,693 pass · 220 fail · 70 skip · 0 timeouts** (1320 s), down from 537 fails. Top remaining files: `tools/search` 37 + `exec/process-tree` 15 + `exec/host-execution` 10 (W3, `/bin/sh`), `cli/main` 25, `scripts/release` 19 (W2 leftovers), `cli/workspace-io` 9, `tools/fs-read-image` 7. Next per the triage order: `windows-paths-2` (basename, `release.ts`) · WS close code · W3.

**Addendum 30/11 16:30 — native recount after `windows-paths-2` (main 2eaa7a90).** Same runner (mobile excluded): **1162 files · 15,844 pass · 291 fail · 70 skip · 0 timeouts** (1332 s). The rise from 220 is a test artifact: 96 fails are in `packages/tui`, where since `windows-tui-keys` the glyphs are ASCII on win32 outside Windows Terminal while the tests assert Unicode; re-run with `WT_SESSION` set, the TUI files give 3368 pass / 5 fail. Net of that, ≈ 200 fails vs 220: `scripts/release` (19) and `tools/fs-read-image` (7) are gone. By package: cli 90 · tui 96 (→ 5) · tools 43 · exec 33 · config 7 · scripts 5 · daemon/client/agent 4 each · docker 3 · k8s/core 1. Follow-up: `fix/windows-tui-test-glyphs` (TODO).

*— claude-opus-5-5, 2026-11-30*

**Addendum 30/11 22:45 — native recount after W3 `windows-shell` (main 954a1e6c, with the TUI glyph fix).** Same runner: **1187 files · 16,369 pass · 117 fail · 92 skip · 0 timeouts** (1320 s), down from ≈ 200 net (291 raw) before W3: tools 43 → 4, exec 33 → 8, tui 96 → 2. Left by package: cli 82 (main 24, desktop-cmd 11 — macOS-only desktop helper tests not gated on win32, workspace-io 9, run-state 3, serve-hooks-trust 3, desktop-link 3, …), exec 8 (process-group 7), scripts 5, tools/daemon/client/agent 4 each, tui 2. Next: W4 `windows-signals` (queued after RA5); the desktop tests need a win32 gate (D5 is the Windows helper).

*— claude-opus-5-5, 2026-11-30*
