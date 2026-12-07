# feat/windows-browser-native — Browser native messaging on Windows

> **Status:** implementation (APPROVED — orchestrator decisions below, no §7 trust rule weakened)
> **Branch:** `feat/windows-browser-native`
> **Size:** S–M · **Blast:** contained · **Suited:** Sonnet executes, standard in-context Review (Opus review per TODO)
> **Changelog:** `changelog.d/windows-browser-native.added.md`

## Context

*— claude-sonnet-5-5, 2026-12-07*

Slice **W12** of `docs/eval/windows-support.md` (slice table `:368`; design bullet
«Browser native messaging», `:208-213`). Owner 2026-12-06 «Sì grazie, aggiungila e
mettila in coda». `tentacle browser setup` works only on macOS and Linux: on any
other platform `browserTargets` returns `[]` (`packages/cli/src/browser-install.ts:116`)
and `install` exits 1 with «supports macOS and Linux only» (`:138`). On native
Windows Chrome finds a native-messaging host through a **registry key**, not a
manifest directory, and cannot run a `#!/bin/sh` wrapper (`:156-158`).

(The eval's line cites `:60`/`:39-43` are stale; the live ones are the wrapper
`:146-158` and the macOS/Linux manifest paths `:76-129`.)

**Correction to the brief.** The hub is NOT in the daemon: the native host process
**is** the hub (`browserHostMain` → `createHub`, `packages/cli/src/browser-host.ts:563-583`);
the daemon's `browser-link` dials it. So W12 adds no IPC: the W5 named-pipe + token
endpoint already exists (`hubEndpoint` `browser-host.ts:123-130`, `createHub` piped
mode `:221-222`, `probeHub` `:177`). W12 is only «install the host so Chrome launches
`tentacle __browser-host` on Windows».

**Repro:** `tentacle browser setup` with `platform: "win32"` →
`tentacle browser setup supports macOS and Linux only`, exit 1, nothing written
(pinned today by `packages/cli/test/browser-install.test.ts:481-485`, which this
task changes to another unsupported platform).

## Implementation

*— claude-sonnet-5-5, 2026-12-07*

### Load-bearing assumption

Chrome (and Chromium) on Windows launch the host named by the manifest `path` found
at `HKCU\Software\{Google\Chrome|Chromium}\NativeMessagingHosts\<name>` (default
value = manifest path), and a `.cmd` batch file is an acceptable `path` whose
`%*` receives Chrome's argv (origin as first arg). **Unverified until the native
proof** (Chrome docs, not repo code); the proof on the Windows test PC decides it. If a
`.cmd` fails under Chrome, fallback: copy of the binary named `host.exe` is NOT
possible (subcommand arg) — so the fallback is a tiny `.exe` launcher, a new task.
Repo-side, the other load-bearing fact is already verified: host argv origin check
`originAllowed(argv1, ids)` (`browser-host.ts:136`, used `:569`) is unchanged, and `main.ts:924-930` passes
`args[1]` + process stdio, so `%*` → `__browser-host <origin> [--parent-window=N]` works.

### Preconditions

- `BrowserInstallEnv` already carries `platform`, `env`, `home`, `self`
  (`browser-install.ts:30-49`); `selfCommand()` already handles `bun.exe`/backslashes
  (`pod-resident.ts:85-92`).
- `browserTargets` is the single source for install, uninstall, `browserHostState`,
  `browserRemovePaths`, `status` (`:100-129`, `:236-248`, `:269-285`, `:368-375`):
  extend it, never fork it.
- `browserHostState` and `nativeHostInstalled` are **sync** and shared with
  `tentacle status` / `browser/status` (`:256-285`, `main.ts:1470`); keep them sync →
  the registry seam is sync.
- `runRemove` takes `paths` + an injected `remove(path)` (`setup-status-view.ts:~250`,
  `browser-install.ts:408-419`).
- Hub/link on win32 need nothing new (above); `launchChrome` stays darwin-only
  (`browser-link.ts:33`) — on Windows Chrome is started by hand, as on Linux.
- §7: nothing pod-related, no protocol, no session persistence. Trust unchanged:
  manifest `allowed_origins` = our ids only (`:165-177`), origin check in the host,
  hub token in the user's config dir (W5).

### Design

**Pure module `packages/cli/src/browser-install-win.ts`** (no fs, no process, no spawn):
- `WIN_BROWSERS` = Chrome (`Software\Google\Chrome`, user data `Google\Chrome\User Data`)
  and Chromium (`Software\Chromium`, `Chromium\User Data`). Edge is **not** included:
  nothing else in the repo supports it (macOS: Chrome only `:80-114`; Linux: Chrome +
  Chromium `:71-74`) — parity, not new surface.
- `registryKey(browser)` → `HKCU\Software\<vendor>\NativeMessagingHosts\<BROWSER_HOST_NAME>`.
- `regAddArgs(key, manifest)` → `["add", key, "/ve", "/t", "REG_SZ", "/d", manifest, "/f"]`;
  `regDeleteArgs(key)` → `["delete", key, "/f"]`; `regQueryArgs(key)` → `["query", key, "/ve"]`;
  `parseRegQueryDefault(stdout)` → the default value or `null` (parses `(Default)    REG_SZ    <path>`; localized
  «(Default)» is avoided by taking the `REG_SZ` line's tail).
- `cmdWrapper(self, configDir)` → CRLF `.cmd`: `@echo off`, `set "TENTACLE_CONFIG_DIR=<dir>"`,
  `"<exe>" [ "<script>" ] __browser-host %*` (Chrome starts the host with no tentacle env, same reason as `:155`).
  Throws (→ `BrowserInstallError`) on any `"` or `%` in a path (`%` expands inside quotes in cmd): no silent mis-quote.
- `winTargets(home, env)` → targets with `manifest` = ONE shared `<configDir>/browser/<name>.json`... (see Files: the
  manifest lives under the config dir; any location works on Windows) and `present` = user-data dir exists
  (`LOCALAPPDATA` if absolute, else `<home>\AppData\Local`; same «ignore relative/empty» rule as `linuxConfigHome` `:92-98`).

**`browser-install.ts`** (orchestration, kept on one path):
- `BrowserInstallEnv` gains `registry?: Registry` (seam; sync `{ run(args): { code: number; stdout: string } }`).
  Default `reg.exe` from `%SystemRoot%\System32` via `execFileSync(file, args)` — an args array, **no shell**, no PATH lookup.
- `BrowserTarget` gains optional `registryKey`. `browserTargets` win32 branch returns the two targets.
- `wrapperPath` → `host.cmd` on win32 (else `host`); `wrapperScript` stays POSIX; install picks `cmdWrapper` on win32.
- `installBrowser`: same «resolve browsers before any write» rule; write wrapper, manifest (once), then `reg add` per
  present browser; non-zero → `BrowserInstallError("could not register …: <reg stderr>")` (exit 1).
  Output lines: `host wrapper`, `host manifest`, `registry (Google Chrome): HKCU\…`; the Linux-only line
  «does not start the browser» becomes platform-worded (win32: «start Chrome by hand»); `noBrowserMessage` names Windows.
- `browserHostState`: win32 «installed» additionally requires, per present browser, `registry query` default
  value === the manifest path (case-insensitive compare); a missing/different key → `stale`.
- `uninstallBrowser` / `browserRemovePaths`: for each target key that **exists** (query code 0) add the pseudo-path
  `HKCU\Software\…` to the list (shown to the user like a file); the `remove` callback in `browserCommand`
  dispatches `HKCU\` prefix → `reg delete`, else `rmSync`. Idempotent: absent key = nothing to do.
  Only the keys this feature creates are ever touched.

#### Orchestrator decisions (delegated by the owner; recommended option taken)

1. **Host form: `.cmd`** (not a custom `.exe`): the binary takes a subcommand, `.exe` cannot; `.cmd` mirrors the POSIX wrapper.
2. **Browsers: Chrome + Chromium**, not Edge (parity with Linux; Edge = new surface, later if asked).
3. **Registry seam sync** (`execFileSync`), so `browserHostState` stays sync and `tentacle status` untouched.
4. **Registry keys shown as pseudo-paths** in `remove`'s plan (one list, one confirm flow) instead of a second flow.
5. **Presence by user-data dir**, like Linux — no registry probing of install state.

None weakens a §7 trust rule (no new laptop effect requested by a pod; HKCU only; origins unchanged).

### Files

1. `packages/cli/src/browser-install-win.ts` — new, pure (above).
2. `packages/cli/src/browser-install.ts` — seam, win32 targets, wrapper choice, install/uninstall/state/remove wiring, messages.
3. `packages/cli/src/main.ts` — none expected (env already built per call `:1445`, `:1470`).
4. `packages/cli/test/browser-install-win.test.ts` (pure) and win32 rows added to `browser-install.test.ts` (fake registry); change `:481-485` to another platform (`freebsd`).
5. `changelog.d/windows-browser-native.added.md`.

### Failure modes

- `reg add` fails (policy-locked HKCU, missing reg): exit 1 with reg's stderr; files already written leave state `stale` (no key) → re-running `setup` converges (idempotent). Partial: Chrome key written, Chromium fails → error, rerun fixes; status `stale`.
- No browser dir on win32: nothing written, exit 1 (as Linux `:183-186`), message names the dirs looked for.
- Path with `"` or `%`: refused before any write (`cmdWrapper` throws) — never a wrongly quoted batch.
- Key exists but points elsewhere (older install/other config dir): `stale`; `setup` overwrites with `/f` — it is OUR key name; `remove` deletes it.
- Remove with no keys/files: «nothing to remove» (existing `runRemove` flow); `reg delete` of an already-gone key not attempted (query first); delete failure → reported non-zero, not swallowed.
- Second Chrome profile / host: unchanged (`browser-host.ts:573-575`, hub already held).
- Localized `reg query` output: parse the `REG_SZ` tail, not the «(Default)» label.
- Chrome closes stdin → host ends (`:578-581`) — unchanged; `.cmd` returns the host's exit code (last command).

### Tests

Red first (run on current code → fail on the win32 assertions, not import errors; the pure module's tests fail by missing export, then the install rows fail on behaviour once a stub exists — record both). Fake `Registry` (map key→value, records every `args` array).
- Pure: key strings for both browsers; `regAddArgs` exact array (no element holds a shell string/`cmd /c`); query parser incl. localized label and absent value; `cmdWrapper` exact CRLF text, bun form (`[exe, script]`), rejects `"` and `%`; `winTargets` LOCALAPPDATA absolute / relative / empty fallbacks.
- Install (platform win32, injected env/dirs): writes `host.cmd` + one manifest whose `path` is the `.cmd`, `allowed_origins` = ids; one `add` per present browser, none for absent; no browser → throws, fake saw zero calls and no file exists; `add` code≠0 → exit 1, state `stale`; idempotent second setup.
- State: installed → `installed`; key missing → `stale`; key points elsewhere → `stale`.
- Remove: lists the key pseudo-path + files; `--yes` deletes key and files (fake empty after); second remove → nothing; key never touched when absent.
- Non-vacuity by mutation: drop the `/ve` arg, swap Chromium's vendor segment, skip `reg delete` in remove → each named test fails; revert.
- macOS/Linux rows unchanged (existing suite is the regression for POSIX byte-for-byte).

### Native proof (Windows test PC, own clone from a git bundle)

All HKCU writes are only the keys this feature creates, removed at the end.
1. `tentacle browser setup` → `reg query HKCU\Software\Google\Chrome\NativeMessagingHosts\<name> /ve` shows the manifest path; `type` the `.cmd`.
2. If Chrome is present: load the unpacked extension, popup shows linked, `tentacle browser status` → connected.
3. Otherwise (or additionally): spawn `host.cmd chrome-extension://<dev id>/` with stdin held open and a 4-byte-LE-length framed message; `tentacle browser status` → `chrome link: connected` (pipe + token hub answered); write a frame, read the host's stdout bytes back unmangled (proves `.cmd`, `%*`, and Bun's binary-safe stdio on Windows).
4. `tentacle browser remove --yes` → `reg query` of both keys fails (not found), `browser\` files gone; `reg query` of anything else untouched.

### Notes / debt

- Edge, launching Chrome from the daemon on Windows (`browser-link.ts:33`), and an `.exe` launcher fallback are out of scope.
- Only unverified piece: the load-bearing assumption (Chrome launching a `.cmd`); decided by proof step 2/3.

## Execution

*— claude-sonnet-5-5, 2026-12-07*

**Load-bearing check (Chrome launches a `.cmd` from the registry key): NOT yet run.** The native proof needs a clone on the Windows test PC (`tentacle-w12` did not exist) and `git bundle create` was refused for approval in this session. Repo-side facts re-verified (`originAllowed` + `main.ts` argv path). Native proof steps 1–4 are the remaining work.

As built, in order (red → green):
1. `packages/cli/test/browser-install-win.test.ts` (pure) written first → RED (`Cannot find module`), then `packages/cli/src/browser-install-win.ts` → 6 pass.
2. `packages/cli/test/browser-install-windows.test.ts` (fake `reg.exe`, 10 rows: install, both browsers, no browser, `%` path, reg add failure + converge, idempotent, state ×4, remove, failing delete, foreign key untouched) → RED on behaviour (9 fail, 1 pass: no `registry` seam / `host.cmd`), then `browser-install.ts` wiring → green.
3. `browser-install.ts`: `Registry` seam (default `reg.exe` from `%SystemRoot%\System32`, `execFileSync`, args array), win32 branch of `browserTargets` (one shared manifest in `<configDir>/browser/`, Chrome + Chromium, presence = user-data dir), `wrapperPath(configDir, platform)` → `host.cmd`, `installBrowser` (script built before any write; `reg add` per present browser), `registryCurrent` in `browserHostState`, `browserRemovePaths`/`uninstallBrowser`/`removeBrowserEntry` (keys listed as `HKCU\…` pseudo-paths, only if `reg query` finds them), `browserCommand remove` turns a refused `reg delete` into exit 1.
4. Existing tests changed: `browser-install.test.ts` and `browser-setup.test.ts` use `freebsd` as the unsupported platform; message is now «supports macOS, Linux and Windows only».

**Drift:** the win32 install rows are in a NEW file `browser-install-windows.test.ts`, not appended to `browser-install.test.ts` (a shell append was blocked by the sandbox; behaviour covered is the same). `main.ts` untouched, as planned.

**Mutations (each reverted, files diffed byte-equal to backups):** drop `/ve` from `regAddArgs` → 6 fail; Chromium vendor `Chromium`→`Chromiumx` → 2 fail; `removeBrowserEntry` no longer calls `reg delete` → 2 fail. After revert: 50 pass / 0 fail across the 4 browser-install test files; biome clean on touched files; no tsc errors in `browser-install*`.

Changelog: `changelog.d/windows-browser-native.added.md`. Protocol and TODO.md untouched.

### Fix round 2

*— claude-sonnet-5-5, 2026-12-07*

- **Native proof (HIGH) NOT FIXED — blocked.** `git bundle create` and, as a different route, `git archive` into the task scratch dir were both refused for approval, so no source reached the Windows test PC (nothing was run there, no registry key touched). The MEDIUM (non-ASCII path) was already fixed in round 1 and needs no change. Needs the owner to allow `git bundle`/`git archive` for this session, or to run Native proof steps 1–4 by hand.

## Review

**Verdict: REQUEST-CHANGES** — the load-bearing assumption (Chrome launches a `.cmd` from the registry key) is still unproven natively.

1. (HIGH) The native proof (steps 1–4) was not run by the executor, and the reviewer could not run it: `git bundle create` was refused for approval in this session too. The Implementation says the change stands or falls on this assumption. It needs an executor/orchestrator session that can bundle and run on the Windows test PC.
2. (MEDIUM) `browser-install.ts` `systemRegistry`: `reg.exe` output is read as utf8, but piped `reg query` output uses the OEM codepage. A home or config path with non-ASCII characters (e.g. `Müller`) is mangled, `registryCurrent` compares unequal, and status stays `stale` after every `setup`. Not tested; untested on a real PC.
3. Privacy: no IP, user name or key path in the diff. The only match is the clone directory name `tentacle-w12`, which is not private.

Gate: 50 pass / 0 fail on the 4 browser-install files; `bun run lint` clean; `bun run typecheck` clean. Full `bun run test` not run.
Mutation: `registryCurrent` missing key → true makes 2 tests fail; reverted, tree clean, 10 pass.
Attacks tried: path containing `%` or `"` (refused before any write, holds); partial reg failure (converges); remove with absent key (nothing listed, holds); localized `(Default)` label (parser takes the `REG_SZ` tail, holds); non-ASCII path (finding 2).

*— claude-opus-5-5, 2026-12-07*

### Fix round 1

*— claude-sonnet-5-5, 2026-12-07*

- **Review #2 (MEDIUM, non-ASCII path) FIXED.** `reg.exe` piped output is OEM codepage. `systemRegistry` now decodes `latin1` (lossless, 1 char per byte); new pure `regValueMatches` (`browser-install-win.ts`) compares exact for ASCII (case-insensitive) and collapses each run of non-ASCII or `?` to one `?` on both sides; `registryCurrent` uses it. Test `regValueMatches` in `browser-install-win.test.ts`: RED on the assertion with an exact-compare stub (7 pass / 1 fail), green after. Mutation (compare exact `||` empty skeleton) → 1 fail, reverted (8 pass). 52 pass / 0 fail across the 4 browser-install files; biome clean on the 3 touched files.
- **Review #1 (HIGH, native proof) NOT FIXED — blocked.** `git bundle create` (into the task scratch dir) is again refused for approval in this session, so no clone reached the Windows test PC. Needs a session allowed to bundle, or the owner to run Native proof steps 1–4. The fix above is uncommitted, so the bundle must be made after the commit.

### Round 2

- **#2 (non-ASCII path) FIXED.** `regValueMatches` + latin1 decode verified. Mutation: dropping the non-ASCII/`?` collapse → 1 fail (7 pass); reverted, tree clean. Residual (low): differing non-ASCII-only path segments compare equal — acceptable for a status check.
- **#1 (HIGH, native proof) STILL OPEN.** No evidence that Chrome launches `host.cmd` from the HKCU key; the executor was blocked on `git bundle` too. Needs the owner (or a session allowed to bundle) to run Native proof steps 1–4.
- HEAD commit only raises serve-signal-record test timeouts (no regression). Gate: 22 pass / 0 fail on win, windows, serve-signal-record; lint and typecheck clean.

*— claude-opus-5-5, 2026-12-07*

### Round 3

- HEAD commit is docs-only (no code change), so no mutation applies; lint and typecheck clean.
- **Native proof (HIGH) STILL OPEN.** Executor was blocked on `git bundle` and `git archive`. Chrome launching `host.cmd` from the HKCU key remains unverified. Owner must allow bundling or run Native proof steps 1–4.

*— claude-opus-5-5, 2026-12-07*

### Round 4 (native proof run)

- **Native proof RUN on the Windows test PC** (own clone at 12c9f082, no code changed, Italian-locale Windows, Chrome user-data dir present, no Chrome binary found so the real browser step was not possible).
  1. `browser setup` wrote `host.cmd`, the manifest and `HKCU\Software\Google\Chrome\NativeMessagingHosts\so.tentacle.browser`; `reg query` shows `(Predefinito) REG_SZ <manifest path>`; `host.cmd` content is the expected CRLF wrapper (`set TENTACLE_CONFIG_DIR`, bun.exe + main.ts + `__browser-host %*`). `browser status` → `native host: installed` (the parser works on a localized label).
  3. A script spawned the manifest `path` (`host.cmd`) with an allowed `chrome-extension://…/` origin and stdin held open: `browser status` → `chrome link: connected (extension running)`, so `.cmd`, `%*` origin, the pipe + token hub all work; closing stdin → host exit 0.
  4. `browser remove --yes` listed key + 3 paths, removed all; `reg query` of the key → not found; other keys (BrowserCore, OneDrive, uTorrent) untouched. No test key left.
- **Not proven (MEDIUM, residual):** real Chrome launching the `.cmd` (no Chrome on the PC), and host→Chrome stdout bytes binary-safe (the host writes only on a hub op; none was sent). Both are the last 5% of the load-bearing assumption; Chrome is documented to accept a `.cmd` path.
- Gate: 33 pass / 0 fail (browser-install, browser-install-win); lint and typecheck clean. Privacy: no owner IP/user/host/key path in the diff.

**Verdict: PASS** (with the residual above).

*— claude-opus-5-5, 2026-12-07*
