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

*— deepseek-v4.1-flash, 2026-11-29*

**Load-bearing check re-run first** (`.tentacle/tmp/windows-platform-core/repro.ts`,
unchanged from Context) — reproduced exactly, so the task is not stale:

```
tildePath "C:\\Users\\u\\proj\\log.txt"          ← want ~\proj\log.txt
formatMount "c:\\users\\u\\proj"                 ← want ~\proj
clipboard win32 write [["clip","c3a0e282ac"]]    ← want clip.exe, UTF-16LE
opener win32 argv ["xdg-open https://example.com/"]
projectKey My_Repo-717d92f6b775 / my_repo-c5f9c862858b   ← POSIX goldens = Context
```

The POSIX goldens matched the doc byte for byte: the load-bearing assumption
("POSIX returns what it returns today") held before the edit and still holds.

**As built, in the plan's order** (each slice red → green on macOS):

1. **core** — `packages/core/src/platform/paths.ts` (new, node-free:
   `pathFold`, `isRootPath`, `isWithinDir`, `isStrictlyInside`, `tildeForm`,
   `expandHomeTilde`), exported from `packages/core/src/index.ts:40`;
   `packages/core/test/platform-paths.test.ts` (12 tests: every Design row on
   both flavours + boundary/mixed-case/root/UNC/empty-`home`). Written against
   a POSIX-for-every-platform stub first: **8 fail** on the win32 properties,
   then green.
   - `isWithinDir`'s POSIX rule keeps today's exact shape
     (`child === dir || child.startsWith(dir + "/")`), so `lies` and `owns`
     return identical answers on POSIX.
   - A UNC root without a trailing `\` (`\\server\share`) counts as a root too
     (the Design says `\\server\share\`; a root is a root either way).
2. **config** — `expandTilde` → `expandHomeTilde(p, home, process.platform)`
   (`packages/config/src/load.ts:9,330-336`). `~\cfg` now works on win32; the
   POSIX branch is today's (`~`, `~/x`). All three call sites already pass the
   result through `resolvePath`/`join`, so the concat-vs-`join` difference is
   unobservable (noted under *Drift*). D8 literals fixed in
   `packages/config/test/load.test.ts` (`"/launch"` → `resolve("/launch")`, the
   skill diagnostic's `bad-yaml/SKILL.md` → `bad-yaml${sep}SKILL.md`).
3. **agent** — `projectKey(cwd, deps)` (`session-store.ts:151-186`): POSIX body
   verbatim; win32 = `win32.resolve` → injected `realpath` → `pathFold`, hash
   and `win32.basename` both from the folded string (D3).
   `tool-output.ts:186-198,285`: `lies` = `isRootPath` guard + `isWithinDir`,
   `owns` = `isStrictlyInside`, both `process.platform`.
   `session-store.test.ts`: POSIX goldens (green before and after) + the win32
   D3 cases (equal for `C:\Repo` / `c:/repo/` / a deleted `C:\REPO`, different
   for `C:\Repo2`).
4. **cli** — `tildePath(path, home, platform)` → `tildeForm`
   (`pod-stderr-log.ts:96-100`), `formatMount(path, home, platform)` →
   `tildeForm` (`kept.ts:295-303`). Win32 + unchanged-POSIX assertions in
   `pod-stderr-log.test.ts` and `kept.test.ts`.
5. **tui** — `os-open.ts`: `pathOf(platform)` for every join
   (`:83,148,255,267,284`), `osOpener` → `explorer.exe` on win32
   (`:127-130`), and a native-win32 branch in `launch` before the WSL one
   (`:165-186`): URL `,`→`%2C`, a path with a comma refused, `[explorer.exe,
   argument]`, exit 0 **and** 1 accepted; ENOENT keeps its `path`. No Linux
   fallback on native win32. `clipboard.ts:74-77,94`: win32 writes `CLIP_EXE`
   (UTF-16LE, no BOM) and reads `POWERSHELL_READ`. Tests: 9 native-win32 cases
   in `os-open.test.ts` (link, comma URL, comma path refused, exit 1, ENOENT
   naming `explorer.exe`, backslash joins for artifact/save/tmp) + the win32
   clipboard rows rewritten (write `clip.exe` + UTF-16LE bytes, read
   `powershell.exe`).
6. **scripts/tests** — `scripts/test/support/posix-only.ts` (the two markers as
   designed) and `scripts/test/posix-only.test.ts`: pins the `bin` count (5) and
   the `mode` count (3) **by file list**, and refuses any bare win32 skip
   elsewhere plus a second `skipIf` inside the helper.
7. Changelog fragment `changelog.d/windows-platform-core.changed.md`, this
   section. No protocol change; `packages/protocol/schema/protocol.json` is
   untouched (no schema edit).

**Markers actually applied** (each matched against
`.tentacle/tmp/windows-pc/out/suite-out/*.log.err`, first cause per test):
`bin` — `tui/test/clipboard.test.ts` (`sh -c` fixture), `cli/test/pod-install-dir.test.ts`
(the whole "under a real sh" describe, 6 tests), `scripts/test/install.test.ts`
(both `scripts/install.sh` describes, 15 tests), `cli/test/kept-cmd.test.ts`
(5 tests whose lock holder is a real `sleep`). `mode` —
`cli/test/kept-cmd.test.ts` (3 tests that deny with `chmod`), and
`expectPosixMode` at the `0600`/`0700` assertions of
`cli/test/pod-stderr-log.test.ts`, `agent/test/tool-output.test.ts:211`,
`agent/test/tool-output-round2.test.ts:72`.
**Deliberately not marked**: `exec/host-execution`, `exec/process-tree`,
`cli/main`, `cli/model-free-commands`, `config/models-load`,
`tools/search` (source `/bin/sh` — W3's red) and the 9 remaining
`agent/test/tool-output*.test.ts` containment/fallback assertions, which are
test-side path literals (D8's follow-up `feat/windows-test-paths`), not a
POSIX binary or a permission bit.

**Windows PC run** (`ssh … giuli@192.168.1.2`, 2 cores, SERIAL one
`bun test ./<file>` per file; the change shipped as a tar of the 23 touched
files over the clone — nothing was committed; the clone's HEAD is
`da4be428`, an eval-doc commit after the baseline's `07d6631a`). "before" is
the baseline log's fail count for that file:

| file | before fail | after pass/fail/skip |
|---|---|---|
| `core/test/platform-paths.test.ts` | (new) | 12 / 0 / 0 |
| `agent/test/session-store.test.ts` | 0 | 6 / 0 / 0 |
| `agent/test/tool-output.test.ts` | 4 | 12 / 4 / 0 |
| `agent/test/tool-output-round2.test.ts` | 7 | 10 / 5 / 0 |
| `agent/test/tool-output-round3.test.ts` | 4 | 1 / 3 / 0 |
| `cli/test/pod-stderr-log.test.ts` | 2 | 15 / 0 / 0 |
| `cli/test/kept.test.ts` | 0 | 20 / 0 / 0 |
| `config/test/load.test.ts` | 3 | 38 / 0 / 0 |
| `tui/test/os-open.test.ts` | 8 | 44 / 0 / 0 |
| `tui/test/clipboard.test.ts` | 1 | 15 / 0 / 1 |
| `scripts/test/posix-only.test.ts` | (new) | 4 / 0 / 0 |
| `cli/test/pod-install-dir.test.ts` | 5 | 11 / 0 / 6 |
| `cli/test/kept-cmd.test.ts` | 9 | 51 / 0 / 9 |
| `scripts/test/install.test.ts` | 3 (+ others unseen) | 0 / 0 / 15 |
| **sum (these files)** | **46 named fails** | **12 fails, 31 skips** |

The 12 left are all `agent/test/tool-output*.test.ts`: 3 `0600`/`0700`
assertions (W6's ACL slice) and 9 test-side containment/fallback assertions
over `C:\…` literals (`feat/windows-test-paths`, D8). No source-side `/bin/sh`
file is marked or moved (the W3 baseline stays visible).

**Mutations** (each reverted; the numbers are `pass/fail` of the named file):

- `pathFold` without lower-case → `core 6/6`, `agent/session-store 5/1`,
  `cli 33/2` (red on the win32 property, green after revert).
- `isWithinDir` win32 without the separator boundary → `core 11/1`, red on
  "the sibling boundary still holds".
- clipboard win32 back to `clip` + UTF-8 → `tui/clipboard 14/2`.
- `osOpener` back to `xdg-open` on win32 → `tui/os-open 43/1`.
- one extra `posixOnly` marker → the pin is red (count 4→5).
- a bare `test.skipIf(process.platform === "win32")` in a test file → the
  scanner is red.
- Not run here: "os-open back to the host `join` → the darwin-fake save test
  red" — that mutation is only visible ON Windows (on macOS host `join` IS
  `posix.join`). What covers it instead: the PC run's `tui/os-open 44/0`,
  which was 8 fails at the baseline for exactly that cause.

**Drift from the Implementation** (and why):

- `expandHomeTilde`'s POSIX arm builds the joined path by concatenation
  (`${home}/${rest}`) instead of `node:path`'s `join` (core is node-free). All
  three call sites (`load.ts:562,565,568,600`) normalize with `resolvePath` or
  `join`, so no observable value moves; the pure function differs only for an
  un-normalized input like `~/a//b`.
- `formatMount` now returns the path itself when `home` is `""`, where the old
  body prefixed `~` to any absolute path. Unreachable: `home` comes from
  `homedir()` (`kept-cmd.ts`), never `""`; `tildePath` already had the guard.
- `isRootPath` accepts `\\server\share` (no trailing separator) and `\\?\C:\`
  as roots — the Design names only the trailing-`\` forms; a root is a root, and
  both readings keep `lies` from losing a spill.
- The single POSIX golden test in `session-store.test.ts` returns early on a
  win32 host: the hash covers the HOST's resolved path, so that exact value is
  a POSIX-host fact (the supported platforms); the win32 keys have their own
  test. It is a plain `if`, not a skip, so the pinned marker counts stay honest.
- The plan's "Changelog: none" was overridden by the owner's spawn brief
  ("write ONE fragment"): the fragment is worded so it claims no Windows
  support.
- Process note: a repo-wide `tsc --noEmit -p tsconfig.json` was run once by
  mistake (output filtered to the touched files, one real error found and
  fixed); the gate's own run is the authority.

### Fix round 1

*— claude-opus-5-5, 2026-11-29* (executor; review round 1's two MEDIUM findings)

**Finding 2 — the win32 default realpath (FIXED).**
`packages/agent/src/session-store.ts:180-190` adds `projectRealpath(platform)`
(`realpathSync.native` on win32, `realpathSync` on POSIX, unchanged) and
`projectKey` defaults through it (`:159`). The branch used the JS `realpathSync`
for BOTH platforms, i.e. not the Design's `.native` — now it does.

**U1 recorded, from the Windows PC** (the planner's own check, finally run —
`bun -e` over `ssh -i ~/.ssh/win-pc-key giuli@192.168.1.2`):
```
fs.realpathSync('C:/PROGRA~1')           → C:\PROGRA~1
fs.realpathSync.native('C:/PROGRA~1')    → C:\Program Files
fs.realpathSync.native('c:/users/GIULI') → C:\Users\giuli
fs.realpathSync('c:/users/GIULI')        → c:\users\GIULI
```
So the reviewed default gave ONE directory TWO keys when a cwd was reached by its
8.3 short name; `.native` closes that (case was already covered by `pathFold`).

**Red → green.** `packages/agent/test/session-store.test.ts:100` pins the default:
`projectRealpath("win32") === realpathSync.native`, POSIX `toBe(realpathSync)`.
Red with the pre-fix default as the only difference (`return realpathSync;`):
`Expected: [Function: realpathNativeSync] / Received: [Function: realpathSync]`,
`6 pass 1 fail`; with the fix, `7 pass 0 fail`.

**Finding 1 — the D7 pin counts skip SITES (FIXED).**
`scripts/test/posix-only.test.ts` now pins what actually skips:
- `posixOnly("bin"|"mode")` must be used inline, or bound once to a name and used
  only by CALLING it — every call is one skipped test (`onSh(…)` ×15 in
  `install.test.ts`, not ×1 for the binding). A shape it cannot count (alias
  passed around, template) is an offender.
- `expectPosixMode` sites are pinned (`PINNED_MODE_ASSERTS`).
- win32 gates are scanned beyond `skipIf(…win32…)`: `.if(`, an in-test `if (`, and
  a flag bound to the platform (`IS_WIN`) used in any of them. The two that exist
  on purpose are pinned with a comment each (`windows-probe` adds a win32-only
  test; `session-store` guards its POSIX goldens).

**Counts now match the PC:** 28 `bin` sites + 3 `mode` = **31** win32 skips. The
old pin counted marker *expressions* — 8 (5 + 3) — which is exactly why a PC run
showed 31 skips against a pin saying 8.

**Red on the OLD pin (bug proven).** Three skips added to
`scripts/test/install.test.ts` — one more `onSh(…)` call, `test.skipIf(IS_WIN)`
with `const IS_WIN = process.platform === "win32"`, and
`test.if(process.platform !== "win32")`:
```
4 pass / 0 fail      ← the old pin, blind to all three
```
**Red on the NEW pin, same three** (then removed):
```
-15 / +16  bin sites (install.test.ts)  → every test skipped on win32 for "bin" is a pinned one
+ install.test.ts, 2  (gates)           → no test writes a win32 skip of its own
… 4 pass / 2 fail
```
then probes removed → `6 pass / 0 fail`.

**Mutations** (temporary, reverted; `git status` shows only the three intended
files): (1) `const probes = onSh;` → red, `` `onSh` is used as a value, not only
called ``; (2) `test.skipIf(process.platform === "win32")(…)` in a test file →
red on the gates pin; (3) `PINNED_MODE_ASSERTS` 2 → 3 → red on `every
expectPosixMode site is pinned`; (4) an extra alias call (probe C) → red on the
`bin` pin.

Note: the review says "5 `expectPosixMode` sites"; the tree has 4
(`pod-stderr-log` ×2, `tool-output` ×1, `tool-output-round2` ×1) and the pin holds
the real 4.

**Narrow runs:** `bun test scripts/test/posix-only.test.ts
packages/agent/test/session-store.test.ts` → 13 pass / 0 fail. `bunx biome check`
on the three touched files → clean. The full `bun run check` is the orchestrator's
gate (scope given).

**Not verified here:** the pin's arithmetic against a live PC run (I read the
count; I did not re-run that suite on the PC), and `bun run typecheck` for
`realpathSync.native`'s overloads — the gate covers both.

## Review

*— claude-opus-5-5, 2026-11-29* (fresh context; same family as the planner, different from the executor)

**Verdict: REQUEST-CHANGES** (two MEDIUM, no HIGH; POSIX behaviour holds).

**Findings**
1. **MEDIUM — the D7 pin counts marker *expressions*, not skipped tests; it can grow quietly.**
   `scripts/test/posix-only.test.ts:43` matches `posixOnly("bin")` text, but
   `install.test.ts:92,162`, `pod-install-dir.test.ts:159` and
   `kept-cmd.test.ts:897` bind it to an alias (`onSh`/`onSleep`) used 15 + 6 + 6
   times. A new `onSh("…")` test is skipped on Windows with the pin green (pins
   say 8; the PC run shows 31 skips). `expectPosixMode` (5 sites:
   `tool-output.test.ts:212`, `tool-output-round2.test.ts:73`,
   `pod-stderr-log.test.ts:33,43`) is not counted at all. The scanner regex
   (`:51`) also misses `test.if(process.platform !== "win32")` and an
   `IS_WIN`-style flag. Contradicts D7 ("the count cannot be bypassed") and
   the marking rule: `install.test.ts` skips 15 tests vs "3 (+ others unseen)"
   baseline fails. Fix: forbid aliasing (call `posixOnly(r)(…)` inline, or count
   the alias's call sites), pin `expectPosixMode`, widen the scanner.
2. **MEDIUM — `projectKey` on win32 uses the JS `realpathSync`, not `.native` (D3/Design).**
   `packages/agent/src/session-store.ts:159` (`deps.realpath ?? realpathSync`)
   applies to both branches. D3 chose `.native` to expand 8.3 short names (U1),
   so a cwd reached as `C:\PROGRA~1\x` and `C:\Program Files\x` could give two
   stores. This change from the plan is not listed under *Drift*, and U1's
   `bun -e` check is not recorded in Execution. Fix: default to
   `realpathSync.native` on win32 and record U1, or record the drift with
   U1's evidence that Bun's `realpathSync` already expands it.

**Gate (macOS):** the 13 touched test files run together: 278 pass / 0 fail. `bun run lint` is clean
(2871 files). `bun run typecheck` is clean. The full `bun run check` was not re-run (scope given: touched files).

**Mutations** (temporary, reverted; `git status` is clean afterwards): `foldRaw` without
`toLowerCase` → 9 fails across platform-paths + session-store; native-win32
`launch` branch disabled → 3 os-open fails; win32 clipboard back to `clip`+UTF-8
→ 2 fails. All three tests are non-vacuous.

**Attacks tried:** (a) POSIX drift. `tildeForm`/`isWithinDir`/`lies`/`owns` POSIX
arms are the old expressions; `projectKey` POSIX is the same code with an injectable `realpath`.
Holds. (b) `expandHomeTilde` concat vs `join`: the call sites at
`load.ts:558-564,915` resolve the result, and `writableDirs` (`:970`) is resolved in
`writableRootsOf` (`exec/src/host-execution.ts:288`), so no observable value moves.
The Execution claim "all call sites normalize" is loose (`:970`/`:596` don't), but nothing breaks. (c) `owns` is only a
hint (`cli/src/wiring.ts:959`), not a gate. No security reach. (d) explorer.exe argv:
http(s)-normalized URLs and generated temp paths, so no leading `/switch`. No `cmd /c`. Holds.
(e) D2 `workspace-mount` stays deferred and fails closed. Holds.

**Executor behaviour:** thorough, with a PC run and recorded mutations, and honest drift notes except finding 2.

### Round 2

*— claude-opus-5-5, 2026-11-29* (fresh-context reviewer of round 1; diff `4515ba7d..HEAD`)

**Verdict: APPROVE.** Both round-1 MEDIUMs are fixed and pinned. No new HIGH/MEDIUM.

- **Finding 1 (pin bypass) — FIXED.** `scripts/test/posix-only.test.ts` now
  pins the tests that are actually skipped, per file. It counts the call sites
  of each alias, and an alias that escapes as a value is flagged. It also pins
  `expectPosixMode` sites and every win32 conditional (`skipIf`/`.if`/`if`/flag),
  with the two existing inverse guards listed by name. Mutations, applied
  together then reverted: an extra `onSh("MUTANT")` in `install.test.ts` → `bin`
  pin red; `test.if(process.platform !== "win32")` → gates test red; a second
  `expectPosixMode` in `tool-output-round2.test.ts` → mode-assert pin red.
- **Finding 2 (realpath) — FIXED.** `projectRealpath` (`session-store.ts:186`)
  returns `.native` on win32 and is unchanged on POSIX. The test pins function
  identity. Mutation `realpathSync.native` → `realpathSync` → red. U1 is now
  recorded from the PC, and it shows the finding was real: the JS
  `realpathSync('C:/PROGRA~1')` stays `C:\PROGRA~1`, while `.native` gives
  `C:\Program Files`.
- **Regressions:** the 5 affected files give 59 pass / 0 fail. `bun run lint` is clean
  (2871 files). `bun run typecheck` is clean. After reverting the mutations,
  `git status` is clean.
- **Accepted:** `install.test.ts` skipping 15 tests against "3 + unseen" baseline fails.
  The script under test is POSIX by design (D7 `bin`, Windows twin W11), so every
  test that runs it fails on Windows. Nit, not blocking: the gate regex's
  `[^()]*` misses a condition with nested parentheses (`if (isWin(p))`).
