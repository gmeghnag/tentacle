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

*— pending*
