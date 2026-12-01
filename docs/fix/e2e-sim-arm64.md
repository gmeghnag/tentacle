# fix/e2e-sim-arm64 — the e2e build compiles the simulator app for the host arch only

Type: fix · Size: S · Blast: contained · Suited: Sonnet

> **Status:** implementation (APPROVED)
> **Branch:** `fix/e2e-sim-arm64`
> **Size:** S · **Blast:** contained · **Suited:** Sonnet, standard Review
> **Changelog:** none (test harness only)

## Context

*— claude-sonnet-5-5, 2026-12-01*

Owner, 2026-12-01 ~02:40: while a chain ran its mobile e2e on an Apple-silicon
Mac, ~12 `clang -triple x86_64-apple-ios15.1-simulator` processes ran at once.
Nothing runs that slice, and the wasted CPU made other gates flake.

Constraints: test harness only (no app behaviour change, no changelog). Only the
host simulator arch is built. No `EXCLUDED_ARCHS` in the shipped app config. The
device / Release build for distribution stays untouched.

Cause (static):

- The one build site is `buildAndInstall` (`apps/mobile/e2e/run.ts:1486-1531`):
  `expo prebuild`, then `expo run:ios --configuration Release --device <udid>
  --no-bundler`.
- `@expo/cli` 58.1.14 (`bun.lock:468`), `build/src/run/ios/XcodeBuild.js:277-316`,
  passes `xcodebuild` the destination `id=<udid>`, the configuration, the scheme
  and two unrelated settings: no `ARCHS`, no `ONLY_ACTIVE_ARCH`.
- Expected, **not yet observed here**: the generated Release configuration leaves
  `ONLY_ACTIVE_ARCH` off, so both simulator slices build. `apps/mobile/ios` is
  generated and absent in this worktree. The before-run below proves it.

**Repro** (executor, before any edit; no build was run while planning, so there
is no output yet — paste it here or in Execution): see *Execution protocol*,
"before" run. Expected: both `x86_64-apple-ios…-simulator` and
`arm64-apple-ios…-simulator` in the raw xcodebuild log.

## Implementation

*— claude-sonnet-5-5, 2026-12-01* — **APPROVED** (owner delegated the details)

#### Orchestrator decisions

1. **Lever: `XCODE_XCCONFIG_FILE`**, set only in the env of the harness's
   `expo run:ios` child, pointing at a committed file in `apps/mobile/e2e/`.
2. **Setting: `ONLY_ACTIVE_ARCH[sdk=iphonesimulator*] = YES`.** It follows the
   destination's arch, so it hardcodes no arch (arm64 here, x86_64 on an Intel
   host), and the SDK condition keeps device builds out even if the env leaked.
3. Rejected: `expo run:ios` flags (not forwarded, see below); Debug
   configuration (the gate tests the shippable Release build, `run.ts:1478-1484`);
   `EXCLUDED_ARCHS` or a config plugin (changes the shipped app config);
   replacing expo with our own `xcodebuild` call (more code, and `builtAppPath`
   reads expo's log, `shard.ts:380-389`).
4. No cache-key schema bump: an already cached universal app stays valid.
5. No §7 trust rule is touched.

### Load-bearing assumption

An `XCODE_XCCONFIG_FILE` holding that line makes the `id=<udid>` Release
simulator build compile arm64 only, for the app, its extensions and the Pods.

- The env reaches `xcodebuild`: `XcodeBuild.js:264-274` spreads `process.env`
  into the options used by `spawn('xcodebuild', …)` (`:319`, `:401-415`).
- It wins over every target: `xcodebuild.1:917-920` (Xcode's man page): the file's
  settings apply to all targets and override all other settings, command line
  included.
- **Not proven empirically** (`xcodebuild` needed an approval the planner did not
  have): that `ONLY_ACTIVE_ARCH` resolves to arm64 alone for an `id=`
  destination. The after-run proves it.
- **Fallback, only if x86_64 still shows in the after-run:** first check the
  variable reached xcodebuild. If it did, change the line to
  `ARCHS[sdk=iphonesimulator*] = arm64`, set the env only when
  `process.arch === "arm64"`, adjust the test, and record the drift. If x86_64
  still shows, STOP.

### Preconditions

- No flag route: `run/ios/index.js:34-55` parses with `permissive: true`, and
  `:87-100` hands `runIosAsync` a fixed option list, so extra `xcodebuild`
  arguments are dropped.
- `buildAndInstall` is the only build caller path (`run.ts:1385`, inside
  `resolveApp`; `parallel.ts:187` and `run.ts:1033` both go through it).
- The harness env is `maestroEnv()` plus `CI` (`run.ts:1487-1490`), a copy of the
  process env (`run.ts:323-334`).
- Files under `apps/mobile/e2e/` are outside the app cache key
  (`shard.ts:419-425`), so measuring needs `--no-app-cache`.
- The raw log with compiler targets is `apps/mobile/.expo/xcodebuild.log`
  (`XcodeBuild.js:489-501`, gitignored at `.gitignore:40`), overwritten by each
  build. The run dir's `build-ios<major>.log` is expo's formatted output.

### Design

- New `apps/mobile/e2e/sim-arch.xcconfig`: a short `//` comment and the one
  setting line.
- `run.ts`: the `run:ios` spawn gets
  `{ ...env, XCODE_XCCONFIG_FILE: join(REPO, "apps", "mobile", "e2e", "sim-arch.xcconfig") }`.
  The prebuild spawn is unchanged. If the incoming env already had a different
  `XCODE_XCCONFIG_FILE`, the harness value wins and one `console.log` line says
  so.
- Test seam, no behaviour change: export `buildAndInstall` and give it an optional
  last parameter `spawn` (default `Bun.spawn`) used for both children.

### Files

1. `apps/mobile/e2e/sim-arch.xcconfig` (new)
2. `apps/mobile/e2e/run.ts` (`buildAndInstall` only)
3. `apps/mobile/test/e2e-sim-arch.test.ts` (new)
4. `docs/fix/e2e-sim-arm64.md` (Execution)

Nothing in `app.json`, plugins, targets, `scripts/e2e-gate.sh` or any release
path. No changelog fragment.

### Failure modes

- Setting ignored (future Xcode or expo): the build is universal again, slower
  but correct. The test pins the wiring, not Xcode; the after-run pins the effect.
- xcconfig file missing or renamed: the test fails on the existence check.
- Inherited `XCODE_XCCONFIG_FILE`: replaced for this child, with a log line.
- Prebuild fails: unchanged, its code returns and `run:ios` is not spawned.
- Device / TestFlight builds: they do not go through this child, and the setting
  is conditional on the simulator SDK.
- Cached universal app from before: reused, still installs and runs.
- Intel second Mac: the remote half installs the primary's app
  (`remote-plan.ts:273-285`, `--app … --prebuilt`), now arm64 only, so the install
  fails loudly with a non-zero code. Accepted: the configured second Mac is Apple
  silicon.
- Old x86_64 objects in DerivedData: unused, no convergence issue.

### Tests

`apps/mobile/test/e2e-sim-arch.test.ts`, with a fake `spawn` recording argv and
options and returning `{ exited: Promise.resolve(0) }`; `runDir` under
`.tentacle/tmp/e2e-sim-arm64/`. No real xcodebuild.

1. The `run:ios` call's env has `XCODE_XCCONFIG_FILE`, an absolute path to an
   existing file.
2. That file's lines, minus blanks and `//` comments, are exactly
   `["ONLY_ACTIVE_ARCH[sdk=iphonesimulator*] = YES"]` (no `EXCLUDED_ARCHS`, nothing
   unconditional).
3. The argv still carries `--configuration Release` and `--device <udid>`.

Red before green: add the export and seam first, run the test (test 1 must fail
on its assertion, not on an import), then add the file and env. Mutation: drop
the env line, test 1 fails; revert.

### Execution protocol (the proof)

Worktree root. `bun install` first if `apps/mobile/node_modules` is missing. Use
an iOS 26 simulator nobody else is using. No other `xcodebuild` running
(`pgrep -fl xcodebuild`); record `uptime` before each run.

For **before** (harness unmodified) and then **after**:

1. Cold build: remove only the DerivedData folder whose `info.plist`
   `WorkspacePath` is inside **this worktree**, if any. Never another one.
2. `/usr/bin/time -p scripts/e2e-gate.sh <udid> --ios 26 --only 01-shell --no-app-cache`
3. Archs:
   `grep -ohE '(arm64|x86_64)-apple-ios[0-9.]+-simulator' apps/mobile/.expo/xcodebuild.log | sort | uniq -c`
4. Immediately (step 1 of the next run deletes it):
   `lipo -archs <path>/tentacle.app/tentacle`, path from the `app: built …` line;
   same for each `PlugIns/*.appex` binary.
5. Times: total from step 2; build + install from
   `stat -f '%B %m' <runDir>/build-ios26.log`.

Pass: before shows both archs; after shows no x86_64 line and `lipo` says
`arm64`; the `01-shell` gate exits 0. Report both wall times as measured (one
sample each; the first run may warm shared caches, so say so). With
`--no-app-cache` an existing cache entry for the key is not replaced
(`storeApp` keeps it): take `lipo` from the `app: built` path, not the cache.

Then `bun run check`.

## Execution

*— claude-sonnet-5-5, 2026-12-01*

### Load-bearing check, static part (holds)

- `XcodeBuild.js:264-274` (`@expo/cli` 58.1.14) spreads `process.env`; `:319`
  passes those options to `spawn('xcodebuild', …)`.
- `XcodeBuild.js:281-312`: the args carry `id=<udid>`, no `ARCHS`, no
  `ONLY_ACTIVE_ARCH`.
- `xcodebuild.1:917-920`: the file's settings apply to all targets and override
  all others.

### As built

1. `run.ts`: exported `buildAndInstall` with the `BuildSpawn` seam (default
   `Bun.spawn`), no behaviour change.
2. `apps/mobile/test/e2e-sim-arch.test.ts` (new), RED on the seam-only code:
   4 pass, 3 fail; test 1 on `expect(existsSync(file)).toBe(true)`,
   `Received: false`.
3. `apps/mobile/e2e/sim-arch.xcconfig` (new) and the `run:ios` env + log line:
   7 pass, 0 fail.

Mutations (each reverted):

| mutation | result |
|---|---|
| `run:ios` env back to plain `env` | 3 fail (tests 1, 2, inherited) |
| xcconfig line made unconditional (`ONLY_ACTIVE_ARCH = YES`) | 1 fail (test 2) |

With `e2e-gate`, `e2e-shard` and `e2e-remote` tests: 158 pass, 0 fail. Two
earlier runs of the same four files had 1 and 2 fails at load average ~28 (another
chain was building); the failing tests were not identified. `biome check` clean
on the changed TS files.

### Drift

- Four tests beyond the plan's three (failure modes): prebuild env untouched,
  failed prebuild, inherited variable replaced with one log line, no line
  otherwise.
- No changelog fragment, as the plan and AGENTS §10 say for a test harness (the
  spawn brief's template line asked for one).

### PENDING: the real before/after proof (NOT run)

At 02:33-02:37 on 2026-12-01 the `desktop-control-d4b` chain was running the e2e
harness and its `xcodebuild` on the assigned simulator (`0B43D716-…`, the only
booted one). One iOS build at a time, so no build was started here: **the
load-bearing assumption is not proven empirically** and no wall times exist.

To run when `pgrep -fl 'e2e/run.ts|xcodebuild'` shows no other run, from the
worktree root, following *Execution protocol*:

1. Before: in `run.ts`, change the `run:ios` env back to plain `env`
   (behaviourally the base harness); run
   `scripts/e2e-gate.sh <udid> --ios 26 --only 01-shell --no-app-cache`; record
   the GATE lines, the arch count and `lipo`.
2. After: restore `env: { ...env, XCODE_XCCONFIG_FILE: xcconfig }`; cold
   DerivedData; the same command and records.

## Review

*— claude-sonnet-5-5, 2026-12-01* (the spawn brief asked for a
`claude-opus-5-5` signature; the model that ran is `claude-sonnet-5-5`, the same
one that signed the plan and Execution, so this is a fresh context only. The
exec commit is labelled `deepseek`.)

**APPROVE.** No HIGH or MEDIUM finding. The PENDING proof was run here.

### Real build proof (`01-shell`, sim `0B43D716-…`, iOS 26)

"Before" is this tree with the `run:ios` env temporarily set to plain `env`
(restored once `xcodebuild` had started), run with `--no-app-cache`.

| | before (base env) | after (branch) |
|---|---|---|
| gate | `GATE PASS — 1 passed, 0 failed, 0 known-bug, 0 quarantined (of 1; 48 s)` | same line, `47 s` |
| run id | `1796089892122` | `1796089423112` |
| `ONLY_ACTIVE_ARCH` / `ARCHS` in raw log | `NO` / `arm64 x86_64` | `YES` (43 exports, no `NO`) / `arm64` |
| arm64 targets 15.1 / 16.4 / 18.0 | 1896 / 302 / 28 | 1900 / 302 / 32 |
| x86_64 targets 15.1 / 16.4 / 18.0 | 1900 / 302 / 32 | **0 / 0 / 0** |
| `build-ios26.log` birth → mtime | 6 m 32 s | 5 m 54 s |

The only `x86_64-apple` text after the fix is 4 lines listing the swiftmodule
files of the prebuilt `ExpoModulesJSI.framework`. Times are one sample each and
not like for like: "after" ran first, with no `ios/` or `.expo/`, at a higher
load; "before" reused that tree. The gate passes both ways; the red is the arch
rows. **Not verified:** `lipo` on the app and the appex (the command needed an
approval); run `lipo -archs` on the `app: built` path.

### Gate

`e2e-sim-arch`, `e2e-gate`, `e2e-shard`, `e2e-remote`: 158 pass, 0 fail.
`bun run lint`: 2998 files, clean. `bun run typecheck`: clean. The full suite was
not run (brief: touched files).

### Mutations (all killed; tree clean afterwards)

env line dropped: 3 fail · inherited value wins: 1 · variable set on prebuild:
2 · log made unconditional: 1 · prebuild failure ignored: 1 · extra
`ARCHS = arm64` line: 1.

### Premises

TRUE: Context symptom (before column); `XcodeBuild.js:264-274`, `:277-316`,
`:319`, `:489-501`; `run/ios/index.js:34-55`, `:87-100`; `run.ts` `maestroEnv`
and the `resolveApp` build call; `parallel.ts:187`; `shard.ts:380`, `:419-425`;
`remote-plan.ts:273-285`; `.gitignore:40`.

### Attacks tried

- Second build site: none (`run:ios` appears once; both callers use `resolveApp`).
- Pods and extension escape the override: no `ONLY_ACTIVE_ARCH=NO` export left.
- Device/release leak: the variable is only on the harness child, and the setting
  is conditional on the simulator SDK.
- Old universal or new arm64 cache entry: per-worktree cache; the Intel remote
  case is the accepted, loud one in Failure modes.

The executor stayed in scope, declared the missing proof honestly and did not
start a second build while another chain was building.
