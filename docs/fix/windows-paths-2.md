# fix/windows-paths-2 — Second pass on Windows paths: release globs and basenames

> **Status:** implementation (APPROVED, owner delegated the details)
> **Branch:** `fix/windows-paths-2`
> **Type:** fix · **Size:** S · **Blast:** cross-module · **Suited:** Sonnet plan, DeepSeek exec, standard Review
> **Changelog:** `changelog.d/windows-paths-2.fixed.md`

## Context

*— claude-sonnet-5-5, 2026-11-30*

Step 3 of the Windows triage order (`docs/eval/windows-support.md`, triage and
recount addenda of 30/11; full report in the gitignored
`.tentacle/tmp/windows-recount/TRIAGE.md`). Two W2 leftovers fail natively on
Windows:

- **19 fails, `scripts/release`.** `Bun.Glob` returns `packages\cli\package.json`
  and `release.ts:101-107` looks up `packages/cli/package.json`. Native output:
  `release: packages/cli/package.json has no version`.
- **10 fails** (`fs-read-image` 7, `fs-read-pdf` 2, `image-view-wiring` 1).
  `tools/src/builtins.ts:114-117` and `tools/src/image-file.ts:52-55` take a
  basename by splitting on `/` only, so a marker shows
  `[image C:\Users\…\big.png …]` instead of `[image big.png …]`.

A grep of product code found four more sites with the same pattern and no
failing test (listed under Preconditions). Out of scope: the WebSocket close
code (own slice), W3 and later slices.

**Repro** (macOS, 2026-11-30, `bun repro.ts` in `.tentacle/tmp/windows-paths-2/`):

```ts
const root = "../../worktrees/windows-paths-2/packages";
const { pathResource } = await import(`${root}/core/src/path-locks.ts`);
const { hookName } = await import(`${root}/agent/src/hooks.ts`);
const { languageForPath } = await import(`${root}/tui/src/read-highlight.ts`);
// scripts/release.ts:101-105 as written, fed the win32 shape of a Bun.Glob result
const texts = new Map(["package.json", "packages\\cli\\package.json"].map((f) => [f, "x"]));
console.log("release lookup:", texts.get("packages/cli/package.json"));
console.log("pathResource:", pathResource("src\\a.ts"), "|", pathResource("a.ts"));
console.log("hookName:", hookName({ command: "C:\\hooks\\guard.cmd" }));
console.log("language:", languageForPath("C:\\w\\Dockerfile"), "|", languageForPath("/w/Dockerfile"));
```

```
release lookup: undefined
pathResource: path:src\a.ts | path:a.ts
hookName: C:\hooks\guard.cmd
language: undefined | dockerfile
```

## Implementation

*— claude-sonnet-5-5, 2026-11-30 · APPROVED*

#### Orchestrator decisions

The owner delegated these; each is the recommended option. None weakens an
AGENTS §7 trust rule.

1. **One shared helper**, `pathBaseName(path, platform)` in
   `core/src/platform/paths.ts`, following W2's convention (platform is a
   parameter, POSIX unchanged). Not `node:path` (core is node-free) and not
   "always split on both" in the tools (`a\b.png` is a legal POSIX file name).
2. **`pathResource` and `languageForPath` split on both separators on every
   platform**, as `core/src/artifact-kind.ts:176` does. Their paths can come from
   a host other than this one; a false lock conflict only serialises
   (`path-locks.ts:42-45`), and the other only picks a highlight language.
3. **`connect-device` infers the flavour from the cwd's shape**, because
   `self.cwd` belongs to the remote daemon, not to this machine.
4. **`release.ts` gets an injectable glob seam**, so the win32 shape is tested
   end to end on macOS.
5. The four extra sites are **in**; the items under *Notes / debt* are out.

### Load-bearing assumption

Every broken site fails only because it treats `/` as the sole separator; the
rest of each flow already accepts native paths.

- Release: the native log shows 19 fails, and the printed cause is
  `has no version` from `release.ts:106-109`. Every later use is `join(root, f)`
  or a git pathspec (`release.ts:102,106,228`), and both accept `/`. Fragment
  paths are already built with `/` (`scripts/changelog.ts:75`).
- Basename: the native diffs differ only by the full path in place of the name
  (`fs-read-image`, `fs-read-pdf` logs).

A second Windows-only blocker hidden behind the first cannot be excluded here:
29 is an upper bound until the native recount.

### Preconditions

- `core/src/platform/paths.ts` is string-only with a `platform` parameter
  (header, lines 9-12) and exported at `core/src/index.ts:42`.
- On the oracle rows, `path.posix.basename` and `path.win32.basename` agree with
  the helper below (checked on Bun 1.4.3: `C:\` → `""`, `C:x.png` → `x.png`,
  `\\srv\share\` → `share`, `a\b` → `a\b` posix and `b` win32).
- `displayName` is used only for names: `builtins.ts:261`,
  `image-file.ts:92,152`.
- `builtins.ts` already imports values from `@tentacle/core` (lines 21-37).
- Extra sites:
  - `agent/src/hooks.ts:66-71`, basename of a hook command; display and log label
    (`hooks.ts:542,570`).
  - `cli/src/connect-device.ts:214`, basename of the daemon's cwd for the pairing
    label. The daemon derives the same label with `basename`
    (`daemon/src/pairing-handler.ts:344`).
  - `core/src/path-locks.ts:47-50`, `pathResource` is a basename. On win32 `src\a.ts`
    and `a.ts` get different resources, so the round executor
    (`tools/src/concurrency.ts:31-34`) can treat two accesses to one file as
    independent.
  - `tui/src/read-highlight.ts:85-91`, basename for `Dockerfile`-style names.
- `process.platform` can be redefined and restored inside a `bun test`
  (checked on 1.4.3). The parallel gate gives each file a fresh global.

### Design

1. `platform/paths.ts`:

   ```ts
   /** The last segment of `path`, as `path.posix` / `path.win32` `basename` give it; "" for a root. */
   export function pathBaseName(path: string, platform: string): string {
     const parts = isWin(platform)
       ? path.replace(/^[A-Za-z]:/, "").split(/[\\/]/)
       : path.split("/");
     return parts.filter((part) => part !== "").at(-1) ?? "";
   }
   ```

   Callers keep their own fallback for `""`, so POSIX output is unchanged.
2. `builtins.ts`: only `displayName` changes. Its body becomes
   `return pathBaseName(path, process.platform) || path;`, its docblock drops the
   "kept local / `path.basename`" reasoning, and `pathBaseName` joins the existing
   core import. Nothing else in this file: `feat/desktop-control-d1` edits it in
   parallel.
3. `image-file.ts`: the same one-line body.
4. `hooks.ts`: `hookName(spec, platform: string = process.platform)`; the
   basename is `pathBaseName(first, platform) || first`.
5. `path-locks.ts`: `pathResource` takes
   `key.split(/[\\/]/).filter((p) => p !== "").at(-1) ?? ""`. `lockKey` is
   unchanged. Update the docblock.
6. `read-highlight.ts`: `.split("/")` becomes `.split(/[\\/]/)`.
7. `connect-device.ts`:

   ```ts
   const flavour = /^([A-Za-z]:|\\\\)/.test(self.cwd) ? "win32" : "linux";
   const label = pathBaseName(self.cwd, flavour);
   ```

8. `release.ts`: add to `ReleaseDeps`
   `readonly glob?: { readonly sep: string; readonly scan: (pattern: string) => Iterable<string> }`.
   The default is `sep` from `node:path` and
   `new Bun.Glob(pattern).scanSync({ cwd: root })`. Then
   `scan = (p) => [...glob.scan(p)].map((f) => f.split(glob.sep).join("/")).sort()`.
   On POSIX the map is the identity.

### Files

1. `packages/core/src/platform/paths.ts` (add `pathBaseName`)
2. `packages/core/src/path-locks.ts`
3. `packages/agent/src/hooks.ts`
4. `packages/tools/src/builtins.ts` (helper and its import only)
5. `packages/tools/src/image-file.ts`
6. `packages/cli/src/connect-device.ts`
7. `packages/tui/src/read-highlight.ts`
8. `scripts/release.ts`
9. `changelog.d/windows-paths-2.fixed.md`:
   `- **Windows paths.** File reads, hook labels, pairing labels and syntax highlighting now show or use the file name of a Windows path instead of the whole path, parallel tool calls recognise the same file name behind a \`\\\` separator, and \`bun run release\` finds its package files on Windows.`
10. Tests (below). No protocol or persisted-format change.

### Failure modes

| Case | Behaviour |
|---|---|
| Root or empty path (`/`, `C:\`, `""`) | helper returns `""`; tools show the path, hooks show the word, `connect` adopts no label (`isPairingName("")` is false, as today) |
| Trailing separator | ignored, as today |
| POSIX name containing `\` | tools, hooks: unchanged. `pathResource`: may serialise two files (safe). Highlight: may pick another language (cosmetic). `connect`: unchanged unless the cwd starts like a drive or UNC path, which an absolute POSIX cwd never does |
| Mixed separators on win32 (`C:/a\b.png`) | both split |
| Windows host, POSIX environment path | win32 splits `/` too |
| Release glob with no match | as today (`has no version`) |
| Version skew | none: no wire or disk change; an already adopted full-path pairing label is not rewritten (`adopted` needs `record.project === undefined`) |

### Tests

Red before green. For a new function or seam, first add it with **today's
behaviour** (helper = `/`-only split; glob seam without the `map`;
`hookName` ignoring `platform`), so that red is an assertion and not an import or
type error. Paste the red output into Execution.

| File | Property | Red on |
|---|---|---|
| `core/test/platform-paths.test.ts` | table: `pathBaseName(p, "win32") === path.win32.basename(p)` and `(p, "linux"/"darwin") === path.posix.basename(p)` over the rows in Preconditions plus `C:/a/b.png`, `a/b/`, `/`, `""`, `.`, `a/..`, and `path.win32.join` / `path.posix.join` products | win32 rows with `\` or a drive |
| `core/test/path-locks.test.ts` | `src\a.ts`, `C:\ws\A.ts` → `path:a.ts`; `/` → `path:` | backslash rows |
| `tools/test/fs-read-image.test.ts` | with `process.platform` stubbed to `win32` (restore in `finally`) and a fake `env.readBytes` + store: reading `C:\ws\shot.png` gives a marker starting `[image shot.png`; one HEIC refusal starts with the bare name | full path in marker |
| `tools/test/fs-read-pdf.test.ts` | same stub, `C:\ws\report.pdf` with the existing fixture → `[pdf report.pdf:` (this pins `builtins.ts`; if the stub disturbs the PDF worker, use bytes with a `%PDF-` head that fail as corrupt non-text and assert the error starts `report.pdf:`) | full path |
| `agent/test/hooks.test.ts` | `C:\hooks\guard.cmd` → `guard.cmd` on `win32`, unchanged on `linux`; package prefix kept | win32 row |
| `cli/test/connect-device.test.ts` | `foldDiscovery`, record without `project`: cwd `C:\w\proj` and `\\srv\share\proj` adopt `proj`; `/srv/app` adopts `app`; `/` adopts none | Windows rows |
| `tui/test/read-highlight.test.ts` | `C:\w\Dockerfile`, `src\Makefile`, `C:\w\Dockerfile:1:5` resolve like their `/` forms | all three |
| `scripts/test/release.test.ts` | for `path.posix` and `path.win32`: inject `glob { sep: p.sep, scan }` returning `p.join(...)` fixture matches; `runRelease(["0.1.0"])` returns 0, bumps `packages/*` and `apps/r`, leaves `apps/m`, summary uses `/` | win32 row: `has no version` |

Non-vacuity: the two tool tests must each fail when their own `displayName` is
reverted. Iterate per file, then `bun run check`.

**After merge (orchestrator):** native recount on the Windows PC of
`scripts/test/release`, `tools/test/fs-read-image`, `tools/test/fs-read-pdf`,
`cli/test/image-view-wiring`. Expected 29 fewer fails; also run the new tests
there.

### Notes / debt (deliberately left)

Found by grep; none has a test proving behaviour on Windows. The first two touch
confinement and should be checked in W3, from code reading only so far:

- `tools/src/search.ts:190-210`: `confinePath` refuses only a leading `/` and
  `/`-split `..`, so `C:\…` and `..\…` pass its check. The recount has search
  failing on `/bin/sh`; **W3 must close this before search works natively.**
- `cli/src/workflow-files.ts:355-361` splits on `/` only, while
  `core/src/workflow-spec.ts:408` accepts `\`: the per-prefix check is coarser on
  win32. Effect not verified.
- `lockKey` (`path-locks.ts:20-36`): `a\f` and `a/f` take two edit locks on win32.
- `cli/src/update.ts:311`: unreachable on win32 (`update.ts:236` throws first) → W11.
- `scripts/coverage-badges.ts:199` and its lcov lookup: win32 separator of lcov
  paths not verified (release badges).
- `pod-cleanup`, `container-cleanup`, `pod-resident` already normalise `\`
  (`.exe` is W4). `pod-binary.ts:322` is a pod path. `voice-spawn.ts:157` gets a
  path built with `/` (`useVoice.ts:162`). `workspace-mount.ts` is W8.

## Execution

*— deepseek-v4.1-flash, 2026-11-30*

**Load-bearing check first.** The Context repro, re-run on this branch before any
edit (`.tentacle/tmp/windows-paths-2/repro.ts`), printed exactly the plan's
output — `release lookup: undefined · pathResource: path:src\a.ts | path:a.ts ·
hookName: C:\hooks\guard.cmd · language: undefined | dockerfile`. After the
change: `pathResource: path:a.ts | path:a.ts`, `language: dockerfile |
dockerfile`; `hookName` still shows the whole word because the repro passes no
`platform` and POSIX keeps a `\` in a name (by design, D1).

**As built, in dependency order** (each slice red on an assertion first, then
green — the RED body was the pre-fix behaviour, not an import error):

1. `core/src/platform/paths.ts` — `pathBaseName(path, platform)` as designed
   (docblock added; exported through the existing `export *` at
   `core/src/index.ts:42`). Red: body was today's `/`-only split → 2 fails
   (`C:\` received instead of `""`). Green: 15 pass. Test
   `core/test/platform-paths.test.ts` is a table asserted against
   `path.win32.basename` / `path.posix.basename` over the Precondition rows plus
   `C:/a\b.png`, `//`, `\\?\C:\a\b.txt` and `join` products; I verified the
   helper agrees with node on every row before writing it.
2. `core/src/path-locks.ts` — `pathResource` splits on `[\\/]` on every
   platform; docblock says why. Red: `path:src\a.ts` (2 fails). Green: 9 pass.
   A root keeps no basename (`/` → `path:`, `C:\` → `path:c:`).
3. `agent/src/hooks.ts` — `hookName(spec, platform = process.platform)`, the
   local split replaced by `pathBaseName` (value import added; the file had only
   type imports from core). Red: `C:\hooks\guard.cmd` (1 fail). Green: 24 pass.
4. `tools/src/image-file.ts` and `tools/src/builtins.ts` — `displayName` is
   `pathBaseName(path, process.platform) || path`, docblocks reworded as
   designed. Red carried by the new tests with `process.platform` stubbed to
   `win32` (restored in `finally`) and a fake `readBytes`: image marker
   `[image C:\ws\shot.png…` and the HEIC refusal naming the full path. Green:
   22 pass; PDF marker `[pdf C:\ws\report.pdf: 2 pages…` → green 27 pass. The
   plan's fallback for a disturbed PDF worker was **not** needed: the real
   extraction runs fine under the stub.
5. `cli/src/connect-device.ts` — flavour from the cwd's shape (drive or UNC
   prefix) then `pathBaseName`. Red was sharper than the plan predicted: the old
   code adopted the WHOLE `C:\w\proj` as the pairing label (`isPairingName`
   accepts it), so a Windows record got a nonsense label, not merely no label.
   Green: 14 pass; `/` still adopts none.
6. `tui/src/read-highlight.ts` — `.split(/[\\/]/)`. Red: `undefined` for
   `C:\w\Dockerfile`. Green: 28 pass.
7. `scripts/release.ts` — `ReleaseDeps.glob { sep, scan }`, default `sep` from
   `node:path` + `Bun.Glob(...).scanSync({cwd: root})`, and
   `scan = (pattern) => [...glob.scan(pattern)].map((f) => f.split(glob.sep).join("/")).sort()`.
   Red (seam wired but no map, as the plan prescribes) → win32 row exits 1;
   green with the map → 40 pass; the release summary also reads
   `packages/cli/package.json` (no `\`) and `apps/m` stays untouched.
8. `changelog.d/windows-paths-2.fixed.md`, the plan's bullet verbatim.

**Mutations (non-vacuity), each reverted immediately; all mutated lines are
back, `rg 'MUTATION|RED step'` finds none of mine:**

| Mutation | Result |
|---|---|
| `pathBaseName` = `/`-only split | `core/test/platform-paths.test.ts` 2 fail |
| `pathResource` = old `lastIndexOf("/")` | `core/test/path-locks.test.ts` 2 fail |
| `hookName` ignoring `platform` | `agent/test/hooks.test.ts` 1 fail |
| `image-file.displayName` → `return path` | `tools/test/fs-read-image.test.ts` 9 fail |
| `builtins.displayName` → `return path` | `tools/test/fs-read-pdf.test.ts` 3 fail |
| `foldDiscovery` old `split("/")` | `cli/test/connect-device.test.ts` 1 fail |
| `languageForPath` old `.split("/")` | `tui/test/read-highlight.test.ts` 1 fail |
| release seam without the `/`-map | `scripts/test/release.test.ts` win32 row: exit 1 |

**Drift from the Implementation:** none in behaviour. Two cosmetic choices: the
`pathBaseName` docblock wording, and the `ReleaseDeps.glob` docblock (it names
the Windows shape the seam exists for). No schema change, so
`packages/protocol/schema/protocol.json` needs no regeneration and
`PROTOCOL_VERSION` is untouched. `TODO.md` untouched, as instructed. **Not
verified here:** anything native to Windows — the gate ran on macOS (see
Review/after-merge note); the win32 rows are exercised through the platform
parameter, a stubbed `process.platform` and an injected glob, which is what the
plan's Tests table specifies.


## Review

*— claude-opus-5-5, 2026-11-30 (fresh context; different model from the executor, DeepSeek, and from the planner, Sonnet)*

**Verdict: APPROVE.** No HIGH or MEDIUM findings.

- **Gate:** 8 touched files 179 pass / 0 fail; `bun run lint` clean; `bun run
  typecheck` clean. Full `bun run test`: 22400 pass / 5 skip / 0 fail. A first
  run had 2 fails that did not happen again on the re-run. They were not in the
  touched files, and the diff adds no skip/`skipIf`.
- **Mutation (8/8 caught, tree byte-identical after, `git status` clean):** the
  `displayName` revert in builtins.ts made the pdf test fail (1 fail). The same
  revert in image-file.ts made the image tests fail (2). Dropping the release
  `.map` sep fold failed 1; the `/`-only split in `pathResource` failed 2;
  `connect-device` hardcoded to linux failed 1; `hookName` ignoring `platform`
  failed 1; the `/`-only split in `languageForPath` failed 1; dropping the drive
  strip in `pathBaseName` failed 2.
- **Premises checked:** `core/index.ts:42` re-exports `platform/paths.ts`; every
  `hookName` call passes one argument (`hooks.ts:541,569,618,657,675,725`), so no
  `.map(hookName)` can slip an index in as `platform`; `displayName` is used only
  for names; `release.ts` has a single `Bun.Glob` site.
- **Attacks tried:** (1) a POSIX name containing `\`: tools/hooks are unchanged,
  and `pathResource` can only serialise more (safe direction). (2) A Windows
  `Bun.Glob` that answers with `/`: splitting on `\` is then the identity, so it
  is harmless. (3) A remote cwd of `/` or `C:\` gives `""`, `isPairingName` is
  false, and no label is adopted. (4) The stubbed `process.platform` is restored
  in `finally` and each file gets a fresh global under the parallel gate.
  None of these found a defect.
- **§7:** no protocol, persistence or trust-path change. The connect label is
  display-only, and it is adopted only when `record.project === undefined`.
- **Unverified:** native Windows behaviour. That needs the post-merge recount on
  the Windows PC.
- **Executor:** stayed inside the plan's file list, and the tests match the
  plan's table.
