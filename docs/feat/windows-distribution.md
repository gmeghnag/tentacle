# feat/windows-distribution — Windows `.exe` releases, `install.ps1`, scoop/winget, self-update

> **Status:** implementation (APPROVED — orchestrator decisions below, owner-delegated)
> **Branch:** `feat/windows-distribution`
> **Size:** M · **Blast:** cross-module · **Suited:** Opus plan/review, DeepSeek exec; native red/green on the Windows PC
> **Changelog:** `changelog.d/windows-distribution.added.md`

Type: feat · Size: M · Blast: cross-module · Suited: Opus plan/review

## Context

*— claude-opus-5-5, 2026-12-01*

Slice W11 of `docs/eval/windows-support.md:367` (owner 2026-12-01): native
Windows needs a way to be installed and updated. Today there is none:

- `laptopAsset` refuses win32 (`packages/cli/src/update-plan.ts:81-88`), so
  `tentacle update` cannot run on Windows (it throws at `update.ts:236`).
- `build.yml` builds only linux/darwin (`.github/workflows/build.yml:38-43`) and
  the release checksum loop demands only those assets (`build.yml:181-186`). The
  Windows compile exists only as a CI smoke in `test.yml:81-98`, never released.
- There is no `install.ps1` (only `scripts/install.sh`, POSIX, refusing any OS
  but Darwin/Linux at `install.sh:200`).
- `update` commits the new CLI with a plain `rename(temp, execPath)`
  (`update.ts:400-402` → `commitDownload`, `pod-binary-download.ts:205-207`).
  On Windows that **fails** on the running image (probe below, step 1: `EPERM`).

Constraints: nothing is published or pushed (release wiring + local dry runs
only). Owner decisions already taken: Git Bash is the shell, and `install.ps1`
**offers** `winget install Git.Git` when Git is missing — asked, never silent
(`windows-support.md:309-310`); code signing: unsigned beta, Azure Trusted
Signing or an OV cert before a public Windows release (`windows-support.md:316-318`).
The config dir stays `%USERPROFILE%\.config\tentacle` (`windows-support.md:311-313`).

Also W11's share of the native baseline (`.tentacle/tmp/windows-recount/TRIAGE.md:35`):
3 fails — `cli/pod-binary-build` ×2 (a host build without target writes
`<outfile>.exe` on win32; the test reads `<outfile>`,
`packages/cli/test/pod-binary-build.test.ts:344-345,355-356`) and `cli/update` ×1.

**Repro** (2026-12-01, worktree at `f09166a2`, macOS; `.tentacle/tmp/windows-distribution/repro.ts`):

```ts
import { existsSync, readFileSync } from "node:fs";
import { laptopAsset } from "../../worktrees/windows-distribution/packages/cli/src/update-plan.ts";
const WT = "../../worktrees/windows-distribution";
try { console.log(laptopAsset("win32", "x64")); } catch (e) { console.log("laptopAsset:", (e as Error).message); }
const yml = readFileSync(`${WT}/.github/workflows/build.yml`, "utf8");
console.log("build.yml windows target:", /bun-windows/.test(yml));
console.log("install.ps1 exists:", existsSync(`${WT}/scripts/install.ps1`));
```

```
laptopAsset: no tentacle release for win32/x64 (darwin|linux × x64|arm64)
build.yml windows target: false
install.ps1 exists: false
```

**Native probe** (orchestrator, 2026-12-01 07:58, Win11 AMD64, Bun 1.4.5,
PowerShell 5.1.26100; `rename-probe.ts` copies `bun.exe` to `t.exe` and
`new.tmp`, spawns `t.exe` sleeping 20 s, then; output verbatim from
`.tentacle/tmp/windows-distribution/probe-output.txt`):

```
1 rename new.tmp OVER running t.exe: EPERM
2 unlink running t.exe: EFAULT
3 rename running t.exe ASIDE to .t.exe.old: OK
4 rename new.tmp INTO t.exe: OK
5 unlink aside .old while running: EFAULT
6 new t.exe runs: 1.4.5
7 child alive after swap: true
8 unlink aside .old after exit: OK
9 aside gone: true
winget: True · scoop: False · git: True · arch: AMD64
```

## Implementation

*— claude-opus-5-5, 2026-12-01*

**APPROVED** (owner delegated the details; every choice is the recommended
option under *Orchestrator decisions*; none weakens an AGENTS §7 rule —
distribution touches no pod, broker, session or protocol path).

### Load-bearing assumption

**A running `.exe` can be renamed aside and a new file renamed into its name,
and the running process survives** — probe steps 3, 4, 6, 7 OK; the direct
rename over it fails (step 1 EPERM), which is exactly what `update.ts:401`
does today. The aside cannot be deleted while any process runs from it
(step 5) but can after (step 8). Everything below stands on these five lines.

### Preconditions

- `update` is already staged-then-commit: every temp is verified (SHA-256) and
  the new CLI must answer `--version` with the target before any rename
  (`update.ts:367-385`); the CLI is renamed LAST (`update.ts:387-403`); temps
  are removed on any failure (`update.ts:411-415`). The Windows change only
  replaces the last rename.
- The new CLI is staged **next to** `execPath` (`update.ts:247,370`), so the
  aside and the commit are same-volume renames.
- `execPath` is `process.execPath` (`main.ts:1036`); the marker guard refuses to
  overwrite anything that is not this tentacle (`update.ts:289-296`) — kept.
- Stale temps are swept by `TEMP_RE` (`update.ts:93,102-122`); the asset name
  is the only input to the temp name (`pod-binary-download.ts:145`).
- A Windows-target compile writes `<outfile>.exe` (`scripts/binary-outfile.ts:14-17`);
  `bun run compile` with `TARGET=bun-windows-*` works on `windows-latest`
  (`test.yml:81-98`, green in CI per `docs/feat/windows-ci.md`).
- `defaultSudoOwner` is `null` on win32 (`process.getuid` undefined, `update.ts:84`).
- Release checksums are `sha256sum tentacle-*` (`build.yml:186`), parsed by
  `parseSha256Sums` (`pod-binary-download.ts:40-56`) — a `.exe` name is fine.
- `ci-workflow.test.ts:223-240` already pins build.yml's asset loop for the
  desktop helper: the same pattern pins the Windows assets.

### Orchestrator decisions

- **D1 Asset names:** `tentacle-bun-windows-x64.exe`, `tentacle-bun-windows-arm64.exe`
  (the existing `tentacle-<bun target>` scheme + `.exe`, which winget
  `portable` and scoop `bin` expect). Rejected: a `.zip` (one more extract step,
  no benefit for a single file).
- **D2 Build on `windows-latest`**, both arches, x64 smoked natively (`smoke: true`),
  arm64 not (`smoke: false`); compile step `shell: bash`. Rejected: cross-compile
  on ubuntu (no native smoke of the shipped file).
- **D3 Rename-aside** in a new pure-ish module `packages/cli/src/self-replace.ts`:
  on win32 → rename `execPath` to a UNIQUE aside `.<base>.<12 hex>.old` in the same
  dir, rename the temp in; if the second rename fails, rename the aside back
  (rollback); if THAT fails, the error names both paths and the one-line restore
  command. POSIX keeps the single rename (unchanged behaviour). Unique names, so
  an aside still held by another running old tentacle never blocks the next update.
- **D4 Aside sweep:** best-effort, silent, at the start of `update` (with
  `removeStaleTemps`) and at every win32 CLI start of a compiled build (fire and
  forget, no output — §7 "never write raw to the terminal"). An aside in use
  fails to unlink (`EFAULT`/`EPERM`/`EBUSY`) and is skipped. Rejected: sweep only
  in `update` (a ~100 MB file would stay until the next update).
- **D5 Win32 temp names end in `.exe`:** `.<asset>.<hex>.tmp` would be spawned by
  `runVersion` (`update.ts:374`) with a `.tmp` extension; whether libuv/CreateProcess
  run it is unproven (the probe spawned only after the rename). Stage as
  `.<asset-without-.exe>.<hex>.tmp.exe` on win32 (an optional `tempSuffix` in
  `DownloadAssetOptions`); `TEMP_RE` accepts both shapes.
- **D6 Package-managed installs:** a pure `installManager(execPath)` →
  `"scoop" | "winget" | null` (case-insensitive path segments `\scoop\apps\`,
  `\WinGet\Packages\`, `\WinGet\Links\`). When managed and the plan moves the CLI:
  the CLI is NOT replaced; `update` prints `tentacle is managed by <m>: run
  <scoop update tentacle | winget upgrade tentacle>` on stderr and still fills the
  pod binaries at the CURRENT version (re-plan with `target = current`). `--check`
  keeps its exit 10 (informative). Rationale: a package manager owns its file;
  overwriting it desyncs its records.
- **D7 `install.ps1`** (PowerShell 5.1-compatible, `scripts/install.ps1`), mirroring
  `install.sh`'s contract and env vars: `TENTACLE_VERSION`, `TENTACLE_INSTALL_DIR`
  (default `%USERPROFILE%\.local\bin`, same as install.sh — one doc),
  `TENTACLE_DOWNLOAD_BASE`, `TENTACLE_NO_POD_BINARIES`. Steps: TLS 1.2; arch from
  `PROCESSOR_ARCHITEW6432 ?? PROCESSOR_ARCHITECTURE` (AMD64→x64, ARM64→arm64, else
  refuse); download `SHA256SUMS` + the asset to `.tentacle.install.<pid>.exe` in the
  install dir; `Get-FileHash` verify; run `--version`, prefix `tentacle `, exact
  version when pinned, refuse < 0.1.0; commit with the D3 rename-aside (rollback),
  sweep old asides; hand-off `tentacle.exe update --version v<installed>` for the
  pod binaries (same as `install.sh:271-276`). Git: if neither `git` nor Git Bash is
  found, ASK `Install Git for Windows now with 'winget install Git.Git'? [y/N]`
  (only interactive; non-interactive or no winget → print the command/URL, never
  install). PATH: if the dir is not on the user PATH, ASK to add it to the USER
  PATH ([y/N]); non-interactive → print the command only. Shipped also as release
  asset `install.ps1` (listed in SHA256SUMS: a version-pinned URL with no domain).
- **D8 Manifests generated, not published:** `scripts/windows-manifests.ts`
  (`bun run windows:manifests --version vX.Y.Z --sums <SHA256SUMS> --out <dir>`),
  pure generators `scoopManifest(...)` / `wingetManifests(...)` → scoop
  `tentacle.json` (`architecture.64bit`/`arm64` url+hash, `bin: tentacle.exe`,
  `checkver: github`, `autoupdate`) and winget 1.9.0 multi-file
  (`gmeghnag.tentacle.yaml`, `.installer.yaml` with `InstallerType: portable`,
  `Commands: [tentacle]`, both arches, `.locale.en-US.yaml`). The release job
  generates them and uploads them as a **workflow artifact only** (not a release
  asset, not pushed anywhere).
- **D9 Signing:** unsigned for the beta (owner Q5). The plan for later is written
  here (below), no signing step is wired.
- **D10 Win32 unwritable hint:** the D5 hint at `update.ts:299-301` names `sudo`;
  on win32 it says to re-run from a terminal with write access to the dir (or
  reinstall with `install.ps1` to the default user dir). No elevation is attempted.

### Design

1. **`update-plan.ts`**: `laptopAsset("win32", x64|arm64)` →
   `tentacle-bun-windows-<arch>.exe`; new pure `installManager(execPath)` (D6),
   `asideName(base, hex)` and `isAside(name)` (D3/D4).
2. **`pod-binary-download.ts`**: optional `tempSuffix` on `downloadVerifiedAsset`
   (default `""`, so every existing caller is byte-identical) (D5).
3. **`self-replace.ts`** (new): `replaceExecutable(temp, execPath, deps)` with
   `deps = { platform, rename, randomHex }`, and `sweepAsides(dir, deps)`. The
   seams make the Windows semantics testable on any host with a fake `rename`
   that throws `EPERM` when the destination "is running".
4. **`update.ts`**: `TEMP_RE` accepts `.tmp.exe`; `stage` passes the win32 suffix;
   the CLI commit (`update.ts:400-403`) calls `replaceExecutable`; `removeStaleTemps`
   also calls `sweepAsides(installDir)`; D6 re-plan; D10 hint. The `deps.rename`
   seam keeps working (it is what `replaceExecutable` uses).
5. **`main.ts`**: on win32 with a compiled build (`APP_RELEASE_VERSION !== "dev"`),
   `void sweepAsides(dirname(process.execPath)).catch(() => {})` at start (D4).
6. **`scripts/install.ps1`** (new, D7). **`scripts/windows-manifests.ts`** (new, D8)
   + `package.json` script `windows:manifests`.
7. **`build.yml`**: matrix `+{target: bun-windows-x64, os: windows-latest, smoke: true, ext: .exe}`,
   `+{bun-windows-arm64, windows-latest, smoke: false, ext: .exe}` (others `ext: ""`);
   compile step `shell: bash`, `mv "dist/tentacle${EXT}" "dist/tentacle-${TARGET}${EXT}"`;
   smoke/upload use the `ext`; release job: copy `scripts/install.ps1` into `release/`,
   checksum loop adds the two `.exe` + `install.ps1`, a step runs
   `bun scripts/windows-manifests.ts` (needs setup-bun) into `manifests/` and an
   `upload-artifact` `windows-manifests`. Header comment updated.
8. **Docs**: `INSTALL.md` gets a "Windows (native, beta)" section (`irm … | iex`,
   scoop/winget once published, SmartScreen "unsigned" note, `update` behaviour).
9. **Test fix-ups**: `pod-binary-build.test.ts:344-356` read
   `binaryOutfile(outfile, undefined, process.platform)`; the third native
   `cli/update` fail is triaged on the PC (expected: fixed by D1; if not, the
   cause goes into Execution).

**Signing plan (for later; needs the owner):**
- Pick ONE: **Azure Trusted Signing** (recommended: cheapest, cloud HSM, no
  token to ship; needs an Azure subscription, a Trusted Signing account,
  identity validation of the owner as individual or org — availability depends
  on country/entity — a certificate profile, and a GitHub OIDC federated
  credential on an Entra app) or an **OV code-signing cert** from a CA (on a
  cloud HSM/KMS, since CA/B rules forbid exportable keys).
- Wiring (a later task): in the `windows-latest` build job, after compile and
  BEFORE upload/checksum, sign with `azure/trusted-signing-action` (or `signtool`),
  then `signtool verify /pa` and re-run `--version` (unverified: that Bun's
  compiled PE stays runnable once signed — check on the first signed build).
- Owner actions: the Azure (or CA) account and validation; repo secrets/OIDC;
  a `gmeghnag/scoop-tentacle` bucket repo; the winget-pkgs PR under their GitHub
  account (first submission needs Microsoft review); a `tentacle.so/install.ps1`
  route. SmartScreen reputation accrues per cert, so even signed builds may warn
  at first.

### Files

1. `packages/cli/src/update-plan.ts` (+ `packages/cli/test/update-plan.test.ts`)
2. `packages/cli/src/pod-binary-download.ts` (+ its test)
3. `packages/cli/src/self-replace.ts` (new) + `packages/cli/test/self-replace.test.ts` (new)
4. `packages/cli/src/update.ts` (+ `packages/cli/test/update.test.ts`)
5. `packages/cli/src/main.ts` (one fire-and-forget line)
6. `packages/cli/test/pod-binary-build.test.ts` (the 2 native fails)
7. `scripts/install.ps1` (new), `scripts/windows-manifests.ts` (new) +
   `scripts/test/windows-manifests.test.ts` (new), `scripts/test/install-ps1.test.ts` (new), `package.json`
8. `.github/workflows/build.yml` + `scripts/test/ci-workflow.test.ts`
9. `INSTALL.md`, `changelog.d/windows-distribution.added.md`

### Failure modes

- **Aside OK, commit rename fails** → rollback renames the aside back; the old
  CLI is intact; temp removed by `finally`. Rollback also fails → error names
  `execPath` and the aside, with `move "<aside>" "<execPath>"`; exit 1. Never silent.
- **Crash between aside and commit** → no `tentacle.exe`, an aside + a temp on
  disk. Converge: the error-free path is `install.ps1` (re-installs); the aside is
  a working old CLI the user can rename back. Documented in INSTALL.md. (The window
  is two same-dir renames.)
- **Aside held by a running old tentacle** (another terminal, the daemon) → its
  unlink fails, skipped; swept at a later start/update. Unique names: a held aside
  never blocks a new one.
- **Two `update`s at once** → each stages its own temp; each aside is unique; the
  later commit wins, same as POSIX today. No lock added (unchanged contract).
- **Package-managed install** → never replaced (D6), pods still converge.
- **`--version` spawn of a `.tmp`** → designed out (D5).
- **Antivirus holds the new file briefly** (`EBUSY`/`EPERM` on the commit rename)
  → rollback path above; the message suggests retrying. No retry loop in this
  task (W7's `fs-atomic` retry is for persistence; reusing it here is debt).
- **install.ps1 non-interactive (`irm | iex` in CI)** → no prompt blocks: Git and
  PATH are printed, never acted on.
- **install.ps1 over a running `tentacle.exe`** → same rename-aside (probe step 1
  would fail a plain `Move-Item -Force`).
- **arm64 asset unsmoked** → it is listed and checksummed; a broken arm64 build is
  caught by `install.ps1`/`update`'s own `--version` check before commit.
- **Manifests vs release drift** → generated from the release's own SHA256SUMS in
  the same job; a missing asset fails the generator (no manifest with a hole).

### Tests

Red before green for each (§9); native red/green on the PC where the property is
Windows-only.

- `update-plan.test.ts`: `laptopAsset("win32","x64"|"arm64")` names the `.exe`
  (red: today it throws, line 55 flips); `installManager` cases (scoop user/global,
  winget Packages/Links, mixed case, plain dir → null); `isAside`.
- `self-replace.test.ts`:
  - **Fake Windows fs** (all hosts): a fake `rename` that throws `EPERM` when the
    target is the "running" path → `replaceExecutable` succeeds with exactly
    [aside, commit] renames. Red: the current commit (`rename(temp, execPath)`)
    against the same fake throws — prove it by calling the old shape through the
    same seam in `update.test.ts` (the "update available" test with the Windows
    fake fs, platform `win32`, fails on current code with EPERM).
  - Commit fails → aside renamed back, original content at `execPath`; both fail →
    error names both paths.
  - **Real running exe** (all hosts, no skip): copy `process.execPath` to
    `t[.exe]`, spawn it sleeping, `replaceExecutable(copy2, t)` → new content in
    place, child alive; after the child exits `sweepAsides` removes the aside. On
    win32 this is the native red (a plain rename gives EPERM, mutation: swap in
    `commitDownload`) / green.
  - `sweepAsides` skips an aside whose unlink throws, removes the others, ignores
    non-aside names.
- `update.test.ts`: win32 platform + managed `execPath` → CLI not replaced, hint
  on stderr, pods filled at current; `TEMP_RE` sweeps a stale `.tmp.exe`; win32
  unwritable hint has no `sudo`; the temp handed to `runVersion` ends in `.exe` on win32.
- `pod-binary-download` test: `tempSuffix` default leaves names unchanged; with
  `.exe` the temp ends `.tmp.exe`.
- `windows-manifests.test.ts`: from a fixture SHA256SUMS, scoop JSON has both arch
  URLs/hashes matching, winget installer YAML has both arches + `portable` +
  `Commands`; a SHA256SUMS missing an asset throws.
- `ci-workflow.test.ts`: build.yml has both windows matrix entries on
  `windows-latest`; the checksum loop demands `laptopAsset("win32", x64|arm64)`
  (imported — one truth) and `install.ps1`; the release job uploads
  `windows-manifests`. Mutation: drop one name from the loop → red.
- `install-ps1.test.ts` — static, runs everywhere (no skip, so no new skip on the
  gate): the asset names it builds equal `laptopAsset(...)`, it honours the four env
  vars, it contains no `Move-Item -Force` onto the target (aside instead), the Git
  offer is behind a prompt (`Read-Host`) and names `winget install Git.Git`.
- **Native dry run on the PC** (pasted in Execution): `install.ps1` against a local
  fake release (`Bun.serve` + `TENTACLE_DOWNLOAD_BASE`, asset = a `bun run compile`
  `tentacle.exe`, `TENTACLE_NO_POD_BINARIES=1`) installs; re-run while that
  `tentacle.exe` runs → rename-aside path, old process alive; `winget validate
  --manifest <dir>` on the generated winget manifests. Scoop is not installed on
  the PC (probe): its JSON is pinned by the unit test only; a `scoop install
  <manifest>` dry run needs the orchestrator to install scoop there (optional).
- Native recount of the 3 W11 fails → 0.

## Execution

*— rits/deepseek-ai/DeepSeek-V4.1-Flash-1017, 2026-12-01* (the executor id
night-task.sh stamps for the DeepSeek path; correct it here if this run used
another model.)

**Load-bearing check, re-run first.** The Context `Repro` (macOS) is unchanged
from the plan: `laptopAsset: no tentacle release for win32/x64` ·
`build.yml windows target: false` · `install.ps1 exists: false`. The
rename-aside assumption was re-run on this host
(`.tentacle/tmp/windows-distribution/probe-load-bearing.ts`, darwin):

```
1 rename new.tmp OVER running t (POSIX-legal, Windows EPERM): OK
3 rename running t ASIDE: OK
4 rename new.tmp INTO t: OK
6 new t runs: 1.4.3
7 child alive after swap: true
8 unlink aside after exit: OK
9 aside gone: true
```

Steps 3/4/6/7/8/9 hold as the plan claims; step 1 is POSIX-legal here, so the
Windows-only `EPERM` half is pinned by the fake-rename tests below (and by the
orchestrator's native probe, `probe-output.txt`, quoted in Context).

**Slices, in the Implementation's order — all DONE.**

1. `packages/cli/src/update-plan.ts`: `laptopAsset` accepts `win32` (→ the Bun
   target word: `tentacle-bun-windows-<arch>.exe`), plus `installManager`,
   `asideName`, `isAside`. RED first: the new `laptopAsset` test failed on the
   current code (`error: no tentacle release for win32/x64`, assertion, not an
   import error); GREEN after.
2. `packages/cli/src/pod-binary-download.ts`: optional `tempSuffix`
   (`DownloadAssetOptions`). RED: `Received: … `.tentacle-bun-windows-x64.exe.…tmp``
   vs the expected `…x64.<hex>.tmp.exe`; GREEN after, and the default name is
   asserted byte-identical (`…x64.<hex>.tmp`).
3. `packages/cli/src/self-replace.ts` (new) + `packages/cli/test/self-replace.test.ts`
   (new, 9 tests, no skips): the win32 [aside, commit] rename sequence with a
   fake `rename` that throws `EPERM` when the destination is the running path;
   rollback restores the old file; rollback-fails names both paths and
   `move "<aside>" "<execPath>"`; `sweepAsides` skips a held aside and ignores
   non-aside names; and a REAL running exe (`process.execPath` copied, spawned)
   survives the swap on this host. The file also pins that the OLD shape
   (`rename(temp, execPath)` under the same fake) throws `EPERM`.
4. `packages/cli/src/update.ts`: `TEMP_RE` takes `.tmp.exe`; `stage` passes the
   win32 suffix for the CLI asset only; the CLI commit is `replaceExecutable`;
   stale asides are swept with the stale temps; D6 (`installManager` → re-plan at
   `target = current`, hint on stderr, pods still filled) and D10 (no `sudo` on
   win32). RED first, 4 new tests failing on current code (the win32 commit
   returns 1 on `EPERM`; the `.tmp.exe` temp is not swept; the hint says `sudo`;
   a winget-managed CLI is replaced). GREEN: `update.test.ts` 30/30.
5. `packages/cli/src/main.ts`: the fire-and-forget `sweepAsides` on a win32
   compiled build (`APP_RELEASE_VERSION !== "dev"`).
6. `packages/cli/test/pod-binary-build.test.ts`: both real-compile tests read
   `binaryOutfile(outfile, undefined, process.platform)` — the file Bun actually
   wrote (a no-op on darwin, the W11 fix on the PC).
7. `scripts/install.ps1` (new, PS 5.1), `scripts/windows-manifests.ts` (new) +
   `scripts/test/windows-manifests.test.ts` (6 tests) and
   `scripts/test/install-ps1.test.ts` (6 static tests, no skip);
   `package.json` → `windows:manifests`.
8. `.github/workflows/build.yml`: both windows matrix entries with `ext`,
   compile `shell: bash` + `mv "dist/tentacle${EXT}" …`, smoke/upload with the
   extension, `install.ps1` copied into `release/`, checksum loop + `sha256sum
   tentacle-* install.ps1`, manifest generation (setup-bun) + the
   `windows-manifests` artifact; header comment. `scripts/test/ci-workflow.test.ts`
   gained the three Windows guards (20/20 green).
9. `INSTALL.md` ("Windows (native, beta)" + the WSL2 wording fixed) and
   `changelog.d/windows-distribution.added.md`.

**Mutation checks (run, then reverted; each restored to green).**

- M1 build.yml: drop `tentacle-bun-windows-arm64.exe` from the checksum loop →
  `(fail) … the checksum loop demands both laptopAsset names and install.ps1`.
- M2 `replaceExecutable`: make it the old plain `rename(temp, execPath)` →
  `(fail) win32: the CLI is renamed aside and the new one committed into its
  name`, plus the three win32 self-replace tests.
- M3 `installManager`: stop recognising `\WinGet\Links\` →
  `(fail) installManager … winget's Packages/Links are recognised` and
  `(fail) a win managed by winget is never replaced`.

**Drift from the Implementation (and why).**

- Scratch dir: the sandbox refuses writes outside the worktree, so the probe
  lives in `<worktree>/.tentacle/tmp/windows-distribution/` (still gitignored by
  `.gitignore:32`) instead of the repo root's.
- `removeStaleTemps(dirs, platform)` sweeps asides in every dir it is given
  (`installDir` + `binDir`) rather than `installDir` only — one extra `readdir`
  on win32, no behaviour change.
- D5's rule is applied to the CLI asset only (the one that is SPAWNED for
  `--version`): `tempSuffix` is passed when the asset itself ends in `.exe`, so a
  Linux pod temp keeps `.tmp` instead of a meaningless `.tmp.exe`.
- The aside sweep in `update` is gated on `deps.platform === "win32"`, keeping
  the POSIX path byte-identical (no extra `readdir`).
- `sweepAsides` returns the names it removed (the tests assert it; `main.ts`
  ignores the promise).
- `install.ps1` detects Git Bash by `git` on `PATH` or the two default
  `Program Files` paths, not by a full Git-Bash probe.
- `laptopAsset` needed one correction the plan's prose hid: the asset says
  `windows` (the Bun target), not `win32` — the first RED→GREEN round caught it.

**Unverified here (no Windows host on this machine):** the native dry run the
plan lists on the PC — `install.ps1` against a local fake release,
`install.ps1` over a RUNNING `tentacle.exe`, `winget validate --manifest`, and
the W11 recount of the 3 native fails. `install.ps1`'s PowerShell 5.1 syntax was
never executed by PowerShell on this host; its shape is pinned statically
(`scripts/test/install-ps1.test.ts`) and the behavioural proof is that dry run.
Also unverified: arm64 (`smoke: false`) is built and checksummed, never run.

## Review

*— claude-opus-5-5, 2026-12-01* (fresh context; same model as the planner, different from the DeepSeek executor)

**Verdict: REQUEST-CHANGES.**

1. **MEDIUM — `scripts/install.ps1:43-46` `Fail` calls `exit 1` under the documented `irm … | iex` entry.**
   `iex` runs the script in the caller's own session, so `exit` closes the user's
   PowerShell window on ANY failure (checksum mismatch, unsupported arch,
   download error, a non-`tentacle` file), and the error message closes with it. Fix: `throw`
   (or a function-scoped `return` from `Main`) and leave the session alone; pin
   "no `exit`" in `install-ps1.test.ts`.
2. **MEDIUM — `install.ps1` has never run** (Execution l.418-423: static test only; the
   planned native dry run, the re-install over a running exe and `winget validate` were all skipped). One
   concrete risk is l.~219: `$LASTEXITCODE` is read after `& $staged --version 2>$null | Select-Object -First 1`.
   In a fresh session `$LASTEXITCODE` is `$null` (so `-ne 0` is true), and a pipeline stopped early by `-First 1`
   may never set it, which would wrongly refuse a good binary. The plan's acceptance needs that dry run on the PC
   before merge.
3. low — `update-plan.ts` `ASIDE_RE` matches any `.<x>.<12hex>.old`, not only
   `.<basename(execPath)>.…`. Every win32 start (`main.ts:814`) deletes such files in a SHARED
   dir (`%USERPROFILE%\.local\bin`). Scope it to the exe's own base.

**Gate (touched files only):** 117 pass / 0 fail across 8 files; `bun run lint` clean; `bun run typecheck` clean.
**Mutation:** forcing the POSIX path in `replaceExecutable` broke 5 tests (update + self-replace), and
`installManager` → null broke the winget test. Both were reverted and `git status` is clean.
**Attacks tried:** a concurrent sweep of an in-flight aside (it is held by the updating process itself, so it
is safe; via install.ps1 it is a narrow race, not reported); `--check` with a managed install (exit 10 is kept);
the release job's manifest step without `bun install` (it imports no deps, so it is OK); the D5 `.tmp.exe` against
`TEMP_RE`/`ASIDE_RE` (they do not overlap). No §7 invariant is touched (no Ink output: the sweep is silent).
**Executor:** followed the plan and was honest about the unverified native part.

### Fix round 1

*— claude-opus-5-5, 2026-12-01* (fix-round executor; the orchestrator's events
log stamps the model for this step, correct it here if it differs)

Both MEDIUMs fixed, the low fixed too, and the native dry run the Review
demanded was finally RUN on the PC — it found a fourth defect the static tests
could not see.

**1. `Fail` no longer calls `exit` (MEDIUM → FIXED).** `scripts/install.ps1:43-49`
writes no stderr line and `throw`s `"tentacle install: error: <text>"` instead:
under the documented `irm ... | iex` entry the text is `iex`'d into the caller's
own session, so `exit 1` closed the window and took the message with it.
RED `scripts/test/install-ps1.test.ts` `no failure path calls exit ...` on the
old script; GREEN after. Native proof on the PC (below), RED then GREEN.

**2. The staged exe is judged by its output, not `$LASTEXITCODE` (MEDIUM →
FIXED; the "has never run" half is now covered by a real PS 5.1 dry run).**
`scripts/install.ps1:222-237`: the probe is
`$lines = @(& $staged --version 2>$null)` then
`$installed = ([string]$lines[0]).Trim()`, guarded by
`[string]::IsNullOrEmpty($installed)`; no `-First 1`, no `$LASTEXITCODE`.
RED: `... judged by what it PRINTS, not by $LASTEXITCODE` failed on the old
block. Native RED (fresh PS 5.1 process, pre-fix script read as UTF-8): a stub
printing `tentacle 0.3.0` and exiting 1 was refused with *"the downloaded
tentacle does not run on this machine"*; the fixed script installs it.

**3. `ASIDE_RE` was too broad (low → FIXED).** `isAside(name)` (any
`.<x>.<12 hex>.old`) became `isAside(name, base)`
(`packages/cli/src/update-plan.ts:128-139`), so a sweep only ever touches the
updating executable's OWN asides — the dir is the shared `%USERPROFILE%\.local\bin`.
`sweepAsides(dir, base, deps)` (`self-replace.ts:78-106`) makes the base
mandatory at both call sites (`main.ts:815`, `update.ts:137`, via
`removeStaleTemps(dirs, platform, exeBase)`). RED: both `... another exe's
look-alike ... is not ours` / `... in a SHARED dir is left alone` fail on the
broad pattern.

**4. NEW (found by the dry run, not by the Review) — `install.ps1` was not pure
ASCII (FIXED).** PowerShell 5.1 decodes a file nothing marks as UTF-8 with the
ANSI code page: the `✓`, `—` and `…` became characters including a `'`, so
`ParseFile` reported *"Terminating character missing in the string"* at the last
`Say` and NOTHING ran — the whole script was unparseable on PS 5.1 for any
reader that does not decode UTF-8 (`Get-Content -Raw`, `-File` from some hosts).
The `irm | iex` path happens to decode UTF-8, which is why the static tests never
saw it. The script is now ASCII-only (`installed:`, `PATH:` replace `✓`), pinned
by `the file is pure ASCII` in `install-ps1.test.ts` (RED on the previous file,
GREEN after). `install.sh` keeps its glyphs: it is never parsed by PS 5.1.

**Native dry run on the PC (the Review's MEDIUM 2), now DONE.**
`ssh giuli@192.168.1.2`, native Win11 AMD64, PowerShell 5.1.26100, Bun 1.4.5. A
fake release served from a Bun static server on `127.0.0.1:18765`, a real
`bun build --compile --target=bun-windows-x64` stand-in exe for the asset, each
phase in its OWN fresh `powershell -NoProfile -File` process:

- parse: fixed script `0` errors, pre-fix script `2` (the encoding defect above);
- install from scratch: `installed: ...\tentacle.exe (tentacle 0.3.0)`, dir
  holds only `tentacle.exe` — `--version` verified, checksum verified;
- re-install OVER an existing exe: succeeds, aside created and swept, no `.old`
  left;
- the exit-1-but-good-output stub: installed (RED 3 above on the pre-fix script);
- checksum mismatch: `CAUGHT: tentacle install: error: checksum mismatch ...`
  and `AFTER: SESSION-ALIVE` (the pre-fix script: process exit 1, no line after
  it — the window closing);
- the installed exe runs: `tentacle 0.3.0`.
Still NOT run: `winget validate --manifest`, and scoop (not installed on the PC);
both need published manifests. The PC scratch was removed afterwards.

**Mutations (each run, then reverted; every one restored to green).**
M1 `Fail` back to `exit 1` → `(fail) no failure path calls exit` (1 of 9).
M2 the old `-First 1` + `$LASTEXITCODE` probe back →
`(fail) ... judged by what it PRINTS` (1 of 9).
M4 `isAside` back to the broad regex →
`(fail) ... an aside belongs to ONE base` + `(fail) ... in a SHARED dir is left
alone` (2 of 24). The ASCII guard's RED was the real file, and its native
counterpart is the parse phase above.

**Gate:** run by the orchestrator's script after this round (not by me).
Locally: touched files only — 63 pass / 0 fail across
`update-plan.test.ts`, `self-replace.test.ts`, `update.test.ts`,
`install-ps1.test.ts`; `bunx biome check` clean on the 8 changed files.

**Drift from the Implementation (documented, not silent):** the Implementation
l.181-193 names `isAside(name)` and `sweepAsides(dir, deps)`; the scoping fix
makes the executable's base a required argument
(`isAside(name, base)`, `sweepAsides(dir, base, deps)`), which is a stronger
contract than the plan's and is what the Review asked for.
No changelog fragment was added here: this is the same unreleased task, covered
by `changelog.d/windows-distribution.added.md`.

### Round 2

*— claude-opus-5-5, 2026-12-01* (fresh-context reviewer; same model family as the fix-round executor)

**Verdict: APPROVE.** I checked all three findings myself against `git diff HEAD~1`.

- **1 (`exit`)** — FIXED. Mutation: `Fail` back to `… ; exit 1` → `(fail) no failure path calls exit`. Reverted.
- **2 (`$LASTEXITCODE` / never ran)** — FIXED. The probe is now judged by its captured output (`install.ps1:222-237`).
  The Fix-round log above shows the native PS 5.1 dry run, including a session that survives a thrown error.
- **3 (aside scope)** — FIXED. Mutation: `isAside` with the prefix taken from the name rather than from `base`
  → 2 fails (`update-plan`, `sweepAsides` shared dir). Reverted; `git status` is clean.
- **Regressions:** `sweepAsides`/`removeStaleTemps` now require `base`, so every caller must pass it
  (`main.ts:815`, `update.ts:267`), and typecheck enforces it. In `install.ps1` each `Fail` that now throws sits
  in a `catch` or outside any `try`, so it is not swallowed: only the version probe's `try` catches, and it holds no `Fail`.
- **Gate (touched files):** 122 pass / 0 fail across 8 files; `bun run lint` clean; `bun run typecheck` clean.
- **Still unverified (non-blocking):** a re-install over a RUNNING `tentacle.exe` (the dry run replaced a file no
  process was running; the rename-aside itself is proven by the probe) and `winget validate`. Both should be
  checked on the first release.
