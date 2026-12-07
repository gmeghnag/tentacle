# fix/windows-native-fails — the native-Windows suite fails, per file, fixed or honestly gated

> **Status:** implementation (APPROVED)
> **Branch:** `fix/windows-native-fails`
> Type: fix · Size: L · Blast: load-bearing · Suited: Opus executes S1–S3 (persistence / process liveness / confinement); Sonnet may execute S4–S7; mandatory fresh-context Opus Review
> **Changelog:** `changelog.d/windows-native-fails.fixed.md` (written by the executor: one bullet — on Windows, unreadable secret records are left untouched, a pasted `C:\…` path becomes an attachment, `package install` keeps directory links, detached runs see their other terminals, built-in skills survive two starts at once, a writable dir is accepted in any case spelling)

## Context

*— claude-opus-5-5, 2026-12-06*

The owner (2026-12-05): «Anche i 22 test che falliscono lavoriamoci per fixare». The 22 were the
native-Windows fails left after `fix/windows-test-triage-2` (its Review, «the same families», never
listed per file), counted on the earlier Windows test PC, which is no longer available. Since then
`feat/windows-secrets` (DPAPI) merged. This task recounts on the current Windows test PC, lists every
fail per file (the red baseline), gives each a one-sentence root cause, and plans: a real Windows
product bug → fixed with a red test shown failing first; a truly OS-only row → skipped with its TRUE
`posixOnly` reason (never to make a number green); an environment row → named as such.

### The baseline (STEP 1) — current Windows test PC, branch at `479514e1` (= `main`)

Full SERIAL suite, `bun test`, no arguments, one detached run (scheduled task), PC idle, full
`bun install --frozen-lockfile` (mobile included — the first attempt with `--filter '!@tentacle/mobile'`
was discarded: `apps/mobile` imports fail without it, which is not what the 22 were counted on):

| | earlier PC (triage-2 round 7) | **current PC, this branch** |
|---|---|---|
| pass | 24396 | **24965** |
| skip | 158 | **159** |
| fail | 22 | **50** |
| errors («between tests») | 3 | **3** (desktop-link ×2, desktop-actions-e2e ×1 — the same three) |
| tests / files | 24576 / 1684 | **25174 / 1725** (main grew since 04/12) |
| wall | 1021.83 s | **1199.67 s** |

**Why 22 → 50 — every family that appears or disappears:**
- **+19 — NEW: the DPAPI family** (`feat/windows-secrets`, merged after the 22 were counted; files
  `device-store` 2, `live-store` 3, `push-store` 3, `serve-devices` 4, `serve-relay` 4,
  `serve-persistence` 2, `pair-offline` 1). Two shapes: 10 rows are a PRODUCT bug (a plain record this
  build cannot use is sealed on read, so «left byte-for-byte» fails); 9 rows are test-side (the test
  reads a now-sealed file as JSON, or compares the bytes of a usable plain file the daemon legitimately
  migrated).
- **+3 — NEW: `pq-noble-guard`** (test added since 04/12): `Bun.Glob.scanSync` answers `\` on win32.
- **+2 — NEW: `app-config`, `clock-wiring`**: environment — this clone has `core.symlinks=false`
  (Git for Windows default), so the repo's git symlinks (mode `120000`, e.g.
  `apps/mobile/native-tests/PushCoreTests/Sources/ClockCore`) are checked out as plain files. The
  earlier PC's clone had symlinks on.
- **+2 — `read-highlight`**: green alone (29/0), red only inside the serial run → a colour-level leak
  from an earlier file in the shared process (test isolation, not product).
- **+3 — load rows green alone** on the idle PC: `diagram-wiring` 3/0, `engine-docker` 43/0,
  `pdf-worker-entry` 4/0 (the same three triage-2 round 5 measured as load flakes).
- **+1 — `pair`** «late 'y'»: red alone too (33/1); a 50 ms window (timing, see S6).
- **+1 — `desktop-actions-e2e`** row 1 («helper did not answer» at 1.5 s, green alone): the probe
  timeout of the test harness under load.
- **−3 — `tls-trust` 2, `ws-factory` 1 are GREEN here.** Not investigated (green needs no work); the
  likely reason is the Bun 1.4.5 upgrade-failure normalisation that reads the `error` event's message
  (`packages/client/src/ws-channel.ts:250-276`), merged with `fix/deps-cve-0512` after the 22 were counted.
- **W6's 3 tool-output fails are gone — confirmed**: `tool-output`, `tool-output-round2`,
  `tool-output-wiring` are not in the list.
- **The other 19 are the old families, unchanged**: `run-state` 3, `engine-keep` 1, `discovery` 1,
  `packages-cmd` 1, `skills-builtin` 1, `attach-connect` 1, `confinement` 1, `pod-binary-build` 2,
  `byte-duplex` 1, `heic-convert` 1, `e2e-desktop` 1, `ws-server` 1, `desktop-link` 2,
  `desktop-actions-e2e` 1 (`not_armed`), `main` 1. Arithmetic: 22 − 3 + 19 + 3 + 2 + 2 + 3 + 1 + 1 = 50.

**The 50 rows** (failure line = the assertion that fired; temp paths shown as `<tmp>`):

| # | file | test | failure line → observed | root cause (one sentence) | class → slice |
|---|---|---|---|---|---|
| 1–3 | `packages/cli/test/run-state.test.ts` | H12 presence; D10 presence by session; `laptopProc` reads this process | `:274` presence not swept / `:290` one attacher missing / `:412` `first?.start` undefined | `laptopProc` has no win32 source: it reads `/proc`, else spawns `ps`, so every pid reads «gone» (`run-state.ts:398-404`, `:390-396`) | **product → S2** |
| 4 | `packages/cli/test/engine-keep.test.ts` | H16 armSharedExitNet, a real child as «the other TUI» | 5 s timeout | same as 1–3: the other TUI's liveness comes from `laptopProc` | **product → S2** |
| 5 | `packages/cli/test/discovery.test.ts` | F3 reused pid's record deleted, not on the waking poll | `:697` record still exists | likely the same: the sweep proves a stranger by its start time, which win32 cannot read — S2 verifies first | **product (likely) → S2** |
| 6–15 | `packages/daemon/test/device-store.test.ts` (garbled), `live-store.test.ts` (unknown v; malformed), `push-store.test.ts` ×3, `packages/cli/test/serve-devices.test.ts` (F26 ×2), `serve-relay.test.ts` (unknown v), `pair-offline.test.ts` (unknown v) | «… refused / skipped and left byte-for-byte» | e.g. device-store `:202`: `- "{not json"` / `+ "tentacle-dpapi:1:AQAAANCM…"` | `readSecretFile` migrates EVERY plain win32 file to a sealed one before the store has validated it (`packages/exec/src/secret-file.ts:92-107`), so a garbled or newer-version record is rewritten — the on-disk rule «an unknown one is refused and the files are left untouched» (AGENTS §7) breaks | **product → S1** |
| 16–24 | `serve-devices.test.ts` ×2 (first start; second start), `serve-relay.test.ts` ×3, `device-store.test.ts` (unknown version — builds the fixture from the raw file), `live-store.test.ts` (own version), `serve-persistence.test.ts` T1, T7 | read the record | `JSON Parse error: Unexpected identifier "tentacle"`; T1/T7 `:861`/`:1093` `- {"v":1,…}` / `+ "tentacle-dpapi:1:…"` | the TEST reads a DPAPI-sealed file as JSON, or byte-compares a usable plain `relay.json` the daemon correctly migrated | **test-side → S1** |
| 25 | `packages/cli/test/packages-cmd.test.ts` | N2 internal relative symlink survives a path install | `:431` exit 1 (`not a valid package: skills/alias points outside the package`) | `install` stages with `fs.cp({ verbatimSymlinks: true })` (`packages-cmd.ts:197-203`), which re-creates a directory link type-less (a FILE reparse point) on NTFS; its `realpath` is then EPERM and `escapingSymlink` reads that as escaping (`config/src/packages.ts:145-151`) — measured in triage-2 round 5 | **product → S4** |
| 26 | `packages/config/test/skills-builtin.test.ts` | T4 concurrent discoveries | `:114` diagnostic `EPERM … rename '….SKILL.md.<uuid>.tmp' -> '…SKILL.md'` | two writers of the same content-addressed file: NTFS refuses a rename onto a file the other process holds open, and `writeIfDifferent` treats it as fatal (`config/src/skills-scan.ts:118-135`) | **product → S4** |
| 27 | `packages/tui/test/attach-connect.e2e.test.tsx` | T9 pasted PNG path under `connect` | `:86` no `[image: shot.png]`; the frame shows `C:\…\shot.png` as text | outside quotes `tokenizePaths` treats `\` as an escape (`tui/src/attach-candidates.ts:74-83`), so an unquoted `C:\Users\…` loses its separators before the drive-letter rule (`:172`) can see it | **product → S4** |
| 28 | `packages/exec/test/confinement.test.ts` | a case variant is allowed only where the filesystem says it IS the writable dir | `:177` `WorkspaceWriteError … <tmp>\SCRATCH\case.txt` | NTFS says `SCRATCH` exists (case-insensitive), but confinement canonicalises with the JS `realpathSync` (`exec/src/host-execution.ts:166-173`), which keeps the caller's case, so the same directory is refused (over-refusal; not 8.3 — the temp path here has no short name) | **product (security path) → S3** |
| 29–30 | `packages/cli/test/pod-binary-build.test.ts` | version marker in a real compiled binary ×2 | `:360`/`:372` `ENOENT … tentacle.exe.exe` | `binaryOutfile` appends `.exe` unconditionally (`scripts/binary-outfile.ts:14-17`), but Bun only appends it to a name without one, so the helper names a file that was never written | **tooling bug → S4** |
| 31 | `packages/docker/test/byte-duplex.test.ts` | a path that is not a socket → says so | `:346` got the POSIX wording `nothing is listening on … — the engine is not running` | the test dials without `platform`, so it gets the POSIX wording; production passes `process.platform` (`cli/src/engine-select.ts:280`, `preview-resolver.ts:38`) and the win32 wording says «(or it is not a socket)» (`docker/src/byte-duplex.ts:140-145`) | **test-side → S5** |
| 32–34 | `packages/transport/test/pq-noble-guard.test.ts` | the scan is not vacuous; only `kem.ts` imports noble; the phone imports the subpath | `:55`, `:60`, `:79` | `Bun.Glob.scanSync` answers `\` on win32 (`:19-25`), so the forward-slash expectations never match | **test-side → S5** |
| 35–36 | `packages/tui/test/read-highlight.test.ts` | wrapped rows carry their colour; spilled `fs_read` head/tail coloured | `:201`, `:329` 16-colour SGR (`\x1b[35m`) instead of truecolor | green alone: an earlier file in the serial process lowers the shared colour level and this file does not pin its own | **test-side → S5** |
| 37 | `packages/tools/test/heic-convert.test.ts` | no output, a symlinked output and an oversized one are never believed | `:222` the symlink case returns the bytes (+2614 lines) | `O_NOFOLLOW` does not exist on win32 (`tools/src/heic-convert.ts:180`), and the converter never runs off darwin (`:235-237`): the symlink case pins a POSIX/macOS kernel property | **OS-only → S5 (`posixOnly("os")`, symlink case only)** |
| 38 | `apps/mobile/test/e2e-desktop.test.ts` | flow 51's harness: the installed helper probes ok | `:36` `offered: false, reason: "no helper installed"` | the fixture installs a `#!/bin/sh` wrapper named `tentacle-desktop` (`apps/mobile/e2e/desktop-fixture.ts:20-21,39-43`); win32 looks for `tentacle-desktop.exe` (`cli/src/desktop-link.ts:49-54`); flow 51 runs on the Mac simulator only | **OS-only → S5 (`posixOnly("bin")`)** |
| 39 | `packages/daemon/test/ws-server.test.ts` | backpressure: the frozen socket is closed and detached | the SECOND wait (`:243`) times out (measured with a labelled copy) | the frozen socket is never closed within the turn's fixed volume: the win32 loopback absorbs more than the test sends, so Bun's queue never passes the 256 KiB limit (`:174`) — UNCONFIRMED whether Bun on win32 ever reports backpressure (that would be a product bug) | **measure → S6** |
| 40–43 | `packages/cli/test/desktop-link.test.ts` ×2 (+2 errors), `desktop-actions-e2e.test.ts` ×2 (+1 error) | a dead child fails what waited, never hangs; `input` never retried after a crash; `not_armed` refusal; (row 1 of actions = probe timeout, see above) | 5 s timeouts, then a pending call rejects `the desktop link is closed` | a pending call is not failed when the helper child dies on win32: either the fixture's `exitAfterFlush` never exits there (`cli/test/fixtures/fake-desktop-helper.ts:302-329`) or `desktop-link` misses the exit — UNCONFIRMED | **measure → S6** |
| 44 | `packages/cli/test/main.test.ts` | the config dir and a `mount.hideExtra` FILE inside the cwd are masked | `:2964` `r.workspace` undefined; a labelled copy printed `reached=false`, empty text | the run is refused before the workspace plan, silently — cause UNCONFIRMED (the case/Unicode refusal at `cli/src/workspace-mount.ts:978-986` is the first suspect) | **measure → S6** |
| 45 | `packages/cli/test/pair.test.ts` | the CLOCK alone refuses a late 'y' | `:781` `decisions` `[]` (the run ended in 58 ms, before the 250 ms late answer) | likely the 50 ms window (`:749`) expires before the first poll finds the claim on win32 (15.6 ms timer ticks + slower fs), so the pair ends «no claim» and never asks — UNCONFIRMED | **measure → S6** |
| 46–47 | `apps/mobile/test/app-config.test.ts`, `clock-wiring.test.ts` | PushCore sources are links; `Sources/ClockCore` is a link | `:272`, `:66` `isSymbolicLink()` false | environment: `core.symlinks=false` in the clone (above) | **env → S7, no code** |
| 48–50 | `packages/cli/test/diagram-wiring.test.ts`, `engine-docker.test.ts`, `pdf-worker-entry.test.ts` | real mermaid parse; Docker engine run; PDF worker entry | 10 s / 5 s timeouts | load: each is green alone on the idle PC (3/0, 43/0, 4/0) | **load → S7, re-run alone** |

Product 1–15 + 25–28 = **19**; tooling 29–30 = 2; test-side 16–24 + 31–36 = 15; OS-only 37–38 = 2;
measure-first 39–45 = 7 (+ the 3 errors); environment 46–47 = 2; load 48–50 = 3. Sum 50.

**Repro** (2026-12-06; scripts in `.tentacle/tmp/windows-native-fails/`, gitignored — pasted here):
- The clone: `%USERPROFILE%\tentacle-w3`, from an older bundle of this branch plus `git diff --binary
  448a60ca HEAD` applied with `git apply --index` (creating a new bundle needed an approval this session
  lacked); `git write-tree` on the PC = `git rev-parse HEAD^{tree}` here = `b19fc9bf`.
- The run (`w3-suite.cmd`, launched by `schtasks /create /sc once` + `schtasks /run`, so an ssh drop
  cannot kill it; **an ssh session cannot even run most files**: it gets `Cannot read directory
  …\node_modules\@tentacle\protocol: EUNKNOWN` through the workspace symlinks — per-file runs must go
  through a scheduled task too):
  ```bat
  set PATH=%USERPROFILE%\.bun\bin;%PATH%
  cd /d %USERPROFILE%\tentacle-w3
  if not exist %USERPROFILE%\w3-full-install.ok bun install --frozen-lockfile > %USERPROFILE%\w3-install.log 2>&1 && echo ok > %USERPROFILE%\w3-full-install.ok
  bun test >> %USERPROFILE%\w3-%1.log 2>&1
  echo DONE > %USERPROFILE%\w3-%1.done
  ```
  Output tail: ` 24965 pass / 159 skip / 50 fail / 3 errors … Ran 25174 tests across 1725 files. [1199.67s]`
- The per-file list: a 20-line Bun script that walks the log (`<file>:` headers, `(fail)` rows, the
  error block before each) — bun prints the fail list a second time under the LAST file
  (`voice-lang.test.ts`); only the first occurrence counts.
- Per-file (scheduled task, idle PC): `diagram-wiring 3/0, engine-docker 43/0, pdf-worker-entry 4/0,
  read-highlight 29/0, pair 33/1, desktop-link 17/3 (row «probe's os reaches the offer» 1.5 s instead of
  the suite's actions row), desktop-actions-e2e 6/1, e2e-desktop 1/1, engine-keep 18/1, ws-server 12/1,
  skills-builtin 13/1, discovery 26/1, main 133/1, pq-noble-guard 2/3`.

## Implementation

*— claude-opus-5-5, 2026-12-06*

### Load-bearing assumption

**A plain secret record that its store rejects must never be rewritten** — and today it is, on win32
only: `readSecretFile` calls `migrateToSealed` for every plain file that `openSecret` accepts
(`packages/exec/src/secret-file.ts:92-107`), and `openSecret` accepts ANY non-envelope text
(`secret-seal.ts:81-84`); the store parses and version-checks only afterwards (e.g.
`daemon/src/live-store.ts:173-193`, whose own comment at `:190-191` says «The bytes are LEFT ALONE»).
Proven on the PC: row 7's file went from `{not json` to `tentacle-dpapi:1:AQAAANCM…`. S1 stands on
moving the seal AFTER the store's own acceptance; nothing else in the plan depends on S1.

### Preconditions

- Six callers of `readSecretFile`, no other path seals on read: `cli/src/connect-keys.ts:193`,
  `cli/src/relay-secret.ts:121`, `daemon/src/apps-key.ts:76`, `daemon/src/device-store.ts:321` (inside
  the generic `readJson`, `:317-347`, used by identity at `:364`, `:421`, `:527`, `:542`),
  `daemon/src/live-store.ts:173`, `daemon/src/push-store.ts:211`.
- The DPAPI seam is injectable (`SecretDeps`, `secret-seal.ts:29-32`), and `exec/test/secret-file.test.ts`
  already drives win32 branches on any host with a fake (`win()`, `:38-90`) → S1's unit red shows on the Mac.
- `laptopProc` is the single process-identity source of the laptop side (`run-state.ts:402`), used by
  the run lock holder (`kept-cmd.ts:250`, `relay.ts:176`, `logs-cmd.ts:907`), TUI presence
  (`tui-presence.ts:182`, `kept-cmd.ts:253`) and `ps` (`ps-cmd.ts:247`) — all §7 detached-run
  lifecycle decisions (who is alive, whether the last TUI may delete a `--rm` workload).
- A lazy `kernel32.dll` binding with `OpenProcess` already exists (`exec/src/win-job.ts:46-90`).
- Confinement resolves every path through ONE default resolver (`host-execution.ts:377`
  `config?.realpath ?? safeRealpath`) plus one direct `realpathSync(parent)` (`:1001`); the allow check
  is `within(root, target)` over realpaths (`:1025-1027`).
- `posixOnly` reasons are exactly `bin|mode|os` (`scripts/test/support/posix-only.ts:24-31`) and every
  skip is pinned per file (`scripts/test/posix-only.test.ts:164-259`; heic-convert `os` 1 at `:253-254`).

### Design

Slices in dependency order; each slice is one commit, red shown before green.

**S1 — seal only a record its store accepts (rows 6–24).** `readSecretFile(path, deps, usable, fs?)`
gains a REQUIRED `usable: (text: string) => boolean`; the migration runs only when `usable(text)` is
true (a throwing predicate counts as false). Each of the six callers passes its own existing
acceptance (JSON parse + version/field validation — the same function that decides «unsupported»);
`device-store`'s `readJson` takes the predicate from its caller. Off win32 nothing changes (no
migration exists there). Test-side rows 16–24: a test helper `recordText(path)` = `openSecret(readFileSync(path,"utf8"), <real deps>)`
used wherever a test reads a record the product may have sealed; T1/T7 compare the opened text, not
the bytes (the migration of a USABLE plain file is the intended behaviour, D4 of
`docs/feat/windows-secrets.md`).

**S2 — process identity on win32 (rows 1–5).** A `win32` branch for `laptopProc`: a small
`exec/src/win-proc.ts` on the same lazy kernel32 binding as `win-job.ts` — `OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION)`,
`GetExitCodeProcess` (`STILL_ACTIVE` = 259 → alive), `GetProcessTimes` creation FILETIME → epoch ms
(the `start` string, stable between reads), `CloseHandle`. Pure decoding in a testable function; the
FFI call injectable. First step of S2: confirm row 5 (discovery F3) reads its stranger proof from the
same start time; if not, write down its own cause and fix it in S2 only if it is the same seam.

**S3 — canonical realpath on win32 (row 28).** `safeRealpath` and the `:1001` re-check use ONE helper:
`realpathSync.native` on win32 (the filesystem's own name for the opened object: case, 8.3 short names,
junctions), the JS `realpathSync` elsewhere; a `native` error falls back to the JS form (over-refusal,
never over-allowing).

**S4 — small product fixes.**
- `packages-cmd` (row 25): after the `cp` staging, on win32 re-create each staged symlink whose SOURCE
  link resolves to a directory with type `"dir"` (target text unchanged, never followed outside); the
  N2 fixture creates its link with `"dir"` (on POSIX the type is ignored).
- `skills-scan` (row 26): when `rename(temp, file)` throws, re-read `file`; equal to `text` → success
  (the other writer won with the same content-addressed bytes), else rethrow.
- `attach-candidates` (row 27): outside quotes, a token that starts with a drive prefix (`^[A-Za-z]:\\`)
  or `\\` (UNC) keeps its backslashes literally up to the next whitespace; pure, platform-independent.
- `binary-outfile` (rows 29–30): `.exe` is appended only when `base` does not already end in `.exe`
  (case-insensitive) — Bun's own rule; new rows in `scripts/test/binary-outfile.test.ts`.

**S5 — test-side and OS-only rows.** `byte-duplex` row passes `platform: process.platform` (the
production shape) and keeps asserting «is not a socket»; `pq-noble-guard` normalises `\` → `/`;
`read-highlight` pins its colour level (set + restore, the `render-lines` pattern); `heic-convert`
splits the symlink case into its own test marked `posixOnly("os")` (the other two cases keep running
on win32; pin `heic-convert` os 1 → 2 with the reason «`O_NOFOLLOW`: no such flag on win32, and the
converter is darwin-only»); `e2e-desktop`'s «installed helper» row → `posixOnly("bin")` (its fixture
is a `#!/bin/sh` wrapper; new pin row with that reason).

**S6 — measure first, then fix or gate (rows 39–45).** One deciding experiment each, on the PC, before
any edit:
- `ws-server`: make the turn's output continue until the frozen socket is closed (bounded: 64 MiB or
  15 s). Closed within the bound → the test change IS the fix (the property holds on every OS). Bound
  hit with Bun reporting backpressure → `posixOnly("os")` with the measured absorption as the reason.
  Bound hit with NO backpressure reported → a product bug (a frozen phone grows daemon memory without
  limit on win32): **STOP and report to the orchestrator**, do not gate.
- desktop dead-child rows: after `crash-after-1`'s answer, is the child pid alive 1 s later? Alive →
  the fixture's exit path is the bug (test-side); dead → `desktop-link` misses the exit on win32
  (product: fail the pending call on `exited`). The probe-timeout rows: the harness's `probeTimeoutMs`
  (1500, `desktop-link.test.ts:44`) is raised for rows that do not test the timeout itself.
- `main` hideExtra: print `r.text` and `r.err` to a file; fix what it names (product if the mount plan
  wrongly refuses a plain spelling; test-side if the fixture's path spelling is the trigger).
- `pair` late 'y': print `run.err`; if it says the window expired with no claim, make the window
  deterministic (a larger `ttlMs` with `lateAnswerMs` past it, or an injected clock if `pairCommand`
  has one), keeping «the CLOCK alone refuses».

**S7 — environment and load rows.** No code. The final clone is made with `git clone -c core.symlinks=true`
(rows 46–47 must go green); rows 48–50 are re-run alone if red in the final full run.

#### Orchestrator decisions

The owner delegated the details; each is the recommended option. **None weakens an AGENTS §7 trust
rule**: S1 restores the on-disk rule, S2 makes liveness answer truthfully where it answered «dead» for
everyone, S3 widens confinement only to what the filesystem says is the same directory.

1. **S1 shape: a required `usable` predicate** (alternative: return a deferred `seal()` the caller
   must remember to call). Required ⇒ the compiler finds all six callers; forgetting is impossible.
2. **S2 mechanism: kernel32 via `bun:ffi`** on the existing lazy binding (alternatives: spawn
   PowerShell `Get-Process` — hundreds of ms per call on a poll path; `tasklist` — no start time).
3. **S3: `realpathSync.native` on win32 only**, JS fallback on its error (POSIX untouched).
4. **`ws-server`: prove it on every OS first**; a skip only with a measured reason; a missing
   backpressure signal is escalated, never gated (S6).
5. **`heic-convert`: split the case, skip only the symlink case** (not the whole test).
6. **Rows 46–47 are environment**, not changed (the tests pin repository structure; a checkout without
   symlinks genuinely lacks them).
7. **One branch, slices as commits** (Size L). The orchestrator may split S2 into its own fix if the
   Review finds this branch too large; nothing in S1/S3–S7 depends on it.

### Files

Dependency order:
- `packages/exec/src/secret-file.ts`, `packages/exec/test/secret-file.test.ts` (S1)
- `packages/exec/src/win-proc.ts` (new), its test; `packages/exec/src/host-execution.ts` (S2, S3)
- `packages/config/src/skills-scan.ts`, `packages/config/test/skills-builtin.test.ts` (S4)
- `packages/daemon/src/device-store.ts`, `live-store.ts`, `push-store.ts`, `apps-key.ts` (S1 callers)
- `packages/docker/test/byte-duplex.test.ts`, `packages/transport/test/pq-noble-guard.test.ts`,
  `packages/tools/test/heic-convert.test.ts` (S5)
- `packages/cli/src/run-state.ts`, `relay-secret.ts`, `connect-keys.ts`, `packages-cmd.ts` (S1, S2, S4)
- `packages/cli/test/`: `run-state`, `engine-keep`, `discovery` (S2); `serve-devices`, `serve-relay`,
  `serve-persistence`, `pair-offline`, `packages-cmd` (S1, S4); `desktop-link`, `desktop-actions-e2e`,
  `main`, `pair` and `packages/daemon/test/ws-server.test.ts` only as S6's measurement decides
- `packages/daemon/test/`: `device-store`, `live-store`, `push-store` (S1)
- `packages/tui/src/attach-candidates.ts` + its unit test (S4); `packages/tui/test/read-highlight.test.ts` (S5)
- `scripts/binary-outfile.ts`, `scripts/test/binary-outfile.test.ts` (S4); `apps/mobile/test/e2e-desktop.test.ts`,
  `scripts/test/posix-only.test.ts` pins (S5)
- `changelog.d/windows-native-fails.fixed.md`; this doc

### Failure modes

**S1 (persistence, §7 on-disk records):**
- Garbled / newer-version / bad-field plain record → `usable` false → no migration → bytes untouched,
  the store refuses or skips as today (the 10 rows).
- `usable` throws → treated as false → untouched.
- Usable plain record → sealed exactly as today (`migrateToSealed`'s write-tmp / read-back / re-read /
  rename, `secret-seal.ts:154-212`); a concurrent writer → «theirs wins», unchanged.
- A sealed file of unknown envelope version or another user's DPAPI → `unreadable`, untouched
  (`secret-seal.ts:88-112`), unchanged.
- Version skew: an older build meeting a newer plain record no longer seals it, so the newer build
  later reads its own bytes back.
- Off win32: identical behaviour (no migration anywhere).

**S2 (liveness, §7 detached-run lifecycle):**
- `OpenProcess` fails with access denied (another user's or an elevated process) → the pid EXISTS:
  report alive with an unknown start, never «gone». The executor checks how each caller reads an
  unknown `start` and pins the conservative direction: never sweep, steal or delete on «unknown».
- No such pid (invalid parameter) → `undefined` (gone).
- Exited but a handle still held somewhere (`GetExitCodeProcess` ≠ 259) → gone.
- Pid reuse → a different creation time → a stranger (the property rows 1–3 pin).
- `dlopen` fails → fall back to `process.kill(pid, 0)` liveness with an unknown start (conservative),
  one notice; never throw into a caller.
- Today's win32 state, for the record: every pid reads «gone», so a live relay's run lock and a live
  TUI's presence look stale — with `--rm` the last-TUI net can believe it is alone.

**S3 (confinement, security):**
- Case variant of an existing writable dir → the native name → allowed (row 28).
- A per-directory case-sensitive NTFS folder → the variant does not exist → refused (the test's other branch).
- 8.3 short spelling, junction, `subst` drive → resolved by the filesystem itself → allowed only if the
  object IS the writable dir.
- `realpathSync.native` error (some network or RAM-disk drivers) → JS realpath → the old behaviour
  (may over-refuse; never over-allows).
- Roots and targets go through the SAME helper (both at construction and at `:1001`), or a root in one
  spelling and a target in the other would refuse every write — pinned by a row that writes through a
  case variant AND re-checks the parent.

**S4:** a staged link whose source target is outside → still created verbatim and still refused by
`loadPackage` (escape rule unchanged); a source link that is dangling → type `"file"` (as today), and
`loadPackage` refuses it as today. Rename race with DIFFERENT content (impossible for a content-
addressed dir, but if it happens) → rethrow → today's diagnostic. Tokenizer: a POSIX name starting
`C:\` is read literally (acceptable; the drag forms never produce it); quoted forms unchanged.

**Desktop link, `DESKTOP_DRAIN_GRACE_MS` (250 ms):** after the child's exit, a reply still in the pipe
wins only if it is read within the grace; under heavy load a reply the helper really sent can come back
as «the desktop helper stopped» (a READ-ONLY op is then respawned and retried once; an ACTING op is
never retried — it surfaces the failure, never a double action). The weaker rule is deliberate: without
the grace a stdout that never ends (win32) held the exit's failure hostage for the call's deadline.

**Row 44, absolute config paths (`isAbsoluteConfigPath`, core `platform/paths.ts`):** on win32 `mount.hide`,
`mount.hideExtra` and `tools.writableDirs` accept `X:\`, `X:/`, `/…` and UNC `\\server\share`; refused
everywhere: drive-relative `C:x`, `\x`, device paths `\\?\…` / `\\.\…`, a UNC with no share. POSIX is
unchanged (a `C:\…` string stays refused). Config is per host and NEVER carried (`key-docs` `carried: "no"`
for all three). `writableDirs` stays a security boundary: roots are canonicalised like targets
(`realTarget` → `canonicalRealpath`), `within` is a path-boundary test (`root + sep`), a drive or share
root is dropped; a UNC root keeps its own spelling (fails CLOSED: its drive-path alias is refused).
Env `TENTACLE_WRITABLE_DIRS` stays `:`-separated, so a `C:\…` entry goes in the file (documented).

**S6 `ws-server`:** see its decision — a missing backpressure signal is a transport bug and STOPS the slice.

### Tests

Red before green on the property's assertion, never on an import error (§9). Where the logic is
pure, the red is on the Mac too.

| slice | red where | property pinned |
|---|---|---|
| S1 | Mac (fake win32 deps in `secret-file.test.ts`: «a plain file `usable` rejects is not sealed», «a throwing `usable` seals nothing», «a usable plain file is sealed») + PC rows 6–15 | the record a store refuses keeps its bytes |
| S1 test-side | PC rows 16–24 | the tests read the record's text through the seam |
| S2 | PC rows 1–5 + a unit test of the FILETIME decoding and the alive/gone/denied mapping with an injected FFI fake (any host) | a live pid reads alive with a stable start; a reused pid reads a different start; denied ≠ gone |
| S3 | PC row 28 + a mutation (force the JS realpath → red) | a case variant is the writable dir exactly where the filesystem says so |
| S4 | PC rows 25, 26; Mac + PC for the tokenizer row (`C:\Users\me\shot.png` → one path token) and the `binaryOutfile` rows | as named in S4 |
| S5 | PC rows 31–38; mutation for `read-highlight` (lower the colour level before the test → red with the pin removed, green with it) | as named in S5; `posix-only` pins updated in the same commit |
| S6 | each experiment's output pasted in Execution before its edit | per S6 |

**Done when:** every row of the table has an outcome (fixed / test-side fixed / `posixOnly` with its
reason / environment / load re-run alone / STOPPED with a reason), the final full SERIAL run on the
Windows test PC (fresh clone with `core.symlinks=true`, detached) gives the native count after, every
remaining red is explained, the Mac `bun run check` is green, and the clone's `node_modules` is
deleted. Per-file iteration on the PC goes through a scheduled task (ssh sessions hit `EUNKNOWN` on the
workspace symlinks).

## Execution

*— claude-sonnet-5-5, 2026-12-06*

Load-bearing check re-run: holds (`secret-file.ts` migrated every plain win32 file before the store accepted it). Per-file runs on the Windows test PC went through a scheduled task, as the plan says; the PC's `node_modules` had been removed after the baseline, so `bun install --frozen-lockfile` was re-run first.

**S1 DONE (rows 6–24).** `readSecretFile(path, deps, usable, fs?)`: `usable(text)` is required; a false or throwing predicate means no migration. Six callers pass their store's own acceptance (`device-store` via `readJson(path, {secrets, valid})` with `validIdentity`/`validPqSeed`; `live-store`/`push-store` via `parseRegistration`; `relay-secret` via `parseSecret(...).ok`; `apps-key` via a new field-level `looksLikeAppsKey`; `connect-keys` via `decodeKey`). Test-side: `packages/daemon/test/support/record-text.ts` (`recordText` = `openSecret` with the real deps) used by device-store, live-store, serve-devices, serve-relay and serve-persistence (T1/T7 compare the opened text). Red/green: the two new `secret-file` rows fail with the check disabled (`accepted && false`: 2 fail, 8 pass) and pass with it (10/10). PC after: device-store 49/0, live-store 14/0, push-store 18/0, serve-devices 9/0, serve-relay 29/0, serve-persistence 24/0, pair-offline 13/0, secret-file 10/0.

**S2 DONE (rows 1–5).** `exec/src/win-proc.ts` (kernel32 `OpenProcess`/`GetExitCodeProcess`/`GetProcessTimes`/`CloseHandle` on a lazy `dlopen`, pure `winProcStat` + `fileTimeToEpochMs` over an injectable `WinProcApi`; access denied → `process.kill(pid,0)` says EPERM → alive with unknown start; no binding → `kill(pid,0)` fallback). `laptopProc` uses it on win32. Row 5 (discovery F3) had the same seam in `device-store.ts` `processStartedAt` (spawns `ps`; absent on win32 → «unknown» → never swept): it now uses `winProc` on win32. Row 2 (D10) also had a test-side cause: the test used pid 1 as «a live process», which does not exist on win32 — it now spawns a short-lived child. PC after: run-state 37/0, engine-keep 19/0, discovery 27/0, win-proc 7/0. **Mutation:** `laptopProc` win32 branch → `return undefined` ⇒ run-state 2 fail (presence listed while alive; laptopProc reads this process), restored ⇒ 37/0.

**S3 DONE (row 28).** `canonicalRealpath` (`realpathSync.native` on win32, JS fallback on its error) used by `safeRealpath` and the `:1001` re-check. PC: confinement 38/0. **Mutation:** `.native` → JS realpath ⇒ 37 pass / 1 fail (the case-variant row), restored ⇒ 38/0.

**S4 DONE (rows 25, 26, 27, 29, 30).** `packages-cmd`: `retypeDirectoryLinks` after the `cp` on win32 (+ a unit test, N2 fixture creates the link with `"dir"`); `skills-scan`: a failed `rename` whose destination already holds exactly our text is success (+ a test that a directory in the way is still a diagnostic); `attach-candidates`: an unquoted token starting `X:\` or `\\` keeps its backslashes (+ tests; red with the branch disabled: 30/1); `binaryOutfile`: no second `.exe` (+ a test; red on the old line: 5/1). PC: packages-cmd 27/0, skills-builtin 15/0, attach-connect.e2e 1/0, attach-candidates 31/0, pod-binary-build 19/0, binary-outfile 6/0.

**S5 PARTIAL (rows 31–34, 37, 38 done; 35–36 NOT done).** `byte-duplex` passes `platform: process.platform`; `pq-noble-guard` normalises `\` → `/` (both in `sources()` and `matching()` — the plan named only the first); `heic-convert` symlink case split into its own `posixOnly("os")` test (pin 1 → 2); `e2e-desktop` helper row `posixOnly("bin")` (new pin). PC: byte-duplex 20/0, pq-noble-guard 5/0, heic-convert 13/0, e2e-desktop 1/0, posix-only 7/0. **Drift — read-highlight (rows 35–36):** the plan's cause is wrong: the file ALREADY pins `chalk.level = 3` (`read-highlight.test.ts:15-19`). The real cause, measured with a probe (`chalk.level = 1`, highlight, `chalk.level = 3`, highlight ⇒ the same 16-colour output both times): `read-highlight.ts:159-166` caches the cli-highlight theme per mode (`themes` Map), and the stylers capture the chalk level when built, so an earlier file's first highlight at level 1 stays. A test-side pin cannot clear that cache (`render-lines` also holds the module). The smallest fix is one production line (key the cache by `chalk.level`, or export a reset) — outside the approved Implementation, so NOT made; needs an owner/orchestrator OK.

**S6 PARTIAL — measured, nothing gated.**
- `ws-server` (row 39): STOP per the plan. A labelled copy with 3300 × 20 KB chunks (≈ 66 MB) on the PC: the paused raw client read only 20 798 bytes (`bytesRead`, `readableLength`, `isPaused()` true), yet the frozen socket was NOT closed 5 s after `turn_end` (`attachedCount` 2, audit only two `connection-open`). Bound hit, no backpressure close ⇒ either Bun on win32 never reports backpressure to `backpressureLimit` (a transport/product bug: a frozen phone grows daemon memory) or the server's queue is elsewhere. Decision needed from the orchestrator.
- desktop dead-child rows (40–43): the fixture child DOES exit on win32 (code 1, 11 ms, after its answer) and `desktop-link` announces the exit; a link-level probe showed a call after the crash rejected «the desktop helper stopped» in ~350 ms, with an `EPIPE, write` error printed from `send()` (an async sink error outside its `try`). Swallowing the sink promise did not turn the suite rows green (desktop-link still 18/2), so that edit was reverted. Cause of the suite's 5 s timeouts still UNCONFIRMED; desktop-actions-e2e `not_armed`, `main` hideExtra and `pair` late-'y' (rows 44–45) not investigated (context budget).

**S7 NOT DONE.** No final fresh-clone `core.symlinks=true` full serial run (rows 46–50 untouched); the PC clone's `node_modules` is NOT deleted yet.

Changelog fragment: `changelog.d/windows-native-fails.fixed.md`. No protocol change. Mac checks: biome clean on every touched path; `tsc` shows only the missing-`apps/mobile`-deps / lib-type errors that exist without my files (none in files I touched after the `win-proc.test.ts` fix); the narrow Mac test files for every slice pass.

### Fix round 1

*— claude-sonnet-5-5, 2026-12-07*

- **Review 1 (MEDIUM, caller predicates untested) FIXED.** New `packages/daemon/test/windows-secrets-refused.test.ts` (identity, pq seed, live, push, publisher key: a plain record with `v: 999` read with fake-win32 deps keeps its bytes and leaves no extra file) plus one row each in `packages/cli/test/relay-secret.test.ts` and `connect-keys.test.ts`. **Mutations** (predicate forced to `true`, each reverted): `validIdentity` → identity row red; `validPqSeed` → pq row red; live-store → live row red; push-store → push row red; apps-key → publisher-key row red; `relay-secret` → relay row red; `connect-keys` → key row red. Restored: all green (5/5 daemon, 40/40 cli rows).
- **Review 2 (MEDIUM), read-highlight part FIXED** (orchestrator decision 1): `read-highlight.ts` `themeFor` cache keyed `mode:chalk.level`; new test «a colour-level change is never served stylers built for the old level» was RED on the old key (the level-3 call got the cached stylers), green now (30/30).
- **Review 2, S6 rows 40–45 and S7 NOT DONE** (no confirmed cause for the desktop dead-child timeouts; no fresh `core.symlinks=true` clone, no final serial PC run, the PC clone's `node_modules` not deleted). Row 39 stays failing by decision 2 (separate task `fix/windows-ws-backpressure`).
- **Review 3 (LOW) FIXED:** `retypeDirectoryLinks` builds the typed link under `<link>.retype` first; if the swap fails it removes the temp and re-creates the untyped link. No failure-injection test (the swap failure cannot be provoked off win32); the happy path is the existing packages-cmd rows (27/0).
- **Review 4 (NIT) skipped:** `looksLikeAppsKey` and `readAppsKey` keep their duplicated field checks (the reader needs the narrowed fields; merging is a larger edit).
- Biome clean on every touched file.

### Fix round 2

*— claude-sonnet-5-5, 2026-12-07*

A fresh `core.symlinks=true` clone on the Windows test PC (`git clone -c core.symlinks=true` of the older clone, then this branch's diff applied; `git write-tree` there = this branch's tree; `Sources/ClockCore` is a real directory link there) — S7's environment rows 46–47 are therefore not environment-failing any more (see the run line below).

- **Row 45 `pair` late 'y' — FIXED (test-side, cause confirmed).** Probe printed `run.err`: `the code expired without being used` — the 50 ms window had already passed at the first poll on win32, so the pair ended before the phone claimed. `ttlMs` 50 → 300 and `lateAnswerMs` 250 → 450 (the neighbouring test's numbers). PC: pair 33/1 → 34/0. **Mutation** (production `pair.ts`, `io.now() >= expiresAt` dropped): the row fails (Mac), restored.
- **Rows 40–42 `desktop-link` dead child — FIXED (product).** Probe (`bun run`, timestamps): `exited` fires on the first child, but its **stdout stream never ends** (`DLDBG exited`, no `drained`): `attach`'s exit handler waits for the drain before it fails the pending calls, so the call waits for its deadline. Now the wait is bounded: `DESKTOP_DRAIN_GRACE_MS` (250; option `drainGraceMs`) in `desktop-link.ts`. Also `send` swallows the sink's rejected promise (`EPIPE`, an unhandled rejection seen in the probe). New tests in `desktop-link.test.ts`: «a stdout that never ends does not hold the exit's failure hostage» (**red** with the grace removed: `outcome = "hung"`; green with it) and «a write to a dead pipe that rejects later is never an unhandled rejection» (**red** with `swallow` disabled). PC: desktop-link 18/2 + 2 errors → 22/0 (the 20 older rows were 20/0 with the grace alone).
- **Row 44 `main` hideExtra — cause CONFIRMED, NOT fixed (decision needed).** The run is refused by config validation: `[config error] Invalid …config.jsonc: a hide path must start with "~/" or "/"` (`packages/config/src/schema.ts:332`, `HidePathSchema`): the test's `mount.hideExtra` is a win32 absolute path `C:\…`. It is neither the mount plan nor the test fixture's fault: a Windows user cannot configure an absolute `mount.hide`/`hideExtra` path at all. The fix is a one-line widening of `HidePathSchema` (and, for the same reason, `WritableDirSchema` `:339`) to accept `X:\`, `X:/` and `\\` roots, plus the mount plan's handling of it (not measured). That is a config-schema change outside this task's Files: **the orchestrator decides** (this branch, or its own fix).
- **Row 43 `desktop-actions-e2e` `not_armed` — NOT fixed, cause UNCONFIRMED.** Measured: in `bun run` the same call (`link.call("input", {token:"tok-unknown",…})` after `ready()`, mode `ok`) rejects in 1 ms with `kill switch unavailable`; in `bun test` on the PC the call never gets its reply (a 5 s timeout; the reply only fails when bun kills the dangling child at the end: `the desktop helper stopped`). It reproduces with the link alone (no toolset), alone and first in the file; it is not the drain (the child has not exited). Not found: why `bun test` and `bun run` differ for the same link. Two experiments of the same category done; next would be a native-stack look at Bun's win32 pipe reads under `bun test`.
- **Row 39 `ws-server`**: unchanged, out of this branch by decision 2 (`fix/windows-ws-backpressure`).
- **S7 DONE — final full SERIAL run** (`bun test`, no args, scheduled task, fresh `core.symlinks=true` clone, this branch's tree + the round-2 edits): **25031 pass / 161 skip / 6 fail / 1 error**, 25198 tests, 1727 files, 1170.42 s (baseline: 24965 / 159 / **50** / 3). The 6 fails: row 39 `ws-server` (decision 2), row 43 `not_armed` (+ the 1 error, its late dispose), row 44 `main` hideExtra, and three that were green in the baseline and are **load rows**, each green alone (4 files together: 54 pass / 0 fail, 73.75 s): `mobile-thinking-images-artifacts` «does not promise the above-the-bubble layout» (9.7 s), `pdf-worker-entry` (5 s), `serve-log-store` S11 «200 kills». Rows 46–47 (`app-config`, `clock-wiring`) and 48–50 pass (the clone's links are real). Desktop-link: 22/0 in the serial run's file list (no fail). The PC clones' `node_modules` (both) are deleted.

### Fix round 1 (resume 2026-12-07, Review Rounds 3–4)

*— claude-sonnet-5-5, 2026-12-07*

Transfer note: archives/bundles could not be written from the Mac sandbox, so the PC clone (older tree) got
only the files below by `scp`; all PC runs are narrow.

- **Row 44 — FIXED.** `isAbsoluteConfigPath` / `isHomeOrAbsoluteConfigPath` / `configPathForms`
  (`packages/core/src/platform/paths.ts`), used by `HidePathSchema` and `WritableDirSchema`
  (`packages/config/src/schema.ts`); the error names the host's forms; key-docs + generated config guide say so.
  - Red: helper rows against a stub of the old behaviour on the Mac: 3 fail (`platform-paths.test.ts`); on the
    PC against the old schema: `mount.test.ts` 2 fail («a drive path and a UNC path: accepted on win32 only»,
    «…message names the host's forms»). Green: Mac `packages/config` + helper 625/0; PC core+config+exec
    confinement 74/0 and the real row (`main.test.ts` «workspace mount wiring», incl. «the config dir and a
    `mount.hideExtra` FILE…») 20/0.
  - `writableDirs` red-team (`confinement.test.ts`, runs on both hosts): trailing separator, forward slashes,
    upper/lower case (win32), `X-evil` sibling, drive/share root dropped, UNC by its own spelling — no code
    change was needed in `exec` (already canonical + boundary-safe); the tests pin it.
  - Mutations (reverted by hand, `git status` clean after): (1) drive regex → `false`: helper rows 2 fail;
    (2) `within` without `+ sep`: «a prefix sibling…» and the new spelling row fail (2 fail).
  - Finding: a UNC root is NOT mapped back to its drive path (fails closed); the test pins that.
- **Row 43 `desktop-actions-e2e` `not_armed` — STOP, split out (no confirmed cause).** PC evidence, each a
  different category from the two earlier ones, all with the SAME fixture and `bun test` 1.4.5: (a) a bare
  `Bun.spawn` child answering a stdin line, read with `getReader()`: GOT under `bun test`; (b) the REAL
  `fake-desktop-helper.ts` driven with raw JSON lines (direct, after a probe, stderr to a file fd, like the
  link): the `not_armed` refusal comes back in all three, under `bun run` and `bun test`; (c) the real row with
  `--config=<empty bunfig>` (env-guard preload off): still 5 s «not_armed» fail. So the stall is neither the pipe,
  the fixture, the stderr fd, nor the preload; what is left is `desktop-link.ts` itself under `bun test` on
  win32, which needs a native-stack look (outside this branch's budget). Suggested follow-up task:
  `fix/windows-desktop-link-test-stall`. The row stays in the 6-fail baseline of S7.
- **LOW — `DESKTOP_DRAIN_GRACE_MS`:** one paragraph added to Failure modes.
- Changelog fragment extended. Not run (by instruction): full suite / whole-repo typecheck and lint.

## Review

*(empty — mandatory fresh-context Opus review: S1/S2/S3 red-team per the failure modes above)*

### Orchestrator decisions — the executor's two questions (2026-12-07 00:10)

*— orchestrator (claude-opus-5-5), owner-delegated details*

1. **read-highlight (rows 35–36): APPROVED, the one-line production fix.** Key the theme cache in
   `read-highlight.ts:159-166` by `chalk.level` as well as the mode (a colour-level change must never keep
   the stylers of the old level — that is a real bug, not only a test artefact). Red first: a test that
   highlights at level 1 then level 3 and expects 256/true-colour output the second time (red on the
   current code), green after. No exported reset hook.
2. **ws-server backpressure on win32 (row 39): STOPPED here, by design.** The measurement (a frozen client
   is not closed after `backpressureLimit` on win32) is a load-bearing transport bug (§7: a frozen phone grows
   the daemon's memory). It is OUT of this branch: do not gate, skip or loosen the test. Leave row 39 failing
   with this decision cited in the per-file list; the orchestrator proposes a separate task to the owner
   (`fix/windows-ws-backpressure`), with the PC evidence above as its Context.
3. **Then continue:** S6 rows 40–45 (desktop dead-child timeouts — find the confirmed cause before any edit;
   desktop-actions-e2e `not_armed`, `main` hideExtra, `pair` late-'y'), then S7 (fresh clone with
   `core.symlinks=true`, final full SERIAL run, per-file outcome list, the native count after), and delete the
   PC clone's `node_modules` at the end.

### Review round 1 — fresh-context adversarial (diff `main...1b70e7b0`)

*— claude-opus-5-5, 2026-12-07* (same model family as the plan author; a different model from the executor)

**Verdict: REQUEST-CHANGES.** The code that is there is right; two things block the merge.

**Findings**
1. **MEDIUM: the S1 fix in the six callers has no test that runs on the Mac.** If
   `device-store.ts:349` (`readJson`'s predicate) and `live-store.ts:177` were made always-true, the
   daemon and serve suites would still pass: `bun test packages/daemon/test/ serve-devices serve-relay
   serve-persistence pair-offline` gave 2392 pass / 0 fail with that change. So the part this whole
   change depends on («a record its store refuses keeps its bytes») is checked only by the manual
   Windows PC rows 6–15. Without them, a caller that drops or loosens its predicate would put the
   on-disk bug back silently. Fix: one row per store (identity, pq seed, live, push, relay secret,
   apps key, connect key) using the existing fake-win32 secret deps (the `windows-secrets*.test.ts`
   pattern). Each row writes a refused plain record (garbled / `v` too new) and checks the bytes are
   unchanged and no tmp file was left. Show each row failing with the predicate forced to `true`.
2. **MEDIUM: the branch does not yet meet the plan's «Done when» or the orchestrator's 2026-12-07
   decisions.** The approved read-highlight fix (`read-highlight.ts` theme cache keyed by
   `chalk.level`, red test first) is missing. S6 rows 40–45 have no confirmed cause. S7 (the
   fresh `core.symlinks=true` clone, the final serial run on the PC and the native count after) has
   not run. The PC clone (`%USERPROFILE%\tentacle-w3`) is still an older base plus copied working
   files, with untracked probes (`ws-bp-probe.test.ts`), not a clone of this branch.
3. LOW: in `packages-cmd.ts` `retypeDirectoryLinks`, the comment says a link that cannot be re-typed
   «stays as `cp` made it». That is false when `rm` succeeds and `symlink` throws: the link is
   gone, the `catch` swallows the error, and the package installs without it. Create the new link
   first (under a temp name, then rename), or rethrow.
4. NIT: `apps-key.ts` `looksLikeAppsKey` copies `readAppsKey`'s field checks. If the two drift apart,
   a record could be sealed that the reader refuses. `readAppsKey` could call the predicate instead.

**Gate (Mac, this branch):** `bun run test` 25161 pass / 24 skip / 0 fail (1726 files).
`bun run lint`: clean. `bun run typecheck`: clean. Touched files: 378 pass / 0 fail.

**Mutations (each reverted; `git status` clean after each)**
- `secret-file.ts` `!accepted` guard disabled: 2 fail.
- `win-proc.ts` «denied ⇒ alive» changed to «gone»: 1 fail.
- `attach-candidates.ts` drive/UNC branch disabled: 1 fail.
- Caller predicates forced to `true`: **0 fail** (finding 1).

**Windows test PC (independent run):**
- `win-proc.test.ts` 7/7, including the real kernel32 row (this process is alive with a stable
  start; a gone pid reads gone).
- `secret-file.test.ts` 10/10.
- `confinement.test.ts` could not load over ssh (EUNKNOWN on the workspace `node_modules` links, the
  known ssh limit). S3 rests on the executor's PC mutation (38/0 → 37/1).

**Attacks tried**
- **S1 predicates against store acceptance:** `validIdentity` / `validPqSeed` match `readIdentity` /
  `readPqSeed` field for field. `parseRegistration` is the live and push acceptance, `parseSecret`
  the relay secret's, `decodeKey` the connect key's. A throwing predicate (`JSON.parse`) counts as
  refused. All six `readSecretFile` callers pass one (the type requires it). Holds.
- **S2, unknown start or denied access:** `holderAlive` (`pod-resident.ts:198`) treats an unknown
  start as alive. `pidReused` (`device-store.ts:2024`) keeps the record when the start is unknown or
  `created ≤ record.startedAt + tolerance`, and the real creation time always comes before the
  record's `startedAt`. So the new path never causes a sweep, a steal or a delete. Holds.
- **S3 over-allow:** roots and targets both resolve through `canonicalRealpath` (`realTarget`
  existing prefix + tail; `:1021` recheck). If `.native` fails, the old JS form is used. A
  case-mismatched tail under a writable dir that does not exist yet is refused, not allowed. Holds.
- **Tokenizer:** a POSIX token that starts with an escaped backslash (`\\x`) is now read as UNC.
  That is acceptable: drag forms never produce it.
- **Privacy:** no owner IP, user name, host name or key path in the diff.

**Not run:** the mobile simulator gate. No app code or simulator flow changed; only the bun unit test
`apps/mobile/test/e2e-desktop.test.ts` changed, and it passes.

**How the executor behaved:** honest. It wrote down the plan's wrong read-highlight cause and the
`ws-server` STOP instead of forcing either. Its numbers match what I re-ran. It stopped part-way
(it gave the context budget as the reason), and it ran no mutation on the S1 caller predicates.

### Round 2

*— claude-opus-5-5, 2026-12-07* (diff `HEAD~1` = `4c35003b`)

**Verdict: REQUEST-CHANGES.** The code findings are fixed, but round 1's finding 2 is still open:
S6 rows 40–45 and S7 are not done.

- **Finding 1, FIXED and verified.** I forced all seven caller predicates to `true` at once
  (device-store `readJson`, live, push, apps-key, relay-secret, connect-keys). All 7 new rows fail:
  identity, pq seed, live, push, publisher key (`windows-secrets-refused.test.ts`), plus
  `relay-secret.test.ts` and `connect-keys.test.ts`. Each row reads one store only, so each red
  pins its own caller. After restoring, the tree was byte-identical.
- **Finding 2, read-highlight part FIXED and verified.** I put the cache key back to `${mode}`:
  «a colour-level change is never served stylers built for the old level» fails; restored, it
  passes. `render-lines` still passes.
- **Finding 2, still OPEN.** S6 rows 40–45 (the desktop dead-child timeouts, `not_armed`, `main`
  hideExtra, `pair` late-'y') have no confirmed cause. S7 has not run: no fresh `core.symlinks=true`
  clone, no final serial run on the Windows test PC, no native count after, and the PC clone's
  `node_modules` is still there. The executor has stopped here twice, so the orchestrator should
  decide: either have someone finish S6/S7 on the PC, or split them into their own task and amend
  this doc's «Done when».
- **Finding 3, FIXED (by reading the code; no test can fail the swap off win32).** The typed link
  is built under `<link>.retype` first. If that fails, the link `cp` made is untouched. If `rm` or
  `rename` fails, the temp link is removed and the untyped link is re-created. An existing
  `<name>.retype` entry makes the first `symlink` fail with EEXIST, so the link stays as `cp` made it.
  Nothing is lost.
- **Finding 4 (NIT), skipped.** The executor's reason holds.
- **Gate (Mac):**
  - `bun run lint` clean; `bun run typecheck` clean.
  - Touched files: 251 pass / 0 fail.
  - Full `bun run test`: 7 fail + 1 error, all 5 s / 20 s / 60 s timeouts in files this round does
    not touch (`attach-run`, `wiring`, `pod-install-dir`, `ssh-dialer`, `kube-auth`,
    `host-execution`). Load average was 8–10 from other work on the Mac and the run took 252 s
    against 112 s in round 1. Re-run alone: 180 pass / 0 fail. My reading: a load flake, not a
    regression.

### Orchestrator decision — Windows absolute paths in config (row 44) (2026-12-07 01:50)

*— orchestrator (claude-opus-5-5), owner-delegated detail*

**IN this branch** — it is exactly this task's mandate («a real Windows product bug → fix it with a red test»): a
Windows user cannot configure ANY absolute `mount.hide` / `mount.hideExtra` / `tools.writableDirs` path today.
Conditions:
- platform-aware, in ONE pure helper reused by both schemas: on win32 accept `X:\`, `X:/` and UNC `\\server\share`
  roots (and keep `~` / `~/`); on POSIX the accepted set is UNCHANGED (a `C:\…` string stays refused there —
  config is per host, never carried to a pod: check `key-docs` `carried` for these keys and say so);
- follow the value through: the mount plan (`hide`/`hideExtra`) and the writable-dirs confinement must handle the
  win32 path (case, separators, 8.3 via the S3 `canonicalRealpath`) — `tools.writableDirs` is a security boundary:
  a Windows path must never widen what is writable beyond the named directory (red-team it: `C:\x` vs
  `C:\x-evil`, `c:\X` vs `C:\x`, trailing separators, a UNC path);
- red first on the PC (row 44 + new unit rows for the helper on both platforms), mutation shown, POSIX tests
  unchanged and green;
- the error message names the accepted forms for the host's platform.

### Round 3

*— claude-opus-5-5, 2026-12-07* (executor fix `7716bdc3`; `HEAD` `0d54eb2b` is only the orchestrator's row-44 note)

**Verdict: REQUEST-CHANGES.** What `7716bdc3` changes is correct and its tests are non-vacuous. The
branch is still not done, because of two rows below.

- **Rows 40–42, `desktop-link` dead child: FIXED, verified.** Two mutations, each reverted with
  `git status` clean afterwards:
  - **`swallow` turned into a no-op:** «a write to a dead pipe that rejects later is never an
    unhandled rejection» fails on the EPIPE rejections; the rest of the file passes (21/1).
  - **The grace made unable to win the race:** «a stdout that never ends does not hold the exit's
    failure hostage» fails with `hung` at 3 s (21/1).
- **Old reader after the grace:** a reader left behind by a dead child cannot settle a new call.
  Ids are link-wide and only ever increase (`nextId`, `desktop-link.ts:270`), and the old ids were
  already failed and removed.
- **Row 45, `pair` late 'y': FIXED (timing in the test only).** The timer still never fires, so
  only the clock can refuse; the property is unchanged. `pair.test.ts` passes.
- **S7: DONE.** The executor reports a fresh `core.symlinks=true` clone and a serial run there:
  25031 pass / 6 fail (baseline 50 fail). I did not re-run it on the PC.
- **Still open:**
  1. **MEDIUM, row 44:** the orchestrator's 01:50 decision says to fix it in this branch
     (platform-aware absolute-path helper for `HidePathSchema` / `WritableDirSchema`,
     `config/src/schema.ts:332,339`, red-teamed for `writableDirs`). It is not implemented yet.
  2. **MEDIUM, row 43, `desktop-actions-e2e` `not_armed`:** the cause is still unconfirmed, and the
     plan's «Done when» needs an outcome for every row. Either a confirmed cause and fix, or an
     explicit STOP or split with the PC evidence.
- **LOW, `DESKTOP_DRAIN_GRACE_MS` = 250 ms:** this weakens the old «a reply already in the pipe WINS
  over the exit» rule from always to «within 250 ms». It is acceptable: at exit at most a pipe
  buffer is left to read. But under heavy load a reply that was really sent could come back as
  «stopped». Worth one line in the plan's failure modes.
- **Gate (Mac):**
  - `bun run lint` clean; `bun run typecheck` clean.
  - desktop-link, desktop-actions-e2e, pair, desktop-cmd, desktop-helper-contract, e2e-desktop:
    98 pass / 11 skip (the opt-in real-helper contract) / 0 fail.
  - Full `bun run test`: 25170 pass / 24 skip / 1 fail. The fail is
    `oneshot-session.test.ts` «10: an MCP tool is in the first request», a 10 s timeout under load
    in a file this change does not touch; alone it gives 12/0.

## Review

### Round 4

*— claude-opus-5-5, 2026-12-07* (diff `main...2b6bcabb`; no executor commit since Round 3, working tree clean)

**Verdict: REQUEST-CHANGES.** The code is the same as in Round 3, so none of the three Round-3 items is done:
- **MEDIUM, row 44:** the orchestrator's 01:50 decision is not implemented. `config/src/schema.ts:328-341` still
  refuses every non-`/` absolute path, so on win32 a `C:\…` or a UNC path in `mount.hide`, `mount.hideExtra` or
  `tools.writableDirs` fails at config load. Still missing: the helper, the red row on the PC, the writableDirs
  red-team and the error message for each platform.
- **MEDIUM, row 43 `desktop-actions-e2e` `not_armed`:** no confirmed cause, no fix, no STOP or split with PC evidence.
- **LOW, carried over:** the `DESKTOP_DRAIN_GRACE_MS` line is still missing from `### Failure modes`.
- **Gate (Mac):** `bun run lint` is clean and `bun run typecheck` is clean. desktop-link, desktop-actions-e2e and
  `packages/config` pass 633/0. I did not re-run the PC or the e2e gate, because no code changed. The PC clone has
  no `node_modules`. The privacy grep of the diff found no IP, user name, host name or key path.

### Round 2

*— claude-opus-5-5, 2026-12-07* (executor commits `6c085df9` + `babadfba`, which answer Round 4)

**Verdict: PASS.**
- **Row 44 — FIXED, verified on the Mac.** `isAbsoluteConfigPath` / `isHomeOrAbsoluteConfigPath` (`core/src/platform/paths.ts:154-168`)
  give one accepted set for each platform, and POSIX is unchanged. `~\` on win32 is expanded by `expandHomeTilde`
  (`paths.ts:132`), so a `~\x` hide is never left as a literal relative path. Three mutations, each reverted
  (`git status` clean after):
  - The device-path guard dropped from the UNC regex: the win32 row fails.
  - The `~\` form dropped: the `~` row fails.
  - The schema hard-coded to `"win32"`: `mount.test.ts` fails on the Mac.
  - The red rows on the PC (`mount.test.ts`, 2 fail on the old schema) and the `writableDirs` red-team on the PC
    (case, separator, `-evil` sibling, UNC fails closed, drive/share root dropped) are the executor's report. I
    did not re-run them on the PC. The `posix-only` pin for `confinement.test.ts` (2) passes.
- **Row 43 — explicit STOP and split**, with evidence from three new categories on the PC (pipe, fixture with raw
  lines, preload off). That is acceptable under the «Done when» rule.
- **`DESKTOP_DRAIN_GRACE_MS`:** the failure-mode line is there, and it states the retry rule (read-only ops retried
  once, acting ops never retried).
- **LOW:** neither `fix/windows-desktop-link-test-stall` nor `fix/windows-ws-backpressure` is in `TODO.md` yet
  (an orchestrator step, carve-out). The doc has two `## Review` headings.
- **Gate (Mac):** core platform-paths, `packages/config`, exec confinement, posix-only and cli main: 817 pass /
  0 fail. `bun run lint` is clean and `bun run typecheck` is clean.
