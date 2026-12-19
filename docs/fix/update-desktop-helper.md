# fix/update-desktop-helper — `tentacle update` also replaces the installed helpers

> **Status:** implementation (APPROVED, owner delegated the details 2026-12-19)
> **Branch:** `fix/update-desktop-helper`
> **Size:** M · **Blast:** cross-module (`packages/cli` update + say codes; reads, never edits, `DESKTOP_HELPER_PROTOCOL` of `packages/tools`) · **Suited:** DeepSeek executes; Sonnet reviews in a fresh context (no §7 invariant touched)
> **Changelog:** `changelog.d/update-desktop-helper.fixed.md`

## Context

*— claude-sonnet-5-5, 2026-12-19*

`tentacle update` replaces tentacle and the two Linux pod binaries only
(`packages/cli/src/update.ts:1-9`, commit at `:459-477`). The helpers that sit
next to tentacle — the desktop helper (Mac, Windows) and the Mac voice helper —
are updated only by the installer (`scripts/install.sh:264-270`,
`scripts/install.ps1:317-319`). So a fix that lives in a helper (0.15.0: the
Windows window scope) does not reach someone who runs `tentacle update`. Wanted
(owner 2026-12-19): `update` also replaces the helpers **already installed**,
with the SAME SHA256SUMS check, says when the OS asks for permissions again,
and a helper failure never breaks the update of tentacle.

**Repro** (to run on current `main` before any edit, scratch in
`.tentacle/tmp/update-desktop-helper/`): the new tests below, written first —
a temp install dir holding a fake `tentacle` plus a fake `tentacle-desktop`
whose `--version` prints the OLD version, a fake release serving a newer CLI and
`tentacle-desktop-darwin`. On `main`: `runUpdate` exits 0 and the helper file is
byte-for-byte unchanged. The executor pastes that output here.

## Implementation

*— claude-sonnet-5-5, 2026-12-19*

### Load-bearing assumption

**The installers already define the contract, and `update` can run it after the
CLI lands without a second code path.** Proven:

- Assets and checksum: macOS desktop `tentacle-desktop-darwin`
  (`scripts/install.sh:129`), Windows `tentacle-desktop-windows-<arch>.exe`
  (`scripts/install.ps1:150`), macOS voice `tentacle-voice-darwin`
  (`install.sh:85`); the digest is the one in the SAME release's SHA256SUMS
  (`install.sh:70-77,150`, `install.ps1:152,178`), which `update.ts` already
  fetches once per tag (`update.ts:392-403`, `fetchSha256Sums`).
- Never fatal: every helper path prints one line and returns
  (`install.sh:119-120`, `install.ps1:146-148,201-205`).
- Not rewriting an identical file: desktop = `--version` equals
  `tentacle-desktop <cli version> protocol 5` (`install.sh:139`,
  `install.ps1:159-170`); the voice installer has no such check
  (`install.sh:84-116`) and its `--version` is `tentacle-voice protocol N`
  without a version (`native/voice-mac/.../TentacleVoice.swift:795-798`).
- Replace without breaking a running helper: POSIX rename keeps the old inode;
  Windows renames the image aside (`replaceExecutable`,
  `packages/cli/src/self-replace.ts:47-72`; `sweepAsides` `:85-106`,
  `isAside` by `base`, `update-plan.ts:133-139`). The installer reuses the same
  commit for the helper (`install.ps1:193`).

### Preconditions

- Where the CLI looks for the helper: beside the running `tentacle`, then
  `<configDir>/desktop/bin/` (`desktop-link.ts:260-266`); voice: `helperPath`
  config, beside `tentacle`, `<configDir>/voice/bin/` (`voice-spawn.ts:55-66`).
  The installers write only the beside-`tentacle` one (`install.sh:114,163`).
- The helper protocol is checked by the CLI at probe: a different protocol →
  `helper protocol X, tentacle speaks N`, desktop control not offered
  (`desktop-wire.ts:921-928`, constant `:38`). A stale helper therefore never
  acts wrongly; it just goes dark — which is what this fix cures.
- **Trap (the process is the OLD one):** on a CLI move, the code that runs
  after the CLI rename is still the OLD binary (POSIX keeps its inode, Windows
  runs from the aside), so its compiled `DESKTOP_HELPER_PROTOCOL` is the OLD
  number. It must NOT be used to validate the NEW helper when the CLI moves.
- Macs: an ad-hoc signed helper is keyed to its own hash, so a replaced helper
  loses its TCC grants (`install.sh:122-127`); the grants are Screen Recording
  and Accessibility (`desktop-setup-view.ts:24-26`; the pane text
  `SETTINGS_LINE` `:21`), re-done by `tentacle desktop setup`
  (`desktop-cmd.ts:232`). The voice helper's Microphone grant belongs to the
  terminal app (`setup-status-view.ts:36-37`), so replacing it loses nothing.
- Install lines per platform to reuse: `DESKTOP_INSTALL_UNIX/WIN`,
  `VOICE_INSTALL` (`setup-status-view.ts:34-36`).
- `main.ts:1361-1376` is the only caller; `deps` already has `execPath`,
  `platform`, `arch`, `fetch`, `runVersion`, `rename`, `say`.
- Seams for tests: temp install dir, `fetch`, `runVersion`, `rename`, `chown`
  (`update.ts:49-86`); nothing touches the real `~/bin` or `~/.config`.

### Design

One new pass, **after the CLI commit**, in its own function, wrapped so it can
never throw out of `runUpdate`.

**Decisions** (#### Orchestrator decisions — recommended option taken, none
weakens a §7 trust rule: the helper is verified against the same release's
SHA256SUMS exactly like the CLI, and is run only with `--version` before the
commit, as the CLI is, `update.ts:444-456`):

1. **Only what is already installed.** A helper file that does not exist in
   `dirname(execPath)` is never created; the other candidate dirs
   (`<configDir>/{desktop,voice}/bin`, config `helperPath`) are dev/source
   placements and are left alone. Which helpers exist by platform: darwin →
   `tentacle-desktop`, `tentacle-voice`; win32 → `tentacle-desktop.exe`; linux →
   none.
2. **Order: pods → tentacle → helpers.** tentacle first, because the helper
   pass is best effort and must not hold up (or roll back) the CLI commit
   (`update.ts:459-477` stays untouched). A half-done update is safe either way:
   new CLI + old helper, or old CLI + new helper, both end in the protocol
   refusal above (visible, not wrong), and re-running `tentacle update`
   converges, because the helper is judged by its OWN version against the
   CLI's final version, also when the CLI is already current.
3. **Helper target version = the CLI's final version** (`plan.self ??
   deps.appVersion`, like pods, `update-plan.ts:181`), fetched from that tag's
   SHA256SUMS. This makes downgrade (`--version` older) pair the helper of that
   release; `ahead` fetches nothing (same reason as pods, `update.ts:300-306`).
4. **Desktop, kept check (pure, `update-plan.ts`).** Parse the first line of
   `<helper> --version`: `tentacle-desktop <version> protocol <n>`. Kept iff
   `<version> === final`. When the CLI does NOT move, also require
   `n === DESKTOP_HELPER_PROTOCOL` (running code is the final code); when it
   moves, accept any integer `n` (trap above). Same rule for the staged
   download: its line must name `final`, else "reports X, this tentacle is Y"
   (`install.sh:166-168`), nothing committed. A helper that does not run (old
   macOS, killed, unreadable) is treated as stale and replaced.
5. **Voice, kept check.** No version in its `--version`, so compare the
   installed file's SHA-256 with the release's listed digest: equal → kept
   (nothing written, nothing re-asked); different → replace. The staged file
   must answer `tentacle-voice protocol …` (`install.sh:106-107`).
6. **Failure → one line, exit code unchanged (0).** Per helper, a
   `say.warning("update.helper_skipped", …)` on stderr: `what` = `Couldn't
   replace <name>`, `why` = the reason (download failed, checksum mismatch with
   expected/got, does not run on this machine, reports a different version,
   rename/aside refused or the file is in use), `next` = the platform installer
   command from `setup-status-view.ts`. Asset not in the SHA256SUMS (older
   release): an `info` line `<name> not in <tag>; kept` — never a failure
   (`install.sh:86-89`). A 404 or other fetch error of SHA256SUMS: one warning
   for all helpers; the CLI is already installed.
7. **Helper in use.** Mac: the rename over the file is atomic and the running
   helper keeps its old inode; the daemon keeps talking to the old one until it
   restarts → the replaced-line ends `restart tentacle daemon to use it`
   (`desktop-cmd.ts:232`). Windows: `replaceExecutable` renames the running
   `.exe` aside (`self-replace.ts:47`); the aside is swept by `sweepAsides(dir,
   "tentacle-desktop.exe")` at the start of the next update
   (`update.ts:139-143` extended with the helper's base); if the rename aside
   itself fails (locked, AV), that is decision 6's warning with `close
   tentacle daemon and retry`.
8. **Permissions, only when really replaced and only on the Mac.** After a
   replaced `tentacle-desktop` on darwin: info line (stderr, dim) `tentacle-desktop
   replaced: macOS asks again — switch Screen Recording and Accessibility on for
   tentacle-desktop (tentacle desktop setup), then restart tentacle daemon`.
   Not printed when kept, skipped, failed, on Windows (no per-binary grants:
   only the restart hint), nor for voice (the grant is the terminal's).
9. **`--check`**: read-only. Reports an installed desktop helper's state in the
   report block (`  tentacle-desktop: 0.14.2 → 0.15.0` or `up to date`) and a
   stale one makes the exit code 10, like a stale pod
   (`update.ts:307-309`). It spawns only the installed helper's `--version`
   (`deps.runVersion`), downloads nothing. Voice has no cheap verdict without
   SHA256SUMS, so it is not in `--check` and does not drive exit 10.
10. **A real run when tentacle is current** no longer returns at
    `update.ts:310`: the helper pass still runs (a helper that was left stale
    by an older `update`). It fetches nothing when no helper is installed or
    all are kept (voice excepted: one SHA256SUMS fetch to compare, only when
    `tentacle-voice` exists).
11. **Package-managed tentacle** (scoop/winget, `update.ts:313-333`): the helper
    beside it is NOT replaced (the install dir is the manager's; the hint
    already names its command). Pods behave as today.
12. **Voice of the messages**: docs/feat/cli-voice.md — a `Warning · …` / `⎿ …`
    / dim next-line via `say.warning`, a dim `say.info` for the notices; the
    result line grows only when something was replaced: `…; helpers
    tentacle-desktop → 0.15.0` (`update.ts:478-480`). New codes
    `update.helper_skipped`, `update.helper_replaced` go into `SAY_CODES`
    (`say.ts:122-124` neighbours).

### Files

Dependency order:

1. `packages/cli/src/update-plan.ts` — pure: `helperAssets(platform, arch)`
   (which helper names/assets exist on this OS), `desktopVerdict(line, final,
   protocol | undefined)` (`kept | stale | foreign`), `planUpdate` takes the
   stale-helper list so `status` can be `update` (decision 9–10).
2. `packages/cli/src/say.ts` — two codes in `SAY_CODES`.
3. `packages/cli/src/update.ts` — `removeStaleTemps` regex and aside sweep for
   the helper names (`TEMP_RE` is `^\.tentacle-bun-…`, `:104`: widen to
   `tentacle-(bun|desktop|voice)`), the helper report lines, the helper pass
   after `:477`, the result line, the early return at `:310`. Stage with the
   existing `stage()` (`:404-420`; `.exe` suffix rule extended to the helper's
   `.exe`); commit with `replaceExecutable` (`:475`).
4. `changelog.d/update-desktop-helper.fixed.md` — one bullet.

NOT touched: `scripts/install.*`, `native/`, `packages/tools`, anything
`desktop*`/`voice*` (other branches); `packages/tools` is read for the constant
only.

### Failure modes

- Helper download fails / checksum mismatch / not listed / does not run /
  reports another version → one line, helper file untouched, temp removed,
  exit unchanged; re-running converges.
- SHA256SUMS fetch fails after the CLI landed → one warning, CLI stays new.
- Rename fails on Windows (locked) → `replaceExecutable` rolls back or names
  the aside (`self-replace.ts:62-71`); never silent.
- Crash between CLI commit and helper commit → new CLI, old helper: protocol
  refusal until the next `tentacle update` (helper judged by version → replaced).
- Empty / odd `--version` output (no output, garbage, extra lines, a
  `tentacle-desktop` line with a non-integer protocol, `tentacle-desktop 0.15.0`
  without a protocol) → `stale` for the installed one; `foreign` for the staged
  one.
- A directory or a non-executable named `tentacle-desktop` → treated as "not a
  helper": not replaced, one warning.
- Downgrade to a tag without the helper asset → kept + info line.
- `--check` and `ahead`: no downloads, no writes.
- Sudo: the replaced helper gets the same `chown` as the pods
  (`update.ts:466-471`) when it lives in a dir the user owns.

### Tests

Red first on `main`, in `packages/cli/test/update.test.ts` (existing fake
release/`fetch`, temp dirs, `runVersion` keyed by path) and
`update-plan.test.ts` (pure):

1. Mac: old desktop helper + newer CLI → helper bytes replaced, the CLI
   renamed BEFORE the helper, result line names it, stderr has the permission
   line (Screen Recording + Accessibility + restart daemon).
2. Helper kept (right version and protocol) → no download of it, no
   permission line. Same bytes: voice digest equal → kept; different → replaced.
3. No helper installed → none created, no request for its asset.
4. Failure table, each one asserts: helper untouched, exit 0, one warning
   with the installer command, CLI new — checksum wrong, download 404, asset
   not in SHA256SUMS (info, not warning), staged `--version` fails, staged
   reports another version, `foreign` line variants (empty, extra lines,
   `protocol x`).
5. **The trap:** CLI moves and the new helper prints a protocol number ≠
   `DESKTOP_HELPER_PROTOCOL` → still installed (red if the running constant
   is used).
6. CLI current + stale helper → helper replaced, tentacle untouched; `--check`
   → exit 10 and nothing written/downloaded; `ahead` → nothing fetched.
7. `--version` downgrade pairs the older release's helper.
8. Windows (platform seam, existing `describe` at `:524`): old `.exe` renamed
   aside, new one in place, no permission line, only the restart hint; rename
   refused → warning, old helper back; the aside of the helper is swept next
   run, a fresh helper temp is kept (`:265` pattern).
9. scoop/winget path: helper not replaced.
10. `sudoOwner` chown covers the helper.
11. Pure: `desktopVerdict` table incl. protocol undefined/number; `helperAssets`
    per platform/arch (linux none; win32 arm64 asset name).
12. Non-vacuity by mutation (each from a `cp` backup): helper pass before the
    CLI rename; running constant used for a moving CLI; permission line printed
    on kept → the respective test fails.

No multi-client journey (one principal, no wire change): the cross-cutting rule
here is the helper protocol refusal, pinned by test 5.

## Execution

*— claude-sonnet-5-5, 2026-12-19*

**Load-bearing check re-run:** passed. The asset names, SHA256SUMS, `fetchSha256Sums`, `replaceExecutable`/`sweepAsides` seams and the `DESKTOP_HELPER_PROTOCOL` import are as cited.

**As built, in order**
1. `update-plan.ts`: `helperAssets`, `desktopVerdict`, `PlanInput.staleHelpers`, `UpdatePlan.helperTargets` (empty when `ahead`; any stale helper makes `status` `update`).
2. `say.ts`: `update.helper_skipped`, `update.helper_replaced` (also pinned in `say.test.ts` and listed in `docs/guide/scripting.md`, which a test requires).
3. `update.ts`: `TEMP_RE` widened to `bun|desktop|voice`, the Windows aside sweep now also covers the helper file names; before the report, the installed helpers are found beside `execPath` (a non-file gets one warning) and the desktop one is probed with `runVersion` (a failing probe counts as stale); the `helpers (<dir>):` report block and `--check` exit 10; a current tentacle with an installed voice helper no longer returns early; a package manager turns the pass off; the pass runs after the CLI rename; the result line gains `; helpers <file> → <version>`.
4. `changelog.d/update-desktop-helper.fixed.md`.

**Drift from the plan**
- Tests are in a new file `packages/cli/test/update-helpers.test.ts` (a compact copy of the fake release), not appended to `update.test.ts`; the pure ones are in `update-plan.test.ts`.
- Red-before-green was not shown on `main` (the tests were written after the code, there is no stash/checkout here). Red is shown by neutralising the pass (mutation `off` below).
- A directory named like a helper → warning, not replaced. A non-executable regular file counts as «does not run» → stale → replaced (decision 4 wins over the Failure-modes line «non-executable → not a helper»).
- The sudo chown of a replaced helper happens only when the install dir is owned by the sudo user (`stat(installDir).uid`).
- `update.helper_replaced` is only the desktop line (permission on Mac, restart hint on Windows); voice is shown by the result line.
- A stray copy of the new test file was written by mistake into the main checkout (`packages/cli/test/update-helpers.test.ts` under the repo root, untracked); it could not be removed from here — the orchestrator should delete that untracked file.

**Evidence**
- `bun test packages/cli/test/update packages/cli/test/say packages/cli/test/changelog`: 109 pass, 0 fail. New: 28 tests (T1–T10 incl. the failure table, trap, Windows, managed) + 3 pure.
- Mutations (backup, run `update-helpers.test.ts`, restore): `off` (pass disabled) → 14+ red (T1, voice, the whole T4 table…); helper pass moved BEFORE the CLI rename → T1 red; running `DESKTOP_HELPER_PROTOCOL` used for a moving CLI → T5 (installed helper with the new protocol) red; permission line printed on a kept helper → T2 red. All restored, 75 pass in the three update files.
- biome on the touched files: clean. `tsc` on `packages/cli` shows only pre-existing errors in unrelated test files (`a2a-wiring`, `serve-mcp-e2e`).

**Not done / unverified:** the live use (a real Mac/Windows `tentacle update` replacing a real helper) is not reachable here; the task stays in `execution` until the owner runs it. The full gate is the orchestrator's script.

## Review

**Verdict: APPROVE-WITH-NITS** (no HIGH/MEDIUM found).

- Gate: `update-helpers`, `update-plan`, `say`, `update` tests 102 pass / 0 fail; `bun run lint` clean; `bun run typecheck` clean. Full `bun run test` not re-run.
- Privacy: no IP, user name, host or key path in the diff (the `gmeghnag/tentacle` repo slug is already on main).
- Contract checked against the sources: the desktop `--version` line format matches `native/desktop-mac/.../main.swift:24` and `native/desktop-win/src/wire.rs:30`; the helper step runs after the CLI commit and its failures are caught; the managed-install branch disables helpers.
- Attacks tried: the old-process protocol trap (protocol is judged only when the CLI does not move); the helper pass throwing out of `runUpdate` (everything sits in try/catch, temp cleaned); the `ahead` status (no fetch, no replace). All held.
- NOT done: mutation non-vacuity — the sandbox refused to run the mutation script, so the tests' non-vacuity is unverified. The live use on a real Mac/Windows helper is not recorded here.
- Nits: with a package-manager install the report still prints `x → final` for a stale desktop helper that is then not replaced. A current tentacle with a voice helper downloads SHA256SUMS on every run (decision 10).

*— claude-opus-5-5, 2026-12-19*
