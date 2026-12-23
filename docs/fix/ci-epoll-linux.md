# fix/ci-epoll-linux — Linux CI: `spawnSync` epoll_ctl EBADF/EINVAL, for real

> **Status:** review
> **Branch:** `fix/ci-epoll-linux`
> **Size:** S · **Blast:** contained · **Suited:** any model; standard Review (test-support only, no product code, no CI YAML)
> **Changelog:** none

## Context

*— claude-opus-5-5, 2026-12-23*

`fix/ci-flaky-linux-spawn` (merged) wrapped every test spawn in a 3-try retry. It did not fix Linux CI: run 51325082949 on main `ff976f8a5` still failed 5 tests (10 lines with the summary) with `EINVAL: invalid argument, epoll_ctl`, thrown from inside `retryOnEpollFault` after its 3 tries. Rate on main before this task: 5 of the last 13 `test` runs failed on this fault (51325082949, 51312875123, 51287717601, 50618524779, 50405542977).

**Symptom characterised (from the CI log):**
- *Trigger:* a SYNC spawn — `Bun.spawnSync` (`workspace-io.test.ts:228` mkfifo, `workspace-mount.test.ts:590/1446` `sh -c`) and `node:child_process` `spawnSync` (`test-env-guard.test.ts:144`, which gets `stdout: undefined`); `explore-search.test.ts` fails as an empty search result (the tool swallows the throw). No async `Bun.spawn`, no FIFO open, in any stack.
- *Magnitude:* persistent, not transient — the 3 synchronous tries all fail; failures cluster in one ~30 s window across different files (one worker).
- *Collateral:* none; the rest of the suite is green.

**Upstream:** no matching Bun issue (searched `epoll_ctl`, `spawnSync` issues/PRs on oven-sh/bun, 2026-12-23). Closest: #47561 (an extra stdio pipe closed twice → `EBADF` in `epoll_ctl` on a reused fd), fixed in 1.4.0 — same class (a double close hitting a reused number), different site. Bun 1.5.0 exists but is not a drop-in: 3/3 Linux runs on it failed unrelated tests (generated asset, win32 hub, child env) — run 51328123766.

**Repro (CI is the only Linux available; Docker/Podman are not running on this Mac).** Diagnostic commits on this branch (since squashed away) logged, at each epoll fault, the try number, the worker pid and `/proc/self/fd` (readlink of every fd), with backoff retries up to ~8 s. Diagnostic script (`scripts/test-epoll-diag.ts`, preloaded) also detected which test file invalidates `spawnSync`'s loop fd; to know that fd it did one `spawnSync(["true"])` at the worker's first preload.

| Run | Setup (Bun 1.4.5 unless said) | Runs with the fault |
|---|---|---|
| 51328123766 | `bun run test`, fault logging only; + 3× Bun 1.5.0 | 0/3 (1.5.0: unrelated fails) |
| 51329880960 | + detector (spawnSync at preload), `bun run test` | 0/6 |
| 51333218968 | same, `bun run check` (exact main command) | 0/6 |
| **51335516565** | **same, detector OFF (no early spawnSync)** | **3/6** |

The control (51335516565) is the evidence. Fault dumps, three workers in three jobs, same shape:

```
FAULT #1 EBADF: bad file descriptor, epoll_ctl          (version-marker / pod-binary-build)
FAULT #2 EINVAL: invalid argument, epoll_ctl            (+5 ms)
fds: 0->/dev/null 1,2,3->socket 4->eventpoll 5->eventfd 6->eventpoll 7->eventfd 8->socket 9->? 11->eventfd
     12->…/packages/tui/test/__snapshots__/diagram-lines.test.ts.snap
FAULT #3 EINVAL …                                       (retry never recovers)
… 4–35 s later, another file in the SAME pid: FAULT #1 EINVAL (session-reaper, read-bytes, workflow-gitignored)
```

Reading: Bun's `spawnSync` runs on an isolated loop with its own epoll fd, created lazily at the first call and kept for the VM's life (`oven-sh/bun src/jsc/SpawnSyncEventLoop.rs`, "lazily creates an isolated uSockets event loop per VM"). The first fault is `EBADF` (its epoll fd was closed under it), the next ones `EINVAL` (the number was reused by a non-epoll fd) — a stray close of a number the lazily created loop had just taken. Created in the preload, the loop holds a low number from the start that is never freed, so a stale close cannot land on it: 0/12 vs 3/6 (with main's 5/13: 8/19 vs 0/12, Fisher p ≈ 0.01). Who closes is not identified (a snapshot file of an earlier test file still open is a lead, inside Bun).

## Implementation

*— claude-opus-5-5, 2026-12-23*

- **Load-bearing assumption:** creating `spawnSync`'s isolated loop before any test code runs keeps its epoll fd out of reach of the stray close. Proven only statistically on CI (table above), not by locating the closer.
- **Preconditions:** `bunfig.toml` preloads `scripts/test-preload.ts` before every test file (also under `--parallel`); the loop is per VM and lives as long as it (Bun source above; the detector never saw its fd change in 12 runs).
- **Design:** `scripts/test-spawn-warmup.ts` `warmSpawnSyncLoop(platform, spawnSync)` — on Linux one `spawnSync(["true"], stdio ignored)`, elsewhere nothing. Called in the preload in place of `installSpawnRetry()`. The retry (`scripts/test-spawn-retry.ts` + its test) is removed: the fault never recovered on a retry (not once in 4 faulting workers, up to 8 s of backoff), so it only added a wrapper around every spawn.
- **Files:** `scripts/test-spawn-warmup.ts` (new), `scripts/test-preload.ts`, `scripts/test/spawn-warmup.test.ts` (new), `scripts/test-spawn-retry.ts` + `scripts/test/spawn-retry.test.ts` (removed), `docs/library-bugs.md`.
- **Failure modes:** `true` missing on a Linux box → the preload throws and every file fails loudly (never silent); the stray close lands on another fd → a different, visible failure (the warm-up hides nothing); macOS/Windows unchanged (no spawn).
- **Tests:** `scripts/test/spawn-warmup.test.ts` — the helper's platform split (2 tests), and Linux-only the exact property: in a fresh `bun test --preload scripts/test-preload.ts` process, a test file's first `spawnSync` opens NO new eventpoll fd. Red when the preload does not warm (a new eventpoll fd appears).

## Execution

*— claude-opus-5-5, 2026-12-23*

- Built as planned; the diagnostic and red-check commits were squashed away (branch history = the fix only). No drift from Implementation.
- **Red** (the warm-up disabled in the preload, regression test present), run 51338938996: the Linux test fails for the exact property — the probe file's first `spawnSync` opened a new eventpoll fd (`["3","5"]` → `["3","5","7"]`). An earlier red run, 51337643019, also failed it, and the same run hit the real fault again (`EBADF … epoll_ctl`, now without a retry).
- **Green** on the final commit `ff226bd61`, `test` workflow via `gh workflow run` on this branch, three runs in a row: 51341112397, 51341160570, 51342449058 — linux + windows success, each `30199 pass · 36 skip · 0 fail`, no `epoll_ctl` line in the logs; 36 skips = main's Linux baseline (run 51321661569).
- Local gate (macOS): `bun run check` rc=0 — typecheck + lint clean, `30206 pass · 29 skip · 0 fail` (28 opt-ins + the Linux-only test).
- Not done: the culprit closer inside Bun is not identified, and no upstream issue is filed (owner's call; `docs/library-bugs.md` has the evidence for one). 3/3 green is evidence, not proof: at main's ~38% fault rate, three greens by chance is ~24%; with the 12 diagnostic warm-up runs, 0 faults in 15 runs vs 3/6 without.

## Review

*— claude-opus-5-5 (in-context, same model as the executor; the task is `contained`, AGENTS §10 allows it — a fresh-context pass is still welcome), 2026-12-23*

**VERDICT: APPROVE, with the residual risk stated.**
- Gate re-run: above (local and three CI runs). Non-vacuity: shown by the red runs on CI, not by a local mutation (the property needs Linux).
- Attacks: (1) a stray close of another fd still happens — the warm-up only moves the epoll fd out of its way; if it then hits a different fd, that is a new, visible failure, never hidden. (2) A test that replaces `Bun.spawnSync` before the preload — impossible, the preload runs first. (3) Cost: one `fork` of `true` per test file on Linux (~1–2 ms × ~2100 files ÷ 4 workers); gate time on CI unchanged within noise. (4) Product code: the daemon also calls `spawnSync`; the same race could exist in a long-lived process, but it was never observed outside the test runner — recorded in `docs/library-bugs.md`, not fixed here.
- Removed retry: justified by evidence (four faulting workers, 0 recoveries up to 8 s backoff), not by taste.
