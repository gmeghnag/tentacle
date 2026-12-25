# fix/tui-adaptive-repaint — Adaptive repaint interval while a reply streams

> **Status:** review
> **Branch:** `fix/tui-adaptive-repaint`
> **Size:** S · **Blast:** contained (TUI paint scheduling only; no protocol, persistence or session path) · **Suited:** weaker model + standard Review
> **Changelog:** `changelog.d/tui-adaptive-repaint.fixed.md`

## Context

*— claude-sonnet-5-5, 2026-12-25*

While a reply streams, `usePaintScheduler(FRAME_MS = 33)` (`App.tsx:249,1006`) repaints the whole streaming message up to 30×/s; `layoutTranscript` re-renders the entire item each time (no incremental parse). Evidence `.tentacle/tmp/md-bench/results.md` (Tabella 2): ~18 ms/update at 30k chars, ~58 ms at 100k → the loop saturates, keys and scroll lag. Owner 2026-12-25 approved the cheapest fix: adaptive interval (render ≤ ~¼ of wall time, floor 33 ms, cap 250 ms, back to normal at once on input/scroll/end of stream).

**Repro (before):** `.tentacle/tmp/tui-adaptive-repaint/measure.tsx` (real `usePaintScheduler` + `layoutTranscript`+`sliceLaid` width 100, 20-char delta / 4 ms), mode `fixed33` below.

## Implementation

*— claude-sonnet-5-5, 2026-12-25*

### Load-bearing assumption
Text deltas arrive only through `scheduleFlush()`, every other event through `flushNow()` (`useTurnDriver.ts:745-749`), so the throttle is the only thing to stretch and the end of a turn (a non-text event) always paints immediately.

### Preconditions
All stdin chunks (keys, SGR mouse wheel) pass the single `useInput` (`App.tsx:3195`) → one `noteInput()` call covers typing and scrolling. App's effect count (25) is pinned by structure tests: the measuring effect lives in `hooks.ts`, not App.

### Design
- New pure module `packages/tui/src/repaint-pacer.ts`: `frameFor(cost)` = clamp(ceil(cost/0.25), 33, 250); `createRepaintPacer` keeps an EMA (α 0.5) of paint cost from injected clock samples (`paintStart`/`paintEnd`), `reset()` = back to 33.
- `usePaintScheduler` (`hooks.ts`): `paint()` = `paintStart` + `bump`; an every-commit `useEffect` calls `paintEnd`; `scheduleFlush` uses `pacer.frameMs()`; new `noteInput()` = `reset()`. `flushNow` stays immediate.
- `App.tsx`: destructure `noteInput`, call it first in `useInput`.

### Files
`packages/tui/src/repaint-pacer.ts` (new), `hooks.ts`, `App.tsx` (2 lines), tests `repaint-pacer.test.ts`, `paint-scheduler.test.tsx`, fragment.

### Failure modes
- Final frame / last delta: end of turn is `flushNow` (immediate, cancels timer); a delta left on the timer lands within ≤250 ms (test).
- Input: `noteInput` resets the cost AND re-arms an already waiting flush at the 33 ms floor (tests); `flushNow` paints immediately regardless.
- Resize / scroll: a render not opened by `paint()` has no start → ignored by the measurement; scroll/resize chunks reset or don't affect the interval.
- Slow terminal: Ink's layout/write runs inside the commit when its 32 ms throttle lets it through, so then it is part of the sample; when its throttle swallows the frame the sample is lower. Either way the interval never exceeds the 250 ms cap, so text keeps flowing.
- One slow frame (GC): EMA halves it each paint; cheap paints decay to 33 ms in ~8 frames.

### Tests
`repaint-pacer.test.ts` (pure); `paint-scheduler.test.tsx` (fake clock + `setTimeout` spy + `until`: heavy render stretched and capped; cheap keeps 33; final/last delta painted; `noteInput` floor; `noteInput` re-arm). Round 1's red was an API-absence red; round 2's are behaviour reds by mutation (see Execution — round 2).

## Execution

*— claude-sonnet-5-5, 2026-12-25*

As planned (round 1). Its measurement table was a single run and is SUPERSEDED by round 2 below; its gate line likewise.

### Execution — round 2

*— claude-sonnet-5-5, 2026-12-25*

Review round 1 (REQUEST-CHANGES) answered:

0. **Environment.** `bun install --frozen-lockfile` in the worktree root (475 packages; `bun.lock` unchanged, `git status` clean) so `apps/mobile` resolves and the full gate can run.
1. **`noteInput` test rewritten, no fixed sleeps, no wall-clock burn.** The pacer clock is fake (`usePaintScheduler(frameMs, opts, now)`: each render advances it by `cost`) and the interval the hook asks for is observed at `setTimeout` (spy active only inside `scheduleFlush`/`noteInput` calls); real timers only deliver the paint, and every wait is `until(...)` (throwing timeout) on a counter bumped in an effect declared AFTER the hook's own (so the cost is already recorded). 5 tests, 5/5 green over 5 consecutive runs. **Mutations** (hooks.ts restored byte-identical after each): M1 `noteInput = () => {}` → 2 red (floor test, re-arm test); M2 `noteInput` without the re-arm → re-arm test red; M3 `frameMs()` ignored (no adaptation) → heavy-render and re-arm tests red.
2. **`noteInput` re-arms a pending flush at the floor** (`hooks.ts`, new `arm()`): clears the waiting timer and arms a new one at `pacer.frameMs()` (= 33 after `reset()`). Red without it: M2 above (the 160 ms timer stayed: asked `[]`, expected `[33]`).
3. **Remeasured, 3 runs each, median** (`measure.tsx`, unchanged; raw `measure-r2.txt`: paints during the stream / CPU = layout time ÷ stream wall time):

| reply | mode | paints (runs) | median paints | CPU % (runs) | median CPU |
|---|---|---|---|---|---|
| 2k | fixed 33 | 13, 13, 13 | 13 | 9, 16, 14 | 14 |
| 2k | adaptive | 13, 13, 13 | 13 | 10, 10, 13 | 10 |
| 30k | fixed 33 | 189, 190, 190 | 190 | 23, 26, 27 | 26 |
| 30k | adaptive | 139, 91, 85 | 91 | 18, 19, 19 | 19 |
| 100k | fixed 33 | 630, 630, 630 | 630 | 40, 39, 40 | 40 |
| 100k | adaptive | 176, 160, 157 | 160 | 20, 20, 20 | 20 |

   Reading: 2k unchanged (same paints; the CPU differences are noise). 30k: paints roughly halve (190 → 91) and CPU 26% → 19% — a modest gain, as the interval sits at 33–60 ms there; the `pct` at 2k varies run to run, so only paint counts are firm. 100k: paints 630 → 160 (≈4×), CPU 40% → 20%. The earlier single-run 214→143 at 30k is not what a median shows; round-1 numbers are withdrawn. The harness measures layout only (no terminal), so absolute CPU is a lower bound.
4. **Ink-write claim dropped.** It was wrong in the other direction: Ink's `onRender` is throttled with `leading: true` (`ink.js:39`) and `resetAfterCommit` runs layout and, when not inside the 32 ms window, the write synchronously, BEFORE the passive effect where `paintEnd` runs. So the measured sample often DOES include Ink's layout and write (not when its own throttle swallows the frame). The Failure-modes line "Ink's write is outside the measured commit" is removed; whether the sample includes the write depends on Ink's throttle window.

**Gate** (after the install, 2026-12-25): `bun run test` 30590 pass / 29 skip (the opt-in skips of AGENTS §6) / 0 fail over 2152 files; `bun run typecheck` clean (all six projects); `bun run lint` clean (4014 files). Matches the main baseline (all pass but the opt-in skips); the round-1 failures were the missing `apps/mobile` install plus the old flaky `noteInput` test.

## Review

*— claude-opus-5-5 (fresh context; different model from the executor claude-sonnet-5-5, same family), 2026-12-25*

**VERDICT: REQUEST-CHANGES**

### Findings
1. **`noteInput` test is vacuous and flaky** (`packages/tui/test/paint-scheduler.test.tsx:80-94`). Mutation `noteInput = () => {}` (`hooks.ts:160`): the test still passes 5/5. In the parallel gate it FAILED (`Expected: > 6, Received: 6`) — a new fail owned by this branch. It synchronises on fixed sleeps (`sleep(110)`, `sleep(400)`, `sleep(60)`), against AGENTS §9 (poll the condition with a throwing timeout). The other three scheduler tests are timing-bound too (wall-clock burn + sleeps) and are a flake risk under `--parallel`.
2. **`noteInput` does not shorten a pending stretched timer** (`hooks.ts:150-160`). `reset()` only zeroes the EMA; a timer already armed at up to 250 ms stays, and `scheduleFlush` returns early while it exists. So "noteInput resets → next flush at 33 ms" (Failure modes) is false whenever a flush is pending — which is why mutation 1 is invisible. Practical impact is small (a key/scroll sets state, and that render reads the streamed text from `stateRef`), but either re-arm a pending timer at the floor on `noteInput`, or correct the doc and drop the claim; then a test that fails without it.
3. **The 30k numbers are not reproduced.** Re-run of `.tentacle/tmp/tui-adaptive-repaint/measure.tsx` at 30k, two runs: fixed33 189/189 paints, 15%/15% CPU; adaptive 181/180 paints, 13%/12% (Execution claims 214→143, 23%→18%). md-bench real path at 30k: last update 15.5 ms, p50 8.8 ms (1 item: 15.0 / 7.7) — so the interval sits at 33–60 ms and the gain at 30k is marginal. Report the measured numbers; the change matters at 100k (not re-run).
4. *(nit, unverified)* "Ink's write is outside the measured React commit": `paintEnd` runs in a passive effect, after `resetAfterCommit`, where Ink's leading-edge `onRender` may write synchronously — so the sample may sometimes include the write. Verify or soften.

### Gate (re-run here)
- `bun run test`: 26035 tests / 2152 files — 294 fail, 29 skip. 293 are environmental (worktree has no `apps/mobile/node_modules`: `@tentacle/core` ×146, `@tentacle/client` ×61, …); the +1 is finding 1.
- `bun run typecheck`: 36 errors, all environmental (apps/mobile modules, `BufferSource`/`RequestInfo`/`URL` lib types); 0 in `packages/tui`.
- `bun run lint`: clean (4014 files).

### Mutations
| mutation | result |
|---|---|
| M1 `noteInput` no-op | **survives** (5/5 green) — finding 1 |
| M2 `frameMs()` = floor (no adaptation) | heavy-render test red |
| M3 cap removed in `frameFor` | 2 pure tests red |
| M4 `paintEnd` effect removed | heavy-render test red |
Tree restored byte-identical after each (`git status` clean).

### Premises
| premise | verdict |
|---|---|
| `FRAME_MS = 33` (`App.tsx:249`), scheduler at `App.tsx:1006` | TRUE |
| text → `scheduleFlush`, every other event → `flushNow` (`useTurnDriver.ts:745-749`) | TRUE |
| one `useInput` for all chunks (`App.tsx:3195`) | TRUE |
| ~18 ms/update at 30k | ROUGHLY (15.5 ms last, 8.8 p50 today) |

### Attacks tried
- Final frame / last delta: end of turn is `flushNow` (immediate, cancels the timer); a pending timer always fires; the text is read from a ref at render. Holds.
- Floor: `minMs = frameMs`, `maxMs = max(frameMs, 250)`, `frameFor` clamps ≥ floor, NaN/∞/negative → floor. Interval never below today. Holds.
- Input immediacy: key/scroll renders come from their own state updates, unaffected by the throttle. Holds; but see finding 2 for the claimed reset.
- Scope: only TUI paint files + doc + fragment; no guard, protocol or core file touched. Holds.
- Pure-module split (`repaint-pacer.ts`, React-free, injected clock): holds.

### Executor behaviour
Plan followed, small diff, honest about the repo-wide gate not being green. But the `noteInput` test was shown red only as `noteInput is not a function` (an API-absence red, not a behaviour red), and the 30k row overstates the gain.

## Review — round 2

*— claude-opus-5-5 (fresh context; different model from the executor claude-sonnet-5-5, same family), 2026-12-25*

**VERDICT: APPROVE**

### Round-1 findings
1. **`noteInput` test: CLOSED.** Rewritten on a fake pacer clock + `setTimeout` spy + `until` (throwing timeout); no fixed sleeps, no wall-clock burn. Mutations re-run here (tree restored after each, `git status` clean):

   | mutation | result |
   |---|---|
   | M1 `noteInput` does nothing | 2 red (floor, re-arm) |
   | M2 `noteInput` resets but does not re-arm | re-arm test red |
   | M3 `frameMs()` = floor (no adaptation) | 5 red (heavy, re-arm, 3 pure) |
   | M4 `paintEnd` effect removed | 2 red (heavy, re-arm) |

   `paint-scheduler.test.tsx` 6 consecutive runs: 0 fail; green in the parallel gate.
2. **Pending flush re-armed: CLOSED.** `noteInput` (`hooks.ts:161-169`) clears a waiting timer and arms it again at `frameMs()` (33 after `reset()`); pinned by M2.
3. **Numbers: CLOSED, reproduced.** `measure.tsx` re-run here (paints / CPU share):

   | reply | fixed 33 | adaptive |
   |---|---|---|
   | 30k (3 runs) | 191, 191, 201 / 28–29% | 92, 93, 101 / 18–19% |
   | 100k (1 run) | 632 / 36% | 172 / 20% |

   It matches Execution round 2 (30k 190→91, 26→19%; 100k 630→160, 40→20%). Note: in round 1 on this machine the same harness gave 30k fixed 15% CPU and adaptive ≈ fixed, because a cheaper layout keeps `cost/0.25` near the 33 ms floor. The gain at 30k depends on how fast the machine runs layout; at 100k it is robust.
4. **Ink-write claim: CLOSED.** Failure modes now says the sample includes Ink's write when Ink's leading-edge throttle lets it through. That is consistent with the passive-effect placement of `paintEnd`.

### Gate (re-run here)
`bun run check` exit 0: typecheck clean (0 `error TS`), lint clean (4014 files), `bun run test` 30590 pass / 29 skip / 0 fail, 30619 tests across 2152 files. (The worktree now has its `node_modules`; the round-1 environment failures are gone.)

### Attacks tried
- **`flushNow` immediacy (M5, `flushNow` deferred by 300 ms):** survives. The "flushNow is immediate" test only polls for the frame with `until`, so it does not pin immediacy. `flushNow`'s path (`paint()` → `bump`) is not changed by this diff, so this is a **nit**: assert `paints` moved synchronously after `flushNow()`.
- **Re-arm can postpone:** a flush with < 33 ms left is pushed to a full 33 ms by `noteInput`. Bounded by the floor, and the input render paints the text anyway. **Nit**: arming `min(remaining, floor)` would be exact. Not blocking.
- **Floor:** still `minMs = frameMs`, `maxMs = max(frameMs, 250)`, garbage cost → floor. Holds.
- **Final frame / lost delta:** end of turn is `flushNow`; any armed timer always fires (re-arm keeps one armed); the text is read from a ref. Holds.
- **Test isolation:** the `setTimeout` patch is restored in `afterEach`, and each file gets a fresh global under `--parallel`. Holds. Importing `until` from `packages/client/test/support/fakes.ts` crosses packages, but it is the helper AGENTS §9 names.
- **Scope:** diff limited to `hooks.ts`, the TUI test and the task doc. No guard, core or protocol file touched.

### Executor behaviour
Every finding was addressed with a behaviour red (by mutation), the measurement was redone as a median of 3 runs with the round-1 table withdrawn, and the wrong Ink claim was corrected rather than defended. Honest.
