# fix/ci-flaky-linux-spawn — Linux CI spawn flake and macOS runner requests

> **Status:** execution
> **Branch:** `fix/ci-flaky-linux-spawn`
> **Size:** S · **Blast:** contained · **Suited:** weaker model, standard in-context Review (test-support + CI YAML; no product code)
> **Changelog:** none

## Context

*— claude-sonnet-5-5, 2026-12-23*

Two CI causes from `.tentacle/tmp/ci-red/REPORT.md`:

1. **Linux, Bun 1.4.5 under `bun test --parallel`**: `Bun.spawnSync` (maybe `Bun.spawn`) THROWS `EINVAL`/`EBADF` from `epoll_ctl` in a random test (test runs 51287717601, 50618524779, 50405542977, latest main 51312875123 — `version-marker.test.ts:154`). Never on macOS; passes on rerun. Registered in `docs/library-bugs.md`.
2. **macOS runners**: each push asks for 4 macOS runners; GitHub sometimes never assigns one (15 min, 0 steps; runs 51287717634, 50866906947). 27/30 darwin-x64 jobs passed, every cancel had an empty runner.

**Repro:** (1) none minimal, parallel Linux gate only; evidence in the run ids above. (2) `gh run view 51287717634` → `bun-darwin-x64` cancelled, `runner_id 0`, 0 steps.

## Implementation

*— claude-sonnet-5-5, 2026-12-23*

- **Load-bearing assumption:** the fault is a THROW from the spawn call (stack at the spawn site), so a bounded retry of the call is safe: nothing was started. A non-zero exit is a result, never retried.
- **Design:** `scripts/test-spawn-retry.ts` (`isEpollSpawnFault`, `retryOnEpollFault`, `installSpawnRetry`), installed in `scripts/test-preload.ts` after the home guard, wrapping `Bun.spawn`/`Bun.spawnSync`. One seam covers all ~100 test files / 197 spawn sites (packages/*/test, apps/*/test, scripts/test) instead of editing each; product code is untouched (`bunfig.toml` preloads only for tests). Retries only an error whose message has `epoll_ctl` AND code/text EINVAL|EBADF; 3 tries total.
- **CI:** `build.yml`: `bun-darwin-arm64` + `bun-darwin-x64` → one `build-darwin` job (`macos-latest`), `voice` + `desktop` → one `macos-helpers` job (`macos-26`). Artifact names unchanged (`tentacle-bun-darwin-{arm64,x64}`, `tentacle-voice-darwin`, `tentacle-desktop-darwin`); `release.needs` follows the new job ids. `docs/RELEASING.md` gets the `gh run rerun <id> --failed` note.
- **Failure modes:** a real, persistent epoll fault still fails after 3 tries (surfaced, not hidden); a test that replaces `Bun.spawn` itself is unaffected (it restores the wrapper).
- **Tests:** `scripts/test/spawn-retry.test.ts`.

## Execution

*— claude-sonnet-5-5, 2026-12-23*

- Gate: `bun run check` green — typecheck + lint clean, 30184 pass · 28 skip (opt-ins) · 0 fail. Two earlier runs hit load-timing flakes in `send-now-app` / `harness-permissions` (green alone and on rerun; another agent was running tests in parallel).
- `ci-workflow.test.ts` / `install.test.ts` updated to the new job ids (`build-darwin`, `macos-helpers`).
- Helper + test written; red by mutation (retry condition forced to "always throw": 3 of 5 fail), green with the real code (5 pass). Preload wiring: `test-home-guard` tests still green (29 pass).
- Drift: instead of importing the helper in each spawning test, it is installed once in the preload (same effect, 1 line vs ~100 files). It also retries spawns made by product code under test; product code itself is not changed.
- `build.yml` not runnable locally; reviewed by reading. Unverified: a real push (the first run of `build-darwin` / `macos-helpers`) and whether the retry removes the Linux flake — only CI over several runs shows it.

## Review

*— claude-opus-5-5 (fresh context; different model from the executor, claude-sonnet-5-5), 2026-12-23*

**VERDICT: APPROVE** (three nits, none blocking).

**Gate (re-run):** `bun run check` rc=0. Typecheck clean, Biome `Checked 3943 files`, 0 errors. Tests: **30184 pass · 28 skip · 0 fail**. The 28 skips are the opt-in tests. Tree clean, and the branch commits carry no trailers.

**Premises:**
| Claim | Result |
|---|---|
| The fault is a THROW at the spawn site (`EBADF: bad file descriptor, epoll_ctl` / `EINVAL: invalid argument, epoll_ctl`) | TRUE: `.tentacle/tmp/ci-red/REPORT.md:62,78-80`. I could not reproduce it on macOS, as the doc expects. |
| The preload replaces the `Bun` globals | TRUE: in a scratch test, `Bun.spawn` and `Bun.spawnSync` are no longer `native code`. |
| One seam covers every test spawn site | TRUE, and wider than claimed: `node:child_process` `spawnSync`/`execFileSync` also go through the global `Bun.spawnSync` (counted 2/2). So the 12 test files that use `child_process` are covered too. |
| Only that throw is retried, bounded at 3 tries, never a failed exit | TRUE: `scripts/test-spawn-retry.ts:13-30`, and `exit 3` comes back unchanged. |
| No product code changes | TRUE: the helper is imported only by `test-preload.ts` and the test. |
| `build.yml`: every artefact name kept, `release.needs` updated | TRUE. The tag build still produces all 10 `tentacle-*` assets plus `install.ps1` that the checksum loop demands. `build-darwin` does both compiles with `codesign` (`scripts/build.ts:73`) and nothing clears `dist/` between them. macOS runner requests drop from 4 to 2. |
| library-bugs entry and RELEASING note | TRUE, and both match the code and the run ids. |

**Mutation tests** (`spawn-retry.test.ts`, 5 tests): each of these broke at least one test, and the tree was restored afterwards.
- dropping the `epoll_ctl` check
- the bound off by one
- dropping EBADF
- accepting any error code
- not wrapping `spawnSync`
- removing `release.needs: build-darwin` (2 fail in `ci-workflow` / `install`)

**Attacks tried:**
1. A test that swaps in its own `Bun.spawnSync` (`exec-plugin-hidden.test.ts`). It saves and restores the wrapper, so nothing breaks.
2. Spawns through `child_process` that might bypass the wrapper. They are covered (see above).
3. Rerunning a cancelled job and getting `release`. The `needs` are intact, and `release` is a dependent of the rerun jobs.
4. Hiding a real fault. After 3 tries the original error is rethrown, so it still fails.

**Nits:**
1. `.github/workflows/build.yml:178`: the desktop-helper comment is left orphaned between the steps of `macos-helpers`. It still says "pinned … like the voice helper", which is now the same job.
2. `scripts/test-spawn-retry.ts:48`: no test checks that `spawn` gets restored. Removing that line leaves the suite green. The preload never calls the restore, so the impact is nil.
3. `docs/fix/ci-flaky-linux-spawn.md:24`: "197 spawn sites". I count 143 `Bun.spawn*` calls in 76 files, plus 12 `child_process` files.

**Not verified locally:** whether the Linux flake disappears, and the first CI run of `build-darwin` / `macos-helpers`. Only a real push can show either.

**Executor:** worked honestly. The drift (one preload instead of ~100 per-file edits) is stated and justified, the unverified parts are declared, and the pass/skip numbers match mine exactly.
