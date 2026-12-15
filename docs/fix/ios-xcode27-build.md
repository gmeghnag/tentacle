# fix/ios-xcode27-build — The iOS app builds again on Xcode 27.2

> **Status:** execution: e2e green on the branch; waits for the owner's merge OK
> **Branch:** `fix/ios-xcode27-build`
> **Type:** fix · **Size:** S · **Blast:** cross-module · **Suited:** Opus executes + standard Review (build dependency of `apps/mobile` only; no protocol/persistence/IO path)
> **Changelog:** none (build-toolchain fix, no user-visible behaviour change)

## Context

*— claude-opus-5-5, 2026-12-14*

Xcode was updated to 27.2 (Swift 6.4.2, `swiftlang-6.4.2.1.9`) on 2026-12-14. The next
TestFlight build (18, `run-testflight-1412.sh`) stopped at the very first step, the
e2e gate's Release simulator build of main `53391b1c0`: the **Swift compiler crashes**
compiling the `ExpoModulesCore` pod, so the app cannot be built at all (simulator or
device archive), and build 18 cannot ship.

**Repro** (2026-12-14 00:21, main `53391b1c0`, Xcode 27.2):

```
$ scripts/e2e-gate.sh 0B43D716-…,0FA4B51F-…
e2e:mobile run 1797204087347 on 2 simulators
build/install failed (exit 1)

apps/mobile/.expo/xcodebuild.log:
Please submit a bug report (https://swift.org/contributing/#reporting-bugs) and include the crash backtrace.
Stack dump:
3.	While evaluating request ASTLoweringRequest(Lowering AST to SIL for module ExpoModulesCore)
4.	While silgen visitDecl 'AsyncFunctionDefinition' (at …/expo-modules-core@58.0.24/…/ios/Core/Functions/AsyncFunctionDefinition.swift:25:8)
5.	While silgen emitFunction SIL function "@$s15ExpoModulesCore23AsyncFunctionDefinitionC5build10appContext…"
6.	While silgen closureexpr SIL function "…build10appContext…cfU_"
Failed frontend command:
SwiftCompile normal arm64 (in target 'ExpoModulesCore' from project 'Pods')
Command SwiftCompile failed with a nonzero exit code
```

## Implementation

*— claude-opus-5-5, 2026-12-14*

### Load-bearing assumption

The crash is triggered by ONE line in the crashing closure of
`AsyncFunctionDefinition.build(appContext:)`, line 200:
`case .failure(let error as any Error):`. expo-modules-core 58.0.30 (and 58.2.2) change
exactly that line to `case .failure(let error):`; `diff` of the two npm tarballs'
`AsyncFunctionDefinition.swift` shows only `200c200`. **Proved empirically**: with that
one line changed by hand in the 58.0.24 copy (then reverted), the same e2e Release
simulator build compiled `ExpoModulesCore` with no crash, installed, and ran a flow
(run `1797204365290`, 2026-12-14 00:26–00:33).

### Preconditions

- `expo@58.0.17` (our pin, `apps/mobile/package.json:14`) declares
  `"expo-modules-core": "~58.0.24"` (`bun.lock`, the `expo` entry), so 58.0.30 is
  **inside the range expo itself accepts**: no SDK change.
- The smallest `expo` 58.0.x that pins ≥ 58.0.30 is `expo@58.0.23` (`~58.0.30`), but it
  also moves ~12 other expo packages (`@expo/cli`, `expo-file-system`, `expo-asset`,
  `babel-preset-expo`, …), and the app pins `expo-file-system` 58.0.10 exactly, so that
  bump would leave two copies of it.

### Design

A `bun patch` of `expo-modules-core@58.0.24` that carries ONLY the upstream one-line fix
(line 200, `case .failure(let error as any Error):` → `case .failure(let error):`), the
same line 58.0.30 changed. `expo` stays 58.0.17 and the native module stays 58.0.24; the
only Swift change is that one line, which the probe already showed compiles on Xcode 27.2.
`bun patch` copies the package first, so the shared bun cache entry of 58.0.24 stays
pristine; the patched copy is a separate cache entry (`…@@@1_patch_hash=…`).
Drop the patch when `expo` is next bumped to a version whose expo-modules-core carries
the fix (≥ 58.0.30, i.e. `expo` ≥ 58.0.23 together with the react-native it needs).

(First attempt, abandoned — see Execution: a root `overrides` to expo-modules-core
58.0.30. It builds past the crash but fails to compile `ExpoRootViewController.swift`:
`cannot find 'RCTStatusBarAppearance' in scope`, so 58.0.30 needs a newer react-native than
our 0.88.0.)

### Files

- `patches/expo-modules-core@58.0.24.patch`: the one-line diff.
- `package.json`: `patchedDependencies`.
- `bun.lock`: `patchedDependencies` (3 lines).

### Failure modes

- The pattern change alters behaviour: `result` is a `Result<_, Exception>`-shaped value,
  and `let error` binds the same value without the existential cast. Upstream shipped exactly
  this in 58.0.30. Runtime is covered by the FULL mobile e2e gate on this branch.
- A future `bun install` with a different expo-modules-core version: the patch is keyed
  `expo-modules-core@58.0.24`, so it simply stops applying, and the crash returns loudly
  on Xcode 27.2 (no silent drift).
- An older Xcode: the patched line is plain Swift, valid on both.

### Tests

No unit test can pin a compiler crash. The proof is the build itself: RED = the e2e
gate's Release build on main `53391b1c0` (the repro above); GREEN = the same gate on
this branch (Execution). Mobile typecheck plus `bun test apps/mobile/test` must stay green.

## Execution

*— claude-opus-5-5, 2026-12-14*

1. Probe (no commit): the one-line change applied in place to
   `main-ro/node_modules/.bun/expo-modules-core@58.0.24…/AsyncFunctionDefinition.swift`.
   The single-flow gate compiled the app (no Swift crash), installed it, and ran
   `60-sessions-swipe`, which failed its swipe-open assertion. That is a separate question,
   answered by the full gate below. The edit was then reverted: the file is byte-identical to
   the npm 58.0.24 tarball, and the bun cache copy was never touched (link count 1).
2. First attempt (`dda4f30dc`): root `overrides` `"expo-modules-core": "58.0.30"`, lockfile
   diff limited to expo-modules-core / -jsi / -macros. tsc, biome and
   `bun test apps/mobile/test` (7023 pass) were green, but the e2e Release build FAILED:
   `ExpoRootViewController.swift:11:12: error: cannot find 'RCTStatusBarAppearance' in scope`
   (58.0.30 needs a newer react-native than 0.88.0). **Drift from the original plan**,
   which was to bump to the smallest patch release carrying the fix.
3. Switched to `bun patch` (`72316f3d0`): override reverted, `bun patch
   expo-modules-core@58.0.24`, line 200 edited, `bun patch --commit`. After a clean
   `rm -rf node_modules && bun install`, only 58.0.24 is installed, patched, and
   `expo@58.0.17` links to it. The bun cache's original 58.0.24 entry still has the
   unpatched line. tsc + biome: OK.
4. `bun test apps/mobile/test` on `72316f3d0`: 7023 pass, 0 fail.
5. Full mobile e2e gate on `72316f3d0`, Xcode 27.2, parallel on both local sims
   (`.tentacle/tmp/orchestration/e2e-branch-1412.sh`, 2026-12-14 00:41–01:54). The Release
   simulator build compiled, with no Swift crash. **85 passed, 1 failed, 7 quarantined (of 94)**. The
   one failure, `27-activity` on 0FA4B51F, passed when rerun alone (flake rule: one rerun):
   **GATE green**. `52-hscroll-swipe` and `60-sessions-swipe` (fix/swipe-axis-lock) passed.
6. Not done here: the device archive and TestFlight upload (build 18). That waits for the
   owner's merge OK, then `run-testflight-1412.sh` runs from main.

## Review

*— claude-sonnet-5-5, 2026-12-15*

**Verdict: PASS**

- Patch: diffing the npm tarballs 58.0.24 and 58.0.30 of `AsyncFunctionDefinition.swift` shows only `200c200`. Our patch is that one line and nothing else.
- Consistency: `bun install --frozen-lockfile` reports no changes. `package.json` and `bun.lock` both key `expo-modules-core@58.0.24`.
- Patch apply: the installed copy has the fixed line 200. The original bun cache entry (`expo-modules-core@58.0.24@@@1`) still has the unpatched line. The patched copy is a separate `_patch_hash` entry.
- Drift: `git diff main...HEAD` on package.json and bun.lock adds only the `patchedDependencies` blocks (3 lines each). No dependency moved.
- Gates: `bun run typecheck` and `bun run lint` are clean. I did not run the full test suite, because the change touches no TS. The e2e result is taken from Execution.
- Finding (minor, non-blocking): the removal note says when to drop the patch, but not how. To remove it: delete `patches/expo-modules-core@58.0.24.patch`, the `patchedDependencies` entry in `package.json`, and the one in `bun.lock` (or run `bun install` after editing). It is also keyed to the exact version, so a version bump fails loudly rather than silently.
