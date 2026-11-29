# feat/windows-platform-core — W2: the platform core (paths, config dir, opener/clipboard on win32, `posixOnly`)

> **Status:** implementation (APPROVED, 2026-11-29 — owner delegated the details; no §7 trust rule weakened)
> **Branch:** `feat/windows-platform-core`
> **Type:** feat · **Size:** M · **Blast:** cross-module · **Suited:** Opus plan, DeepSeek executes; standard Review (cross-module, not load-bearing) with the Windows PC run as part of the gate
> **Changelog:** none — native Windows is not a supported platform yet (eval verdict: staged W2–W12), and every POSIX behaviour is pinned unchanged; nothing a supported user can see moves. W11 (distribution) writes the first user-facing Windows fragment.

## Context

*— claude-opus-5-5, 2026-11-29*

Slice **W2** of `docs/eval/windows-support.md` (row `:353`; platform layer
`:326-345`; per-concern "Paths" `:165-176`, "Opening things" `:194-196`, "Tests"
`:234-240`; addenda `:509-545`). Owner 2026-11-29 «lanciamo W2»; W0 (WSL2) and
W1 (CI) are merged.

**Problem.** The test suite run natively on Windows 11 (owner's PC, `main`
07d6631a, serial, one `bun test <file>` per file — runner
`.tentacle/tmp/windows-pc/run-suite.ps1`) gives **15 447 pass · 366 fail · 6 skip
in 113 of 1136 files**. W2 takes the part of that red that is *platform core*
and not a load-bearing slice:

1. **Path comparisons hard-code `/` and case.** Four source sites compare with
   `` startsWith(`${x}/`) `` (eval `:165-170`); a fifth, in the same module as
   one of them, was found while verifying (`agent/src/tool-output.ts:188-195`
   `lies`, which also treats only `/` as a root). On Windows a home/root
   prefix never matches, so `~` shortening silently does nothing and the
   tool-output store's `owns`/"root inside the cwd" checks answer `false`.
2. **`projectKey` is case-sensitive** (`agent/src/session-store.ts:151-163`):
   on a case-insensitive FS, `C:\Repo` and `c:\repo` can name two stores.
   (Measured on macOS: Bun's `realpathSync` already canonicalises case for an
   EXISTING dir — repro below — so the split is certain only for a deleted cwd
   and unverified on Windows; the fix folds on win32 regardless, see D3.)
3. **Opener / clipboard on native win32 are wrong.** The opener runs
   `xdg-open` on every non-darwin platform (`tui/src/os-open.ts:126`); native
   win32 clipboard writes UTF-8 to `clip` (`tui/src/clipboard.ts:74-77`), the
   encoding defect W0 recorded and left to W2 (`docs/feat/windows-wsl2.md:513-514`).
   `os-open.ts` also joins the INJECTED platform's paths with the HOST's
   `node:path` (`:83, :248, :260, :277`), so its darwin/linux tests fail on a
   Windows host (`\home\u\Downloads\report.html` vs `/home/u/Downloads/…`).
4. **Tests that need POSIX binaries or POSIX permission bits fail with no
   marker**, burying the real Windows red (W3–W8's targets) under fixture
   noise: 36 files print `Executable not found in $PATH` / `uv_spawn '/bin/sh'`,
   17 files print `Expected: 384` (0o600) against `Received: 438`.

**Constraints.** POSIX behaviour must not move by a byte (`projectKey` keys
the session store, the daemon store and device scopes). `@tentacle/core` is
node-free (0 `node:` imports in `packages/core/src`, `rg` 2026-11-29) and is
imported by the mobile app, so a pure helper placed there must stay node-free.
The shell TOOL and every source-side `/bin/sh` spawn are **W3** (out of
scope): their tests stay red here, on purpose, as W3's baseline.

**Repro** (2026-11-29, macOS, branch at `15094003` = `main`; scratch
`.tentacle/tmp/windows-platform-core/`):

```ts
// bun -e, from the worktree root
import { tildePath } from "./packages/cli/src/pod-stderr-log.ts";
import { formatMount } from "./packages/cli/src/kept.ts";
import { copyToClipboard } from "./packages/tui/src/clipboard.ts";
import { createLinkOpener } from "./packages/tui/src/os-open.ts";
console.log("tildePath", JSON.stringify(tildePath("C:\\Users\\u\\proj\\log.txt", "C:\\Users\\u")));
console.log("formatMount", JSON.stringify(formatMount("c:\\users\\u\\proj", "C:\\Users\\u")));
const writes = [];
await copyToClipboard("à€", { platform: "win32", env: {}, readFile: () => "",
  write: async (argv, bytes) => { writes.push([argv.join(" "), Buffer.from(bytes).toString("hex")]); return 0; } });
console.log("clipboard win32 write", JSON.stringify(writes));
const spawns = [];
await createLinkOpener({ platform: "win32", env: {}, wsl: () => false,
  spawn: (argv) => { spawns.push(argv.join(" ")); return { exited: Promise.resolve(0) }; } }).open("https://example.com/");
console.log("opener win32 argv", JSON.stringify(spawns));
```

```
tildePath "C:\\Users\\u\\proj\\log.txt"          ← not shortened (want "~\\proj\\log.txt")
formatMount "c:\\users\\u\\proj"                 ← not shortened, case differs
clipboard win32 write [["clip","c3a0e282ac"]]    ← UTF-8 bytes to clip (want clip.exe, UTF-16LE)
opener win32 argv ["xdg-open https://example.com/"]  ← no xdg-open on Windows
```

`projectKey` on macOS (APFS, case-insensitive): `projectKey(cwd)` and
`projectKey(cwd.replace("/Users/","/USERS/"))` both give
`windows-platform-core-1da4e6d7a409`; `realpathSync` and `.native` both return
the on-disk case. Golden POSIX values on current code:
`projectKey("/nonexistent-w2/My Repo") = "My_Repo-717d92f6b775"`,
`projectKey("/nonexistent-w2/my repo") = "my_repo-c5f9c862858b"`.

**Windows baseline of the files W2 touches** (07d6631a, from
`.tentacle/tmp/windows-pc/out/suite-out/*.log.err`; first cause per test):

| File | Fail | Cause in the log |
|---|---|---|
| `agent/test/tool-output.test.ts` | 4 | `owns`/root checks `false`, one `384 vs 438`, one unwritable-dir fallback `null` |
| `agent/test/tool-output-round2.test.ts` | 7 | root-inside-cwd checks `false`, one `384 vs 438`, F3 `null` |
| `agent/test/tool-output-round3.test.ts` | 4 | `lies` with `/` root, root checks `false` |
| `tui/test/os-open.test.ts` | 8 | host `join` on an injected darwin/linux platform |
| `tui/test/clipboard.test.ts` | 1 | test spawns `sh` |
| `cli/test/pod-stderr-log.test.ts` | 2 | `384 vs 438` |
| `config/test/load.test.ts` | 3 | test literals `"/launch"`, `bad-yaml/SKILL.md` vs `C:\…\bad-yaml\SKILL.md` |
| `cli/test/kept-cmd.test.ts` | 9 | 6 × test spawns `sleep`; 3 × "failed forget" (cause to classify on the PC) |

Plus the `posixOnly` candidates: the 36 + 17 files named in Problem 4 (exact
list: `rg -l 'Executable not found|uv_spawn' …/suite-out` and
`rg -l '^Expected: (384|448)$' …/suite-out`), filtered by rule D7.

## Implementation — APPROVED

*— claude-opus-5-5, 2026-11-29*

### Load-bearing assumption

**On POSIX every changed function returns exactly what it returns today**, so
no store, device scope or rendered line moves for a macOS/Linux/WSL user.
The one with persistence weight is `projectKey`: its output names
`<configDir>/sessions/<key>/` (`cli/src/main.ts:1431`), the daemon store
`<configDir>/daemon/<key>/` (`cli/src/serve.ts:224`), and device scopes
(`daemon/src/device-authority.ts:92`, `cli/src/pair.ts:191-192`). Proven by
golden tests that pin today's values (Repro) with `platform: "linux"` and
`"darwin"` injected, written and green BEFORE the edit, and still green after.
Every win32 branch is gated on an injected `platform === "win32"`; WSL is
`linux` (`tui/src/host-env.ts:36-38`), so it takes the POSIX branch.

### Preconditions

- `@tentacle/core` has no `node:` import (`rg -l 'from "node:' packages/core/src`
  → empty) and every runtime package that W2 touches depends on it
  (`packages/{agent,cli,config,tui}/package.json`). New core code stays node-free.
- `core/src/index.ts:39` re-exports `secret-path.ts` — the same pattern for
  `platform/paths.ts`.
- Path sites, verbatim today: `cli/src/pod-stderr-log.ts:96-100` (`tildePath`,
  `` `${home}/` ``), `cli/src/kept.ts:295-303` (`formatMount`, `` `${home}/` ``),
  `agent/src/tool-output.ts:188-195` (`lies`: `o === "/"` root, `` `${o}/` ``) and
  `:280` (`owns`: `` `${r}/` ``), `agent/src/session-store.ts:151-163`
  (`projectKey`: `realpathSync(resolve(cwd))`, hash + `basename`).
- Config dir: `config/src/load.ts:560-571` (`resolveConfigDir`: override /
  `TENTACLE_CONFIG_DIR` / `XDG_CONFIG_HOME` / `join(home, ".config", "tentacle")`),
  tilde at `:330-338` (`expandTilde` knows only `~` and `~/`). On win32 this
  already yields `%USERPROFILE%\.config\tentacle` (eval fact 7, `:63-65`).
- Opener: `osOpener` is `open`|`xdg-open` (`tui/src/os-open.ts:126`); the WSL
  branch already uses `explorer.exe` with one argv (`:142`, `:163-199`), the
  comma guard (D4) and exit-1 tolerance (D5) of `docs/feat/windows-wsl2.md` D3-D5.
- Clipboard: native win32 = `["clip"]` UTF-8 write and
  `powershell … Get-Clipboard` read (`tui/src/clipboard.ts:74-77, :90-92`); the
  WSL constants `CLIP_EXE` (UTF-16LE) and `POWERSHELL_READ` exist (`:50-63`).
- Test helpers from `scripts/` are imported by package tests by relative path
  (`packages/protocol/test/version.test.ts:21`); `scripts/**/*.ts` is in the
  root `tsconfig` `include`; `bun test` discovers only `*.test.ts(x)`.
- No `win32` skip exists today in any test (`rg skipIf` 2026-11-29: only
  `!SERVER`, `!ENABLED`, `!SLOW`, `isRoot`); `scripts/test/windows-probe.test.ts:178`
  uses a plain `if` for win32-only cases so the gate gains no skip.

### Orchestrator decisions

Owner delegated; each is the recommended option. None weakens a §7 trust rule.

- **D1 Location.** Pure helpers in `packages/core/src/platform/paths.ts`
  (eval `:330`), node-free, string-only, `platform` a parameter (no default
  read of `process` inside core). Callers pass `process.platform` (or their
  injected deps' platform). `tui/src/host-env.ts` stays where W0 put it (no
  second consumer yet — W0 D2).
- **D2 Sites.** Fix `tildePath`, `formatMount`, `tool-output` `owns` + `lies`,
  and `projectKey`. **Defer `cli/src/workspace-mount.ts:598-603` (`isInside`) to
  W8**: it is the container-mount security gate, whose other rules are POSIX
  too (`SYSTEM_DIRS`, `` `${target}/${entry}` `` at `:735`), and on win32 it
  already refuses (`[container] cannot mount "C:\…": not an absolute path`,
  baseline `main.test.ts`). Half-porting one helper of a gate is worse than a
  gate that fails closed. Drift from the eval's "4 sites": 3 of them + 1 found.
- **D3 `projectKey` on win32.** Input = `realpathSync.native(win32.resolve(cwd))`
  (falls back to the resolved path, like today), then **folded**: `/`→`\`,
  lower-case, trailing `\` dropped except on a root. Hash AND basename come from
  the folded string, so `C:\Repo`, `c:\repo` and a deleted `C:\REPO` give one
  key. `.native` rather than the JS realpath: it expands 8.3 short names
  (U1). POSIX: today's code path, untouched. Cost: lower-case directory names
  in the Windows stores; a per-directory case-SENSITIVE NTFS folder (rare,
  WSL-created) would share a key with its case-variant — accepted, documented.
- **D4 Config dir on win32 = `%USERPROFILE%\.config\tentacle`** (what it is
  today), not `%APPDATA%\tentacle`: one documented location on every OS, under
  the profile ACL that W6 relies on, and no migration. Add only: `~\` is a
  tilde form on win32 (`TENTACLE_CONFIG_DIR=~\cfg`), via a core
  `expandHomeTilde(p, home, platform)` used by `load.ts`.
- **D5 Opener on native win32 = `explorer.exe`, one argv**, with the WSL
  branch's comma guard and exit-1 tolerance, no fallback (there is no Linux
  opener to fall back to). Never `cmd /c start` (re-parses `& | ^ %`: a model
  URL could run a command — W0 D3). All path joins in `os-open.ts` use the
  flavour of `deps.platform` (`node:path` `win32` vs `posix`).
- **D6 Clipboard on native win32 = the WSL constants**: write `CLIP_EXE`
  (UTF-16LE, no BOM), read `POWERSHELL_READ` (constant command, nothing
  interpolated).
- **D7 Test markers** in `scripts/test/support/posix-only.ts`:
  `posixOnly(reason: "bin" | "mode")` = `test.skipIf(process.platform === "win32")`
  for a whole test, and `expectPosixMode(actual: number, expected: number)` =
  the `(actual & 0o777) === expected` assertion on POSIX, no assertion on
  win32, for a test where the mode is ONE of several properties. A static test
  `scripts/test/posix-only.test.ts` **pins the count** of each (by reason) over
  every `*.test.ts(x)`, and refuses any other win32 skip
  (`skipIf(process.platform === "win32")`, `skipIf(isWindows)`…) outside the
  helper, so the count cannot be bypassed. Marking rule (the reviewer checks
  each site against the baseline log):
  - only a test that **failed in the Windows baseline** with that cause;
  - `"bin"`: the TEST itself spawns a POSIX tool as a fixture (`sleep`,
    `true`, `pkill`, `mkfifo`, `sh` running a fixture), or runs a script that
    is POSIX **by design and stays so** (pod-side scripts:
    `pod-install-dir.test.ts:170`, the `workspace-mount` probe; `scripts/install.sh`,
    whose Windows twin is W11);
  - `"mode"`: asserts a permission value, or relies on `chmod` to deny access;
    W6 replaces these with an ACL check and must bring the count down;
  - **never** where the SOURCE spawns `/bin/sh` (`exec/src/host-execution.ts:405`,
    `apiKeyCommand` in `config/src/load.ts:584`, hooks, A2A, `flags`) nor the
    search tool's shell fallback (`tools/test/search.test.ts:48-49`): those are
    W3's red and stay visible.
- **D8 Test-literal path assertions** (`expect(x).toBe("/launch")`) are fixed
  to path-agnostic forms (`resolve`/`join`/`sep`) **only in the files W2
  already touches** (table in Context). The rest of the ~146 "paths" class →
  a follow-up `feat/windows-test-paths` (S, contained, DeepSeek), list from
  the baseline logs; the orchestrator adds it to `TODO.md`. Keeps this branch
  one legible change.

### Design

`packages/core/src/platform/paths.ts` (pure, node-free; `platform: string`):

| Function | POSIX | win32 |
|---|---|---|
| `pathFold(p, platform)` | `p` unchanged | `/`→`\`, lower-case, trailing `\` dropped unless root |
| `isRootPath(p, platform)` | `p === "/"` | `X:\`, `X:/`, `\\server\share\` (folded) |
| `isWithinDir(child, dir, platform)` | `child === dir` or `child` starts with `dir + "/"` (`dir` = `/` → any other absolute path) | same on folded strings, separator `\` |
| `isStrictlyInside(child, dir, platform)` | `isWithinDir && child !== dir` | idem, folded |
| `tildeForm(path, home, platform)` | today's `tildePath` exactly | `~` + the ORIGINAL rest of `path` (its own separators) when folded `path` is within folded `home`; empty `home` → unchanged |
| `expandHomeTilde(p, home, platform)` | today's `expandTilde` (`~`, `~/x`) | also `~\x`; joins with `\` |

Callers:
- `pod-stderr-log.tildePath(path, home = homedir(), platform = process.platform)`
  → `tildeForm`. `kept.formatMount(path, home, platform = process.platform)` →
  `"~"` when folded equal, else `tildeForm`.
- `tool-output.lies`: `o` a root (`isRootPath`) → `false`; else
  `isWithinDir(i, o)`. `owns`: `roots().some(r => isStrictlyInside(absPath, r))`.
  Platform = `process.platform` (the store has no platform seam; the pure
  helper carries the win32 tests, the PC run proves the wiring).
- `projectKey(cwd, deps = { platform: process.platform, realpath })`: POSIX →
  today's body verbatim; win32 → D3. `realpath` defaults to
  `realpathSync.native` on win32, `realpathSync` on POSIX (unchanged).
- `load.ts`: `expandTilde` → `expandHomeTilde(p, home, process.platform)`.
- `os-open.ts`: `const p = deps.platform === "win32" ? win32 : posix` (from
  `node:path`) for every `join`; `osOpener` gains `win32 → explorer.exe`;
  `launch` gets a native-win32 branch before the WSL one: same argument rules
  as WSL (URL `,`→`%2C`; a file path containing `,` refused), spawn
  `[EXPLORER, argument]`, accept exit 0 or 1, rethrow anything else (ENOENT
  keeps `code`/`path` so `linkOpenError` names `explorer.exe`).
- `clipboard.ts`: win32 write `[CLIP_EXE]`, read `[POWERSHELL_READ]`.

### Files

In dependency order (core → config → agent → cli → tui → scripts/tests):

1. `packages/core/src/platform/paths.ts` (new), `packages/core/src/index.ts`
   (export), `packages/core/test/platform-paths.test.ts` (new).
2. `packages/config/src/load.ts` (`expandTilde` → core); `packages/config/test/load.test.ts`
   (D8 literals; a `~\` case pinned through the core test).
3. `packages/agent/src/session-store.ts` (`projectKey` deps), `packages/agent/src/tool-output.ts`
   (`lies`, `owns`); `packages/agent/test/session-store.test.ts` (goldens + win32),
   `tool-output*.test.ts` (D7/D8 only).
4. `packages/cli/src/pod-stderr-log.ts`, `packages/cli/src/kept.ts`; their tests
   (`pod-stderr-log.test.ts`, the existing `formatMount` test file — `rg -l formatMount packages/cli/test`).
5. `packages/tui/src/os-open.ts`, `packages/tui/src/clipboard.ts`;
   `packages/tui/test/os-open.test.ts`, `packages/tui/test/clipboard.test.ts`.
6. `scripts/test/support/posix-only.ts` (new), `scripts/test/posix-only.test.ts`
   (new); the D7 markers in the baseline-failing test files.
7. This doc (Execution). No protocol, no persisted format, no `TODO.md` edit
   on the branch (D8's follow-up is the orchestrator's, on `main`).

### Failure modes

- **POSIX drift** (a store, a device scope, a `~` line changes): goldens for
  `projectKey`, `tildePath`, `formatMount`, `lies`/`owns` with `linux` and
  `darwin` injected, green before the edit. A drift is red on every OS.
- **Prefix sibling**: `C:\Users\u2` is not within `C:\Users\u`; `/home/u2` not
  within `/home/u` — boundary test on both flavours.
- **Mixed separators / case** (`C:/Users/U/x` vs `c:\users\u`): folded equal;
  `tildeForm` keeps the path's own rest, never re-cases it.
- **Roots**: a drive root (`C:\`, `c:/`) or UNC share root as cwd behaves like
  `/` in `lies` (no spill root "inside" it → the spill is not lost: today's
  `/` rule, tool-output round3).
- **UNC / `\\?\`**: `pathFold` leaves a `\\?\` prefix as is (Node's
  `.native` strips it; a caller that passes one gets a distinct, stable key —
  never a crash). Tested as a pure input.
- **Deleted cwd** on win32: resolved path folded → same key as the live one.
- **Empty `home`**: unchanged path (today's guard), both flavours.
- **Opener**: `explorer.exe` missing → ENOENT surfaces with `path:
  "explorer.exe"`; a comma path → refused with today's WSL message; exit 1 →
  success (U3); a non-http URL → refused before any spawn (unchanged guard).
- **Clipboard**: `clip.exe` non-zero / missing → the next candidate, then the
  existing "no clipboard tool available" error (unchanged loop).
- **Markers hide a POSIX regression**: impossible — `skipIf(false)` on POSIX,
  so the macOS/Linux gate keeps its 3 opt-in skips and nothing more. On
  Windows a silent growth is red in the pinned count; a bare win32 skip
  elsewhere is red in the scanner.
- **A marker on a W3 test** (source `/bin/sh`): the reviewer diff-checks each
  marked test against the baseline log cause (D7); `host-execution`,
  `process-tree`, `main`, `model-free-commands`, `models-load`, `search` must
  keep their source-`/bin/sh` fails.

### Tests

Red before green on macOS (`bun test <file>`), then the Windows PC.

- `core/test/platform-paths.test.ts` (new): every row of the Design table on
  both flavours, the boundary/mixed/root/UNC/empty cases above. Red: module
  absent → write the test against a stub that returns POSIX behaviour for
  every platform, show the win32 cases red on the property, then implement.
- `agent/test/session-store.test.ts`: goldens `My_Repo-717d92f6b775` /
  `my_repo-c5f9c862858b` for `/nonexistent-w2/{My Repo,my repo}` with
  `platform: "linux"` and `"darwin"` (green before and after); win32:
  `projectKey("C:\\Repo", w)`, `("c:/repo/", w)` and a deleted `C:\REPO` equal,
  `("C:\\Repo2", w)` different, with `realpath` injected — red on today's code
  (the second argument is ignored; the keys differ).
- `cli` tests: `tildePath("C:\\Users\\u\\proj\\log.txt", "C:\\Users\\u", "win32")`
  → `~\proj\log.txt`; `formatMount("c:\\users\\u\\proj", "C:\\Users\\u", "win32")`
  → `~\proj` (Repro = the red); POSIX goldens unchanged.
- `tui/test/os-open.test.ts`: native win32 link → `["explorer.exe", url]`,
  comma URL → `%2C`, file with a comma refused, exit 1 accepted, ENOENT names
  `explorer.exe`; a darwin/linux fake on any host joins with `/`. Red: Repro
  (`xdg-open`).
- `tui/test/clipboard.test.ts`: native win32 write → `clip.exe` with
  `Buffer.from(text, "utf16le")` bytes; read → `POWERSHELL_READ`. Red: Repro.
- `scripts/test/posix-only.test.ts`: the pinned counts; the scanner refuses a
  bare win32 skip. Non-vacuity by mutation (§9): add one marker in a scratch
  copy / change a pin by one → red; add a bare `test.skipIf(process.platform === "win32")`
  to a test file → red; revert.
- Mutations to record in Execution: `pathFold` without lower-case → the
  win32 `projectKey`/`tildeForm` cases red; `isWithinDir` without the
  separator boundary → the sibling case red; `os-open` back to host `join` →
  the darwin-fake save test red ON THE PC.

**Windows (the done criterion).** Ship the branch to the PC as a bundle
(`git bundle create .tentacle/tmp/windows-platform-core/w2.bundle 07d6631a..feat/windows-platform-core`,
`scp`, then on the PC `git fetch <bundle> feat/windows-platform-core:w2; git checkout w2`).
Run SERIALLY, one `bun test ./<file>` each (2 cores; the `run-suite.ps1`
pattern), first at 07d6631a then at `w2`, for: every file in the Context
table, every file that gained a marker, `agent/test/session-store.test.ts`,
`core/test/platform-paths.test.ts`, `scripts/test/posix-only.test.ts`. Paste a
table `file · before fail/skip · after fail/skip`, and the sum. Expected: the
Context-table files at **0 fail** except causes owned by another slice (each
named with its slice); marked files' fails → skips one for one; the fail total
drops by roughly 44 (mode) + ~32 (bin) + ~21 (pod-side/install `sh`) + ~25
(paths) — the measured number is the result, the estimate is not. Plus one
line `bun -e 'import { configDirFromEnv } from "./packages/config/src/load.ts"; console.log(configDirFromEnv())'`
→ `C:\Users\giuli\.config\tentacle`, and U1's check.

macOS: full `bun run check` green, gate skips still exactly the 3 opt-in ones.

### Unverified (each with its check)

- **U1** `realpathSync.native` on the PC expands an 8.3 name and returns the
  on-disk case: `bun -e` on `C:\PROGRA~1` and `c:\users\GIULI` → expect
  `C:\Program Files`, `C:\Users\giuli`. Also record whether TODAY's
  `projectKey` already folds case for an existing dir (macOS's Bun does).
- **U2** native `clip.exe` mangles UTF-8 and wants UTF-16LE (W0 saw it via
  WSL, same binary). Needs the owner at the desktop (an SSH session may have no
  clipboard): copy `àèé€` from the TUI, paste in Notepad.
- **U3** native `explorer.exe <url>` exits 1 on success (W0 D5, via WSL):
  owner check, same session.
- The planner did not reach the PC (SSH not approved in this session): the
  clone's HEAD (07d6631a expected) is checked by the executor first.

### Notes / debt (deliberately left)

- `workspace-mount` gate on win32 → W8 (D2). Kubeconfig path
  (`engine-select.test.ts`, `\home\u\.kube\config`) → W9.
- NTFS secret-path quirks (`.env.`, `ENV~1`, `.env::$DATA`, eval `:170-176`)
  are NOT closed by W2: `isSecretPath` is untouched. Must be closed before the
  fs/shell tools are declared working on native Windows → W3.
- Exec confinement `startsWith(root + sep)` (`exec/src/host-execution.ts:264`)
  is case-sensitive: fails closed on Windows (safe) → W3.
- The rest of the test-literal "paths" class → `feat/windows-test-paths` (D8).

## Execution

*(empty until execution)*

## Review

*(empty until review)*
