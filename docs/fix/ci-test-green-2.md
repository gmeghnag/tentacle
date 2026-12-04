# fix/ci-test-green-2 — the Linux `test` job green (round 2)

> **Status:** implementation (APPROVED — orchestrator decisions, owner delegated 02/12 09:30 «ok test green»)
> **Branch:** `fix/ci-test-green-2`
> **Type:** fix · **Size:** M · **Blast:** cross-module · **Suited:** strong model executes; standard Review + mutation checks (the test-env guard is shared by every test file)
> **Changelog:** `changelog.d/ci-test-green-2.fixed.md` — group B is a product fix on Linux (the "not a socket" message).

## Context

*— claude-opus-5-5, 2026-12-02*

`fix/ci-test-green` (merged `f20930c9`) turned the **windows** job green. On
`main` `96a16a09` the GitHub `test` workflow's **linux** job still fails 21
tests (run 46859219091: 24084 pass, 19 skip, 21 fail). `bun run check` is green
on macOS. The failing tests (`.tentacle/tmp/orchestration/extras/ci-linux-fails.txt`):

```text
`ps` gathers the tty and the paired names (T7) > `--sessions -q`: the daemon's, then the terminal's short ids [2.55ms]
`ps` gathers the tty and the paired names (T7) > a tty read that throws is `pid N`, never a failed listing [3.05ms]
`ps` gathers the tty and the paired names (T7) > SESSIONS shows the tty of the presence pids; the daemon shows its paired name [4.53ms]
LOW 4: a light Markdown table is painted from the light tokens > dark keeps the library's own table colours, byte for byte [1.26ms]
LOW 4: a light Markdown table is painted from the light tokens > the head row is bold (emphasis, as dark), the body cells plain foreground [1.46ms]
readBinaryVersion (from the end, then a full scan) > a marker outside the tail is found only by the full-scan fallback [0.54ms]
row diff on the real renderer > T1: a Thinking tick repaints only the changed row, no full erase [822.26ms]
row diff on the real renderer > T6: after every write, the screen and cursor equal Ink's full repaint [1348.84ms]
SessionPickerApp > once answered, the frame is cleared (only the [resume] line stays in scrollback) [65.49ms]
socketDialer: dial errors are actionable > a path that is not a socket → says so [0.43ms]
synchronized output around Ink frames > T1: every frame while Thinking is one complete BSU…ESU update [814.43ms]
synchronized output around Ink frames > T2: a resize through the wrapper re-lays the frame out to the new rows [688.49ms]
T-S4: an `explore` child is offered search, runs it, and reads a hit > the search the child ran really walked the workspace [3.20ms]
the driver and its records on disk > a poll deletes a reused pid's record, but not on the waking poll (F3) [4.24ms]
the relay bounds what it buffers (fix/relay-resource-bounds) > a doubly stuck stream is cut on BOTH legs: the peer's queue is dropped too [102.53ms]
the relay bounds what it buffers (fix/relay-resource-bounds) > one client's legs are bounded together: the share closes the stream [10094.84ms]
the relay bounds what it buffers (fix/relay-resource-bounds) > the total stays within the global budget while a healthy stream completes [10063.15ms]
tui-voice-off-despite-config: `voice status` agrees with the file > a file with `enabled: true` reports enabled, not 'set it in the config' [5.81ms]
workflowsGitIgnored > an ignored workflow folder is `true` (the old `.tentacle/` line) [1.00ms]
workflowsGitIgnored > no .gitignore at all is `false` (nothing is ignored) [0.82ms]
workflowsGitIgnored > the `.tentacle/*` + `!.tentacle/workflows/` exception is `false` (versioned) [0.90ms]
```

Also (orchestrator 02/12 12:45): `scripts/test/install.test.ts` «scripts/install.sh
— the desktop helper > a helper of another version is replaced» times out at
5009 ms under load (local gate at load avg 23, twice; 24/24 alone).

**Repro / evidence.** The planner sandbox was refused `gh run view`, `gh api`,
`docker`/`podman info` and every `bun test` invocation (permission prompts), so
the new run's log was NOT read here. Evidence is (a) the full log of the
previous run 46836484967, same runner, same tests, kept at
`.tentacle/tmp/ci-test-green/run.log` (quotes below are from it), and (b)
round 1's local re-triage with `CI=true`, where 9 of these tests failed the
same way on macOS (`docs/fix/ci-test-green.md:251-257`). Five tests (group F)
were not in that run and have no log here. **The executor's step 0 is to fetch
`gh run view 46859219091 --log-failed`** (round 1's executor could:
`ci-test-green.md:92`) and check every quote below against it.

```text
line-diff-render.test.tsx:195  expect(ticks.length).toBeGreaterThanOrEqual(3)   Received: 1
line-diff-render.test.tsx:241  expect(n).toBeGreaterThanOrEqual(10)             Received: 3
sync-output.test.tsx:97        expect(frames.length).toBeGreaterThanOrEqual(3)  Received: 0
sync-output.test.tsx:116       expect(frames.length).toBeGreaterThanOrEqual(1)  Received: 0
session-picker-ui.test.tsx:89  expect(lastFrame()).toBe("")                     Received: "\n"
markdown-tables.test.ts:53     toContain("\x1b[1m a \x1b[22m")   Received: border SGR only, no bold
markdown-tables.test.ts:62     toContain("\x1b[31m a ")          Received: "\x1b[0m┌───┬───┐\x1b[0m…"
byte-duplex.test.ts:325        toContain("is not a socket")
                               Received: "nothing is listening on /tmp/tdk-y8l6iU/plain-file (DOCKER_HOST) — the engine is not running"
version-marker.test.ts:108     expect(findVersionMarker(tail)).toBeUndefined()  Received: "0.5.0"
voice-tui-config.test.ts:161   toContain("voice: enabled")                       Received: ""
server-backpressure.test.ts:411  timed out waiting for a client-share close     (10 087 ms)
server-backpressure.test.ts:473  expect(after.bytes).toBeLessThan(CAP)          Expected < 1048576, Received 2785804
server-backpressure.test.ts:519  timed out waiting for a global-budget close     (10 074 ms)
pod-binary-build.test.ts:203   Bun.spawnSync(...) → EBADF: bad file descriptor, epoll_ctl   (run A only)
```

Grouped by cause (21 = 7 + 1 + 1 + 1 + 3 + 5 + 3):

| group | tests | cause | reproducible on a Mac? |
|---|---|---|---|
| A | sync-output T1/T2, line-diff T1/T6, SessionPicker, markdown LOW 4 ×2 (7) | GitHub sets `CI=true`; `is-in-ci` makes Ink write no frame while mounted, and `@colors/colors` (cli-table3) turn colour off — both frozen at module load | yes, `CI=true` (round 1) |
| B | socketDialer "not a socket" (1) | **product, Linux-only**: `connect()` to a plain file gives `ECONNREFUSED` on Linux (`ENOTSOCK` on macOS), worded as "nothing is listening" | no (macOS kernel differs); pure test yes |
| C | `voice status` (1) | test pins a darwin-only feature with a win32-only skip | no (darwin passes) |
| D | readBinaryVersion (1) | the TEST reads its tail with `Bun.file().slice(-512)`; on the Linux runner that returned the marker 10 KB from the end. The product uses a positive offset | no |
| E | relay backpressure (3) | test assumes a stuck reader's bytes stay in the relay's memory; Linux loopback socket buffers (MBs) absorb them first | no |
| F | workflowsGitIgnored ×3, explore T-S4, discovery reused pid (5) | **not reproduced**. Hypothesis: `Bun.spawnSync` throwing `EBADF … epoll_ctl` in a worker (seen word for word in run A); see Design F | no |
| G | ps T7 (3) | already fixed on `main` after `96a16a09` | — |
| H | install "helper of another version" | a real `sh install.sh` run exceeds Bun's default 5 s per-test budget under load | under load |

## Implementation

*— claude-opus-5-5, 2026-12-02*

### Load-bearing assumption

**Group A (7 of 21) is one env variable, read at module load, which the test
preload can remove before any test file imports Ink.** Proof:
- `is-in-ci` is `env.CI !== '0' && env.CI !== 'false' && ('CI' in env || 'CONTINUOUS_INTEGRATION' in env || keys start with 'CI_')`,
  a module-level constant (`node_modules/.bun/is-in-ci@0.1.0/node_modules/is-in-ci/index.js:3-9`).
- Ink 5.0.1 under it: `onRender` stores `lastOutput` and returns without writing
  (`packages/tui/node_modules/ink/build/ink.js:111-117`); no resize listener
  (`:76`); `clear()` is a no-op (`:214`); `unmount` writes `lastOutput + "\n"` (`:190-191`).
  That is exactly 0–3 frames (sync/line-diff) and `"\n"` (picker).
- `@colors/colors` (cli-table3's head/border styles): `if ('CI' in env) { … return min; }`
  with `min = 0` without `FORCE_COLOR` (`node_modules/.bun/@colors+colors@1.5.0/node_modules/@colors/colors/lib/system/supports-colors.js:94-101`).
  Hence no bold head in light, no red head in dark.
- `bunfig.toml` preloads `scripts/test-preload.ts` → `applyTestEnvGuard(process.env)`
  BEFORE any test file loads (`scripts/test-env-guard.ts:5-9`). The guard already
  normalises one display variable for the same reason (`WT_SESSION`, `:18-21`, `:89`).
- Nothing in source or tests reads `CI` itself (`rg 'env\.CI\b|"CI"|CONTINUOUS_INTEGRATION'`
  returns only docs and one test comment).

Checked by: `CI=true bun test packages/tui/test/sync-output.test.tsx …` red on
`main`, green after the guard change. `CI=true` in the shell reaches the test
process, and the preload strips it there.

### Preconditions

- Round 1 already made the TUI tests it touched pass with and without `CI`
  (`ci-test-green.md:221-249`), so removing `CI` cannot turn them red.
- `posix-only.test.ts` checks only **win32** conditionals (`scripts/test/posix-only.test.ts:124-139`),
  so a darwin check inside a test is not counted as a skip.
- Product reads the binary tail with a positive offset:
  `file.slice(Math.max(0, file.size - tail))` (`packages/cli/src/version-marker.ts:146`).
  No product `Bun.file(...).slice(-N)` exists (rg over `{packages,apps}/*/src`: arrays only).
- `dialError` is pure, and `platform` only picks the wording (`packages/docker/src/byte-duplex.ts:67-72`).
  Every failure goes through `dialFail` (`:353-359`). The unix `ECONNREFUSED` row
  gives POSIX the unambiguous wording (`:110-115`), pinned for "linux" by
  `byte-duplex.test.ts:398-410`.
- `voice` is darwin-only: `voiceCommand` writes to stderr and returns 1 off darwin
  (`packages/cli/src/voice-cmd.ts:138-141`). The test gates with
  `posixOnly("os")` = win32 skip only (`scripts/test/support/posix-only.ts:36-42`;
  test `packages/cli/test/voice-tui-config.test.ts:146-167`).
- Relay tests: "every frame the relay forwards to it stays queued in the relay's
  own memory" (`apps/relay/test/server-backpressure.test.ts:9-10`, `:246-247`).
  The budget is userland `getBufferedAmount()` (`apps/relay/src/server.ts:427`).
  Test 1 (40 MiB vs an 8 MiB cap, `:377-389`) and test 3 (`:419-440`) pass on
  Linux; the three that fail push only 2 MiB per leg against 400 KiB–2 MiB
  budgets (`:409-410`, `:516`), or bound drained bytes by a 1 MiB cap (`:473`).
- ps T7: `main` now uses `TUI_PID = process.pid` (`packages/cli/test/ps-cmd.test.ts:538`).
  At `96a16a09` the file still had the made-up `95199` (6 occurrences; fixed in
  `6f8f53a4`/`27f9c469`, both after `96a16a09`).
- install: `install()` already awaits `p.exited` (event-driven, no sleep:
  `scripts/test/install.test.ts:65-80`). No `bunfig` timeout, so Bun's default is 5 000 ms.
  `install.sh` uses `curl --retry 3` (`scripts/install.sh:50`).

### Design

#### Orchestrator decisions

- **OD1 (A): remove `CI` in the test-env guard** (recommended, chosen). Rejected:
  `FORCE_COLOR`/`chalk` tweaks per file (cover only the markdown pair, not Ink's
  frame gate); asserting `isInCi` behaviour (that is a library's CI mode, not
  tentacle's renderer).
- **OD2 (B): decide by the path's file type, not by platform** (chosen). Rejected:
  giving Linux the win32 "(or it is not a socket)" wording (vaguer, and loses the
  precise message).
- **OD3 (E): pump until the close, and bound drained bytes by what was sent**
  (chosen). Rejected: bigger fixed totals (just a longer sleep under another name),
  raising CAP to 8 MiB (Linux tcp_rmem+tcp_wmem max can exceed it).
- **OD4 (F): diagnose from the log first, never mask a runtime fault.**
- **OD5 (H): an explicit time budget for the shell-driven install tests**: not a
  sleep, and no assertion changes.

None weakens an AGENTS §7 trust rule (no product trust path is touched), so
there are no owner questions.

**A — `scripts/test-env-guard.ts`.** In `applyTestEnvGuard`, delete `CI`,
`CONTINUOUS_INTEGRATION` and every `CI_*` key (exactly `is-in-ci`'s inputs).
Comment: the TUI tests assert the interactive renderer, and Ink and
`@colors/colors` freeze CI mode at import. Nothing else changes.

**B — `packages/docker/src/byte-duplex.ts` (product).** `dialError(ep, error, platform, facts?: { notSocket?: boolean })`:
for a `unix` endpoint, `facts.notSocket === true` takes the `ENOTSOCK` wording
whatever the code. `dialFail` sets it only when `ep.kind === "unix"` and
`code === "ECONNREFUSED"`, using `lstatSync(ep.path)`: it exists and
`!isSocket()` → `notSocket: true`. If `lstat` throws (raced away) → no fact,
and the wording is unchanged. A real stale socket keeps "nothing is listening
(+ podman hint)". Update the JSDoc at `:48-52` / `:67-71`.

**C — `voice-tui-config.test.ts:148-167`.** Keep `posixOnly("os")` so the win32
count is unchanged. Inside the test, two arms, each asserting what it can see:
- darwin: the current assertions;
- otherwise: `out` is `""` and the captured `err` contains `voice dictation is a macOS feature`.

The config projection stays pinned on every OS by the four TUI tests above it
(`:95-136`).

**D — `version-marker.test.ts:107`.** Read the tail the way the product does:
`const f = Bun.file(path); f.slice(Math.max(0, f.size - 512))`. The test comment
names the reason. The negative-slice behaviour on the Linux runner is recorded
as a finding (unverified locally). After the run, add it to
`docs/library-bugs.md` only if the executor confirms it from the step-0 log.

**E — `server-backpressure.test.ts`.**
- `pump(leg, max, stop?: () => boolean)` stops when `stop()` is true.
- Test 2 alternates one frame to `first`, one to `second` (so each leg holds about
  half when the 400 KiB share is crossed, below the 512 KiB leg cap). It stops
  on any `buffer-close` line, with max 32 MiB per leg, then asserts the line is
  `buffer-close client` (the existing until + close-code assertions stay).
- Test 5 pumps the six stuck legs until `buffer-close global` (max 32 MiB each).
  The healthy-transfer assertions are unchanged.
- Test 4 keeps `closeFrame === undefined` (the exact terminate-vs-close
  discriminator). It replaces `bytes < CAP` with a bound independent of the
  kernel: `after.bytes < sentByPeer − CAP / 2`, where `sentByPeer` is the other
  stuck leg's bytes handed to the kernel (`bytesWritten − writableLength`) at the
  cut. A graceful close delivers about everything sent; a cut withholds the
  ≥ CAP queue. Update the header comment (`:7-11`, `:245-247`): the kernel's
  buffers come first.

**F — not reproduced; decision rule.**
- Step 0: read the five tests' errors in the 46859219091 log.
- (i) If `EBADF … epoll_ctl` (or another throw from `Bun.spawnSync`): this is a
  runtime fault in that worker. Do NOT change assertions or swallow the throw.
  Add it to `docs/library-bugs.md` (run ids, the tests that rotate between runs:
  pod-binary-build/process-group in run A, these five in run B). If docker is
  available, try a Linux repro (`oven/bun:1.4.3`, `bun run test`). Report it in
  Execution as a finding for the orchestrator (a Bun upgrade or an upstream issue).
- (ii) If it is a different, deterministic cause (git config, timeout,
  `/proc`), fix it under this doc's rules and record it in Execution.

**G — no change.** Expect green.

**H — `scripts/test/install.test.ts`.** One `const SHELL_RUN_BUDGET_MS = 30_000`
(the relay tests' scale), passed as the timeout argument of every `onSh(…)` test
in the file. The comment says why: each test is a whole real `sh install.sh`
(curl, checksum, chmod), and the per-test default is 5 s. Nothing is polled
because nothing is raced: `await p.exited` is already the condition.

### Files

1. `scripts/test-env-guard.ts`, `scripts/test/env-guard.test.ts` (the existing guard test; add the case)
2. `packages/docker/src/byte-duplex.ts`, `packages/docker/test/byte-duplex.test.ts`
3. `packages/cli/test/voice-tui-config.test.ts`
4. `packages/cli/test/version-marker.test.ts`
5. `apps/relay/test/server-backpressure.test.ts`
6. `scripts/test/install.test.ts`
7. `changelog.d/ci-test-green-2.fixed.md`: `- **Docker host that is not a socket, on Linux.** A Docker/Podman host path that is a plain file now says "is not a socket" instead of "nothing is listening".`
8. (F, conditional) `docs/library-bugs.md`

### Failure modes

- **A strips a variable a test needs:** none reads `CI` (rg above). A future test
  wanting CI mode sets it itself via `withEnv`, and gets it only for code it imports
  after setting it. Say so in the comment.
- **A hides a product bug:** a user with `CI` set gets a TUI that paints nothing
  until exit (Ink's CI mode, independent of the platform). **Finding,** proposed
  follow-up `fix/tui-under-ci-env` for the TODO; not fixed here (product, renderer path).
- **B lstat race / permission:** `lstat` throws → no fact → today's wording. A
  symlink to a socket: `lstat` sees a link, not a socket. Use `statSync` (it
  follows links) so a symlinked socket is never called "not a socket".
- **B on win32:** the fact also applies there: a plain file is precisely "not a
  socket". The existing win32 wording stays for refusals without the fact.
- **E vacuity:** each new bound must fail under a mutation on the Mac (below).
  The pump max keeps a broken relay from looping forever; the `until` throws.
- **F stays red:** if (i), the linux job stays red for these 5 for a reason outside
  this repo's code. Execution says so plainly, and the orchestrator decides.
- **H hides a real hang:** 30 s still fails a hung script (curl's 3 retries back
  off about 7 s in total), and the per-test budget is not an assertion.

### Tests

Red before green, each on the property's assertion:
- **A:** new guard-test case: `applyTestEnvGuard({ CI: "true", CONTINUOUS_INTEGRATION: "1", CI_JOB_ID: "9", GITHUB_ACTIONS: "true" }, scratch)`
  leaves none of the first three (red on `main`). End to end: `CI=true bun test packages/tui/test/sync-output.test.tsx packages/tui/test/line-diff-render.test.tsx packages/tui/test/session-picker-ui.test.tsx packages/tui/test/markdown-tables.test.ts`
  red on `main` (7 fails), green after. Mutation: drop the delete → red again.
- **B:** `dialError(unixEp, err("ECONNREFUSED"), "linux", { notSocket: true }).message`
  contains `is not a socket` (red: the fourth argument is ignored today). The
  existing `:407` "linux" exact string stays green (no fact). Plus a `dialFail`-level
  case via `socketDialer` on a symlink to a live socket → never "not a socket".
- **C:** on the Mac the darwin arm is the old assertion (mutation: drop the
  `voice` projection → red). The non-darwin arm is checked by running
  `voiceCommand` with `platform: "linux"`, which `voice-cmd.test.ts` already does;
  the CI run proves it end to end.
- **D:** mutation: the product's `readBinaryVersion` tail read forced to the whole
  file → `:108`'s assertion still holds, and the fallback test still distinguishes.
  Record that the Linux red is proven only by the CI run.
- **E:** mutations on the Mac, each must turn its test red: `socket.terminate()`
  → `socket.close()` at `apps/relay/src/server.ts:357` (test 4's new bound fails);
  client share disabled in `buffer-budget.ts` (test 2 sees `buffer-close leg`, not
  `client`); global budget disabled (test 5 times out). Then revert.
- **H:** `bun test --timeout 1000 scripts/test/install.test.ts` shows the budget
  is what fails without the explicit one; green with it, and under
  `--rerun-each 5` while the gate runs alongside.
- Gate: `bun run check` (lint baseline clean, §6).

## Execution

*— claude-sonnet-5-5, 2026-12-02*

**Step 0 NOT done.** `gh run view 46859219091 --log-failed` was denied by the
permission mode, and no local copy of that log exists. The quotes in Context are
still checked only against run 46836484967.

**Load-bearing check (A): holds.** Before any edit,
`CI=true bun test` on the four TUI files: `10 pass, 7 fail` (the 7 group A
names). After: green.

**Expected on the next linux run: 16 of the 21 green** — A 7, B 1, C 1, D 1,
E 3, G 3. B, C, D and E are Linux behaviour: **not reproduced on this Mac**,
proven only by the CI run. G: `ps-cmd.test.ts` passes here.

**F (5): not reproduced, nothing changed, expect no improvement.** In the OLD
run 46836484967 these tests PASSED (e.g. `workflowsGitIgnored` 4–7 ms, T-S4
walk 21 ms, F3 13 ms). The failing times in the new run are shorter
(≈1–4 ms), which fits Design F's early-throw hypothesis but does not prove it.
Neither branch (i) nor (ii) was taken; `docs/library-bugs.md` is untouched (D's
negative-slice finding included). **Needs:** someone with `gh` to read the five
errors in run 46859219091.

As built, in plan order:
- **A** `scripts/test-env-guard.ts` deletes `CI`, `CONTINUOUS_INTEGRATION`, `CI_*`;
  case in `env-guard.test.ts`.
- **B** `byte-duplex.ts`: `DialFacts`, `dialFacts()` (`statSync`), fourth argument
  of `dialError`; two tests.
- **C** two arms in `voice-tui-config.test.ts`. **D** positive-offset tail read.
- **E** `server-backpressure.test.ts`: `PUMP_MAX` 32 MiB, `pump(…, stop)`.
- **H** `install.test.ts` budget. Changelog fragment written.

**Drift from Implementation** (these supersede the Design text):
1. B uses `statSync` (Failure modes), not `lstatSync` (Design B).
2. B: **no fact on a win32 host.** The Design applied it there, but a win32
   `stat` is not known to report a socket file as a socket (unverified), which
   would turn a stale socket into "not a socket". The win32 wording is as before.
3. B: the symlink test dials a link to a **stale** socket (a live one never
   fails). It is `posixOnly("os")`, so the `byte-duplex` pin in
   `posix-only.test.ts` goes 2 → 3.
4. D precondition: `readBinaryVersion` reads its tail with `fs` `read` at a
   positive position (`version-marker.ts:190`); `:146` is `readBinaryBuildId`.
5. E client share: the client verdict closes the leg whose frame **crossed**, so
   with alternating pumps it can be either stream. The test asserts the first
   `buffer-close` line is `client` and takes whichever phone closes.
6. H: one file-level `setDefaultTimeout(30_000)` instead of an argument on each
   `onSh` (it also covers the file's two or three non-`onSh` tests).

**Red → green**
- A: guard case red (`["CI","CI_JOB_ID"]` survived); e2e 7 fail, as above.
- B: `dialError(…, { notSocket: true })` red (`nothing is listening on …`).
- H: `bun test --timeout 50 scripts/test/install.test.ts`: `3 pass, 21 fail`
  before, `24 pass` after. `--rerun-each 5`: `120 pass, 0 fail` (not run
  alongside the gate).

**Mutations** (each reverted)

| mutation | result |
|---|---|
| B `statSync` → `lstatSync` | symlink test red: `… dead-link.sock (test) is not a socket` |
| C drop the `voice` projection (`config/src/load.ts:1001`) | 3 red, `voice status` included |
| D `readBinaryVersion` never scans past the tail | fallback test red (+ chunk-boundary test) |
| E `terminate()` → `close()` (`relay/src/server.ts`) | doubly-stuck red on `closeFrame` (`[17, 77]`); with that line removed, red on the new bound: `Expected < 1376672, Received 1900635` |
| E client share disabled | red: `Received: "buffer-close leg s4"` |
| E global budget disabled | red: `timed out waiting for a global-budget close` |

A's mutation is its red-before run. **Not mutation-checked:** the `dialFail` →
`dialFacts` wiring for a plain file; macOS gives `ENOTSOCK`, so only the Linux
run (`byte-duplex.test.ts` "a path that is not a socket") proves it.

**Checks:** the touched and group F/G test files, with `CI=true`:
`157 pass, 0 fail` (16 files); `biome check` on the 9 changed files clean.
Typecheck and full suite: left to the gate script.

**Finding (not fixed):** a user with `CI` set gets a TUI that paints nothing
until exit; proposed follow-up `fix/tui-under-ci-env`.

## Review

*— claude-opus-5-5, 2026-12-02* (fresh context; same model as the planner, different from the executor)

**Verdict: APPROVE-WITH-NITS.** No HIGH/MEDIUM findings.

- **Checks run:** the 11 touched/group-A test files with `CI=true`: 102 pass, 0 fail. `bun run lint` clean, `bun run typecheck` clean. Full `bun run test` not run here (that is the gate's job).
- **Mutation (A):** I turned the guard's `delete env[key]` into a no-op and ran with `CI=true`: 8 red (the new guard case plus the 7 group-A TUI/markdown tests). Reverted; `cmp` shows the file identical, `git status` clean. B/C/D/E mutations: I took the Execution table's word for them and did not re-run them.
- **Attacks tried:**
  1. Does anything read `CI`? `rg` finds only the guard and its test, so nothing loses it.
  2. Test 2 ordering: the leg cap (512 KiB) is above the client share (400 KiB), and the sum of both legs is never below either leg, so the share always crosses first. Holds.
  3. Test 4 bound: what gets delivered is at most `sentByPeer` minus the relay queue (≥ CAP) minus whatever is unread upstream, so the bound holds whatever the kernel buffers.
  4. Symlink to a stale socket: `statSync` follows the link, so it is never called "not a socket".
- **Nits:**
  1. `dialFacts` reads `process.platform`, not the injected `platform` (`byte-duplex.ts:83`). Untestable seam, harmless.
  2. `setDefaultTimeout` is file-level, not per test (`install.test.ts:29`). This drifts from the plan but matches `release.test.ts`. Under serial `bun test` it can leak to later files, which only lengthens their timeouts.
  3. The `dialFail` plain-file wiring is proven only by the Linux run (stated honestly).
- **Executor:** followed the plan; recorded its drifts (win32 excluded from the fact, the file-level timeout) with reasons.
