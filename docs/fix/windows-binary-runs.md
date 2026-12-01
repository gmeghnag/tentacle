# fix/windows-binary-runs — the Windows binary prints nothing and exits 0

> **Status:** implementation (APPROVED, gated on Execution step 0)
> **Branch:** `fix/windows-binary-runs`
> **Size:** M · **Blast:** cross-module · **Suited:** Sonnet/DeepSeek executes with SSH to the Windows test PC; standard Review (CI workflow + build script + one guard in `main.ts`)
> **Changelog:** `changelog.d/windows-binary-runs.fixed.md`

## Context

*— claude-opus-5-5, 2026-12-01*

The public v0.11.0 release ships `tentacle-bun-windows-x64.exe` (SHA256 `6a8e7900…8a3`, = `SHA256SUMS`).
It prints NOTHING and exits 0 for every argument (`--version`, `--help`, `status`, `definitely-not-a-command`).
So `irm https://tentacle.so/install.ps1 | iex`, which the site advertises, fails with «the downloaded tentacle does not run on this machine».

What the owner saw on the PC (01/12 21:00, Win11 AMD64, PowerShell 5.1):
- `BUN_BE_BUN=1 t.exe --version` → `1.4.3`: the embedded runtime works. Renaming it `tentacle.exe` changes nothing. There is no crash in the event log. Output redirected to a file through cmd is empty too.
- A minimal `bun build --compile mm.ts ww.ts` (2 entrypoints, Bun **1.4.5** on the PC) runs its main and sees `import.meta.main = true`. CI builds with **1.4.3** (`build.yml:33`).
- Why it shipped: the Windows CI smoke checks only the EXIT CODE of `--version` (`.github/workflows/build.yml:79-81`, `run: ./dist/tentacle-… --version`), never what it prints. The windows-distribution native dry run used a stand-in exe.

**What the symptom tells us.** `--help` writes to stdout (`packages/cli/src/main.ts:896-898`). An unknown word is a prompt, which reaches config/model setup and prints an error or a reply. Exit 0 with no byte on either stream means `main()` is never called: the module finishes and the process exits.

**Repro (Mac, 2026-12-01, Bun 1.4.3 = CI's).** `.tentacle/tmp/windows-binary-runs/build.ts` cross-compiled the binary through the real `buildBinary`:
```ts
import { buildBinary } from "../../worktrees/windows-binary-runs/packages/cli/src/pod-binary-build.ts";
const [out, target] = process.argv.slice(2);
console.log(await buildBinary(out, target, undefined));
```
It was run once as `bun build.ts $PWD/win/tentacle bun-windows-x64` and once for `bun-darwin-arm64`.
`graph.ts` / `tail.ts` then parsed Bun's standalone module graph (the 32-byte offsets before the `\n---- Bun! ----\n` trailer, 52-byte module records). Output, trimmed:
```
win/tentacle.exe  entry_point_id=0  0:B:/~BUN/root/tentacle  1:B:/~BUN/root/worker.js  2:B:/~BUN/root/pdf-worker.js  …
mac/tentacle      entry_point_id=0  0:/$bunfs/root/tentacle  1:/$bunfs/root/worker.js  2:/$bunfs/root/pdf-worker.js  …
entry tail (both): …ee.dispose()}}if(import.meta.main)process.exit(await kHo(process.argv));export{kHo as main};
```
Facts this establishes:
- The Windows graph has the same shape as the Mac one, and its entry is module 0, `main.ts`. "The wrong entry runs" (e.g. `worker.js`, whose top level only adds a listener, `worker.ts:368-396`, and would exit 0 silently) is **ruled out**.
- The only gate between evaluating the entry and calling `main()` is the RUNTIME `import.meta.main` check. Bun kept it as written: it did not fold it to a constant at bundle time.
- On Windows the entry module is named `B:/~BUN/root/tentacle`: no `.exe`, forward slashes. The asset runs as `…\tentacle-bun-windows-x64.exe` or `tentacle.exe`, and argv shapes it as `B:\~BUN\root\…`.

**Working hypothesis (one, falsifiable).** On the compiled Windows binary built by Bun 1.4.3 with the release's shape, `import.meta.main` evaluates to `false` in the entry module. So `main.ts:3197` skips `main()`.
The mechanism is not needed for the fix. It is probably a name or separator comparison between the module's path and `Bun.main`, or a 1.4.3 bug fixed by 1.4.5.
**NOT yet verified on Windows.** This planner session could not SSH to the PC, run a local binary or fetch the web (each needed an approval that a non-interactive session cannot get). Execution step 0 settles it with one run.

The TODO.md item `fix/windows-binary-runs` is not in this branch's `TODO.md` (nor on `main` at `3118a1d5`). The index entry is the orchestrator's.

## Implementation

*— claude-opus-5-5, 2026-12-01*

**APPROVED** (orchestrator-delegated). It is gated: if step 0 contradicts the load-bearing assumption, STOP and return to planning (AGENTS §8).

### Load-bearing assumption

In the compiled Windows binary, `main.ts` IS evaluated as the entry (proved above: `entry_point_id=0` is `B:/~BUN/root/tentacle`), but `import.meta.main` is `false` there. A guard that does not consult `import.meta.main` therefore makes `main()` run.
Proof required BEFORE any edit (step 0): the probe below, compiled with Bun 1.4.3 in the release's exact shape, must print `probe main=false …` on the PC and never `probe ran-main`.

### Preconditions

- The binary's entrypoints are exactly `main.ts`, `worker.ts` and `pdf-worker.ts`, in one directory (`packages/cli/src/pod-binary-build.ts:90-94`). `main.ts` is entry 0 (repro above).
- `main.ts` is in no other bundle. Its only importer in `src/` is `packages/cli/src/index.ts:9`, and no source module imports `index.ts` / `@tentacle/cli` (`rg` over `packages`/`apps`, tests excluded: no hit). So a binary-only flag read in `main.ts` can only ever fire in the main entry, never in a worker.
- `buildBinary` already compiles literals into the binary through `define` (`pod-binary-build.ts:126-139`). `version.ts:43-47` reads them with the `typeof X === "string"` guard, which is `undefined` from source and in tests. The new flag reuses this exact seam.
- The pod binary is built by the same `buildBinary` (`pod-binary-build.ts:97-101` doc), so the guard applies there too. It is harmless there: on Linux `import.meta.main` is already `true`, and the guard is an OR.
- `scripts/build.ts:77-112` already reads back the version marker and build marker and prints the version the binary reports (`devBuildVersion(marked, expectedBuild)`). That is exactly the expected `--version` output, so the smoke reuses it.
- `scripts/test/ci-workflow.test.ts` already parses `build.yml` with `Bun.YAML` (`:211-260`), the seam for pinning the smoke step.

### Design

1. **The binary always runs `main()`.** `buildBinary` adds `__TENTACLE_BINARY_ENTRY__: "true"` to `define`. `main.ts:3197` becomes `if (import.meta.main || binaryEntry())`, with `declare const __TENTACLE_BINARY_ENTRY__: boolean | undefined;` and `const binaryEntry = () => typeof __TENTACLE_BINARY_ENTRY__ === "boolean" && __TENTACLE_BINARY_ENTRY__;`, the same pattern as `version.ts:43-47`.
   From source and in tests the flag is undefined, so nothing changes. In any compiled binary `main()` runs exactly once (one `if`, OR'd).
   Rejected: bumping CI to Bun 1.4.5. That fix is unproven and upstream-dependent, and `engines.bun` stays `>=1.4.3`, so a 1.4.3 build would regress. Also rejected: a separate `bin.ts` entry. It moves the embedded root module, and how `import.meta.main` behaves for an inlined non-entry module is a second unknown.
2. **The smoke asserts OUTPUT.** Add a new `scripts/smoke-binary.ts <path>`:
   - It computes the expected version from the binary's own markers: `readBinaryVersion` plus `findAllBuildMarkers` → `devBuildVersion`, as `build.ts:110-112` does.
   - It runs `<path> --version` and `<path> --help` through `Bun.spawnSync`.
   - It fails (exit 1, one `error:` line naming what came back) unless: `--version` exits 0 with stdout exactly `tentacle <expected>\n` (a `\r\n` is normalised), and `--help` exits 0 with non-empty stdout.
   - The decision is a pure exported `checkSmoke(results, expected): string | undefined`.
   - `build.yml` Smoke step: `run: bun scripts/smoke-binary.ts ./dist/tentacle-${{ matrix.target }}${{ matrix.ext }}` with `shell: bash`. It runs for every `smoke: true` target: linux-x64, darwin-arm64, windows-x64.
3. **`bun run compile` smokes itself when the host can run the output.** At the end of `scripts/build.ts`, when `target` is unset or names the host's own os-arch, it calls the same `smokeBinary(built)` and exits 1 on failure. A native build on Windows (the PC, CI) can no longer produce a silent binary unnoticed.

### Files

1. `packages/cli/src/pod-binary-build.ts`: the define, with a comment naming this doc.
2. `packages/cli/src/main.ts`: the guard at `:3197`.
3. `scripts/smoke-binary.ts` (new): `checkSmoke` (pure) + `smokeBinary(path)` + CLI.
4. `scripts/build.ts`: the native-host smoke call.
5. `.github/workflows/build.yml`: the Smoke step runs the script.
6. `scripts/test/smoke-binary.test.ts` (new) and `scripts/test/ci-workflow.test.ts` (one test).
7. `changelog.d/windows-binary-runs.fixed.md`: `- **The Windows binary runs again.** The v0.11.0 \`tentacle.exe\` printed nothing and exited for every command, so \`install.ps1\` refused it; every release binary is now checked for its \`--version\` output before it ships.`

### Failure modes

- **Step 0 shows `main=true`**, or the probe prints nothing at all (the module is not evaluated): the hypothesis is wrong. STOP and report the probe output; do not ship the guard.
- **Double run:** impossible. There is one `if` with `||`, and `main()` ends in `process.exit`.
- **Flag leaks into a worker:** `main.ts` is not in the worker bundles (Preconditions). Execution checks it: `tail.ts` over the new exe must show `__TENTACLE_BINARY_ENTRY__`'s folded guard only in module 0.
- **Source / test runs:** the define is absent, `typeof` gives `undefined`, so behaviour is unchanged. The full gate proves it.
- **Smoke on non-native targets** (linux-arm64, darwin-x64, windows-arm64): not executed, because no runner can run them. This residual is stated, unchanged from today. The fix is target-independent, and windows-x64 covers the Windows path.
- **Expected version wrong** (release vs `+<id>`): it is read from the binary's own markers, which `build.ts` has already verified against `package.json`. So a release build expects the plain version and a dev build `+<id>`.
- **Line endings / console encoding on Windows:** `\r\n` is normalised. Any other byte difference is a real failure.
- **`--help` hangs** (e.g. a regression that waits on stdin): `spawnSync` gets a timeout (10 s), and hitting it is a failure.

### Tests

Red before green, each shown failing first (§9):
- **R1 (the real red, on the PC):** `bun scripts/smoke-binary.ts <v0.11.0 tentacle-bun-windows-x64.exe>` must say `error: --version printed "" (exit 0), expected "tentacle 0.11.0"`. The same command on the fixed, release-shaped exe (`TENTACLE_RELEASE=1 bun run compile` on the PC) passes. This is the property that matters: the binary prints its version.
- **`scripts/test/smoke-binary.test.ts`** (`checkSmoke`, pure):
  - empty stdout with exit 0 → error (the v0.11.0 case);
  - wrong version → error;
  - `\r\n` → ok;
  - non-zero exit → error;
  - empty `--help` → error;
  - exact match → ok.
  Mutation: make `checkSmoke` look only at the exit code, and the empty-stdout case goes red.
- **`ci-workflow.test.ts`:** the `build` job's Smoke step runs `bun scripts/smoke-binary.ts` on the matrix binary, and windows-x64 is `smoke: true`. This is red on today's `build.yml:81`.
- **The guard:** no unit test can show `import.meta.main` false off Windows. Its red/green is R1 (v0.11.0 exe red, fixed exe green), plus a mutation: build on the PC with the define removed → smoke red.

**Execution order.**
- **Step 0:** update `C:\Users\<user>\tentacle-w2` with a git bundle, as in `docs/feat/windows-terminal-tui.md`. Copy the probe (Context: `probe/main.ts` + `probe/build.ts`, compiled with `bun-windows-x64` from the Mac at Bun 1.4.3, or on the PC) to `%TEMP%\tentacle-fix\`. Run it. Record the output here.
- **Step 1:** implement files 1–6.
- **Step 2:** on the PC, run R1 red → green with `TENTACLE_RELEASE=1 bun run compile`.
- **Step 3:** on the PC, run `tentacle.exe "rispondi solo ok"` against a model; the config from the windows-terminal-tui run is acceptable.
- **Step 4:** run `bun run check` on the Mac.
- **Step 5:** delete `%TEMP%\tentacle-fix\`.

The probe source (`.tentacle/tmp/windows-binary-runs/probe/`), pasted because tmp is gitignored:
```ts
// main.ts
process.stderr.write(`probe main=${import.meta.main} Bun.main=${Bun.main} path=${import.meta.path} argv=${JSON.stringify(process.argv)}\n`);
if (import.meta.main) process.stdout.write("probe ran-main\n");
// build.ts (bun probe/build.ts <outfile WITHOUT .exe> [target]): writes empty worker.ts + pdf-worker.ts,
// Bun.build({ entrypoints: [main, worker, pdf-worker], compile: { outfile, target }, minify: true })
```
On 2026-12-01 the probe compiled for both targets (`true 1.4.3`). It was not run: executing a binary needed approval in this session.

## Execution

*— claude-opus-5-5, 2026-12-01*

**Step 0 (load-bearing check): HOLDS.** The plan's probe, compiled on the Mac with Bun 1.4.3, was run on the PC (Win11 AMD64, PC Bun 1.4.5 is irrelevant because the exe embeds its own 1.4.3):
```
probe main=false Bun.main=B:/~BUN/root/probe path=B:\~BUN\root\probe argv=["bun","B:/~BUN/root/probe","a","b"]
probe exit=0                      (no "probe ran-main")
tentacle out=[] exit=0            (the Context repro exe, `--version`)
```
So the entry IS evaluated, and `import.meta.main` is `false`. `Bun.main` uses forward slashes and `import.meta.path` uses backslashes, which is the comparison the plan suspected.

**Step 1: files, in order.**
- `scripts/smoke-binary.ts` (new) contains the pure `checkSmoke`, the pure `nativeTarget(target, platform, arch)`, `smokeBinary(path)` (spawnSync, `stdin: "ignore"`, 10 s timeout) and the CLI.
- `scripts/test/smoke-binary.test.ts` (new) has 8 `checkSmoke` cases and 3 `nativeTarget` cases. `scripts/test/ci-workflow.test.ts` gains one test pinning the Smoke step.
- `.github/workflows/build.yml:82` runs `bun scripts/smoke-binary.ts …` with `shell: bash`.
- `packages/cli/src/pod-binary-build.ts:142` sets `__TENTACLE_BINARY_ENTRY__: "true"`.
- `packages/cli/src/main.ts:3208` is now `if (import.meta.main || binaryEntry())`.
- `scripts/build.ts:118` adds the native-host smoke.
- `changelog.d/windows-binary-runs.fixed.md` is the plan's text.

**Red → green.**
- **Unit:** first `smoke-binary.ts` held an exit-code-only `checkSmoke`, which is the plan's mutation and today's CI semantics. The suite went **7 fail / 24 pass**, every failure on an assertion (e.g. `Expected: "--version printed \"\" (exit 0), expected \"tentacle 0.11.0\"" Received: undefined`), and the ci-workflow test was red on the old `run: ./dist/… --version`. After the real code: **34 pass, 0 fail**.
- **R1 (PC):** `bun scripts/smoke-binary.ts <exe>` was run against four binaries:
  ```
  [tt-diag\tentacle.exe (real v0.11.0, SHA256 6A8E7900…88A3)] exit=1 :: error: --version printed "" (exit 0), expected "tentacle 0.11.0"
  [Context repro exe]                                          exit=1 :: error: --version printed "" (exit 0), expected "tentacle 0.11.0"
  [mut\tentacle.exe (this branch, define removed)]             exit=1 :: error: --version printed "" (exit 0), expected "tentacle 0.11.0"
  [fixed\tentacle.exe (this branch)]                           exit=0 :: smoke ok
  fixed --version => [tentacle 0.11.0]
  ```
- **Guard mutation:** remove the define and the smoke goes red (the `mut` row above). The define was restored afterwards.
- **Flag leak (failure mode):** a byte scan of the whole exe finds the entry call exactly ONCE. In the fixed build it is `r xHo=()=>!0;if(import.meta.main||xHo())process.exit(await kHo(process.argv))`; in `mut`, `xHo` reads the undeclared identifier, so it is `false`. No worker bundle carries it.

**Step 3 (PC):** `fixed\tentacle.exe "rispondi solo ok"` → `ok`, `[usage] rounds=1 … wall=2.9s`, exit=0.

**Mac native `bun run compile`:** `compiled tentacle 0.11.0+20b286cf2ad9 → …/dist/tentacle` then `smoke --version/--help ok`, so the new `build.ts` path runs.

**Drift from Implementation.**
1. Step 2 did not use `TENTACLE_RELEASE=1 bun run compile` on the PC. The release-shaped fixed and mutation exes were cross-compiled on the Mac at **Bun 1.4.3** through the real `buildBinary` (build id `undefined` = release). Two reasons:
   - The PC's Bun is 1.4.5. The Context says 1.4.5 already gives `main=true`, so a native PC build could not show the red.
   - Syncing the PC checkout by git bundle needs a commit, which this executor may not make.

   Consequence: `build.ts`'s native-smoke branch has not yet been run on Windows (it ran on the Mac). CI's windows-x64 Compile step (`TARGET=bun-windows-x64` on windows-latest = native) exercises it.
2. `nativeTarget` was extracted as a pure, tested function. The plan only said "names the host's own os-arch". An exact `bun-<os>-<arch>` match means `-baseline`/`-musl` variants are not run.
3. The timeout flag is read through a narrow cast, `(proc as { exitedDueToTimeout?: boolean })`, because it is missing from the pinned `@types/bun`. A runtime check on 1.4.3 gave `{"exitCode":null,"timedOut":true}`.
4. `smokeBinary` refuses a binary with no version marker, or with more than one build marker, before it runs anything.

**Checks run.**
- Narrow tests: smoke-binary, ci-workflow, pod-binary-build, version, pdf-worker-entry, worker-version-marker → **66 pass, 0 fail**.
- `biome check` on the 6 changed TS files: clean.
- `tsc` over just the changed files: no error in them. Two errors appeared in transitively included files (`a2a-map.ts`, `marked-terminal`); they come from the narrow include missing the repo's global declarations.
- The full gate is the orchestrator's.
- Step 5: `%TEMP%\tentacle-fix` was deleted on the PC (`Test-Path` → False).

## Review

*— claude-opus-5-5, 2026-12-01* (fresh context; same model family as the planner, different from the DeepSeek executor)

**Verdict: APPROVE.** No HIGH/MEDIUM findings.

- **Gate (narrow, per brief):** `smoke-binary` + `ci-workflow` + `pod-binary-build` tests → 53 pass / 0 fail; `bun run lint` clean (3078 files); `bun run typecheck` clean (all four tsc). Full `bun run test` left to the merge gate.
- **Mutations (all reverted, `git status` clean):** `checkSmoke` reduced to exit-code-only → 3 checkSmoke tests red; `build.yml` Smoke step restored to `./dist/… --version` → the ci-workflow test red.
- **Premises:** `BINARY_ENTRYPOINTS` = 3 entries in one dir (`pod-binary-build.ts:90-94`) TRUE; no non-test importer of `main.ts`/`@tentacle/cli` TRUE; `define` seam (`:131-143`) TRUE; `buildBinary` shared by `build.ts:49` and the pod cache (`:339`, which never smokes) TRUE.
- **Attacks tried:** (1) flag leaking into worker/pdf-worker: Mac native compile has `if(import.meta.main||…())process.exit` exactly once; the PC's worker-path run ("rispondi solo ok") worked — holds. (2) Native smoke firing on unrunnable CI targets: darwin-x64 on arm64 `macos-latest`, windows-arm64/linux-arm64 on x64 runners all fail `nativeTarget` — holds. (3) Double `main()`: one `if` with `||` — holds. (4) E2E: `bun run compile` on the Mac → `smoke --version/--help ok`.
- **Unverified (low):** the CI Smoke step's relative `./dist/….exe` through `Bun.spawnSync` on windows-latest has not run in CI yet; the Compile step's `build.ts` native smoke (absolute path) covers Windows anyway.
- **Executor behaviour:** honest drift log (Mac cross-compile at 1.4.3 instead of PC native build, with the reason); red shown on the real v0.11.0 exe and on a define-removed mutation.
