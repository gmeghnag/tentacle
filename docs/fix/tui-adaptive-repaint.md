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
- Input: `noteInput` resets → next flush at 33 ms (test); `flushNow` paints immediately regardless.
- Resize / scroll: a render not opened by `paint()` has no start → ignored by the measurement; scroll/resize chunks reset or don't affect the interval.
- Slow terminal: Ink's own write is outside the measured React commit, so the stretch is a lower bound; cap 250 ms keeps flow visible.
- One slow frame (GC): EMA halves it each paint; cheap paints decay to 33 ms in ~8 frames.

### Tests
Red first (shown on the pre-fix hook: heavy-render share 640 ms ≥ 481 ms bound, `noteInput is not a function`), then green: `repaint-pacer.test.ts` (pure), `paint-scheduler.test.tsx` (heavy render stretched; cheap keeps cadence; final/last delta painted; `noteInput` immediate).

## Execution

*— claude-sonnet-5-5, 2026-12-25*

As planned. Measurement (CPU = layout time / stream wall time, paints = repaints during the stream; layout only, no Ink write):

| reply | mode | paints | CPU share |
|---|---|---|---|
| 2k | fixed 33 | 15 | 8% |
| 2k | adaptive | 15 | 8% |
| 30k | fixed 33 | 214 | 23% |
| 30k | adaptive | 143 | 18% |
| 100k | fixed 33 | 715 | 40% |
| 100k | adaptive | 266 | 19% |

Small replies are unchanged; at 100k paints drop 2.7× and the CPU share halves. Gate: `bun test packages/tui` 4031 pass / 0 fail; biome clean; `tsc --noEmit` has 0 errors in packages/tui. Full `bun run test` (293 fail) and `typecheck` (apps/mobile, BufferSource) fail only for environment reasons in this worktree (apps/mobile has no node_modules: `@tentacle/core`, `@noble/hashes`, `highlight.js` not found) — none touches TUI; not verified green repo-wide.

## Review

*— claude-sonnet-5-5, 2026-12-25*

Pending a fresh-context review. Known limit: the measured cost excludes Ink's diff/write; unverified on a real slow terminal.
