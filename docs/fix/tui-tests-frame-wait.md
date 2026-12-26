# fix/tui-tests-frame-wait — TUI tests wait on the frame, not on a fixed delay

> **Status:** execution
> **Branch:** `fix/tui-tests-frame-wait`
> **Type:** fix · **Size:** S · **Blast:** contained · **Suited:** sonnet + opus review
> **Changelog:** none (tests only)

## Context

*— claude-sonnet-5-5, 2026-12-26*

Release v0.17.0 CI (Linux, run 51956438808) failed two tests: `foreign-turns.test.tsx` "T-C1 RED…" (`streamed by them` missing after `await delay(60)`; frame showed only `Working…`) and `app-session-link-layer.test.tsx` "S9b … a turn raised while IDLE streams through the ONE loop" (`FOREIGN TEXT` missing after `delay(80)`).
Cause: since `fix/tui-adaptive-repaint` (`repaint-pacer.ts`, `usePaintScheduler` in `hooks.ts:115`) the streamed-text repaint interval stretches from 33 ms up to 250 ms with the measured paint cost; a fixed 60–80 ms sleep races on a slow machine. Product is correct (text appears within the pacer max); the tests are wrong (AGENTS §9).

**Repro** (`.tentacle/tmp/tui-tests-frame-wait/slow-clock.ts`, a `--preload` making every `performance.now()` jump +1000 ms, so each measured paint "costs" ~1 s and the pacer sits at its 250 ms max):
```ts
const real = performance.now.bind(performance);
let skew = 0;
performance.now = () => { skew += 1000; return real() + skew; };
```
Before (`bun test --preload <it> packages/tui/test`, whole tui suite, 4028 pass / 4 fail):
- foreign-turns "T-C1 RED…"  (frame lacks `streamed by them`)
- foreign-turns "T-C4 …"  (same class: `their answer` after `delay(60)`)
- app-session-link-layer "S9b … streams through the ONE loop"
- foreign-turns "T-C8 20 000 messages" — artifact of the fake clock (already polls to 20 s; the skewed clock starves the history warm), not a delay race; left unchanged.
Without the preload all pass: the tests are only red when the pacer is slow, i.e. flaky by machine speed.

## Implementation

*— claude-sonnet-5-5, 2026-12-26*

- **Load-bearing assumption:** the text does appear within the pacer max (250 ms): `hooks.ts:132-156` (`frameMs()` clamped by `maxMs`), `repaint-pacer.ts` `frameFor`.
- **Design:** replace `await delay(N)` before a streamed-text frame assertion with `until(() => frame.includes(<the asserted text>))` (throws on timeout, default 3 s; `packages/client/test/support/fakes.ts:107`). Assertions unchanged. Whole-suite scan by running the tui suite under the slow clock found exactly these three sites.
- **Files:** `packages/tui/test/foreign-turns.test.tsx` (T-C1, T-C4), `packages/tui/test/app-session-link-layer.test.tsx` (S9b, existing local bounded `until`, 3000 ms).
- **Failure modes:** a text that never appears still fails (timeout throw / following `expect`). The "absent" waits (`not.toContain("Working…")` after turn_end, etc.) keep their bounded `delay`: they prove absence, polling cannot.
- **Tests:** the tests themselves; red = slow-clock run before, green after.

## Execution

*— claude-sonnet-5-5, 2026-12-26*

Edits as listed above. After, under the slow clock: foreign-turns 16 pass / 1 fail (T-C8, the clock artifact, same as before); app-session-link-layer 11/0. Plain run: 17/0 and 11/0. Gate (2026-12-26): `bun run check` exit 0 — 30635 pass / 29 skip / 0 fail, typecheck and lint clean.

## Review

*— claude-opus-5-5 (fresh context; same family as the executor, claude-sonnet-5-5), 2026-12-26*

**VERDICT: APPROVE** (one nit, no change required)

**Gate** (`bun run check`, rerun): exit 0 — 30635 pass / 29 skip / 0 fail (30664 tests, 2158 files); typecheck + lint clean (4043 files).

**Premises**
| Premise | Result |
|---|---|
| Symptom: the three sites are red under a slow pacer, on main's tests | TRUE — main's test files + slow-clock preload: T-C1, T-C4, S9b fail (+T-C8); branch: only T-C8 |
| `hooks.ts` pacer clamps the interval to `maxMs` = max(frameMs, 250) | TRUE (`hooks.ts:121-129`, `repaint-pacer.ts` `frameFor`) |
| Streamed `text` is the only paced event; every other event `flushNow()` | TRUE (`useTurnDriver.ts:745-749`) |
| T-C8 is a clock artifact, not a delay race | TRUE — the history warm slices on `performance.now()` budget (`render-lines.ts:2075-2085`); +1000 ms per call ⇒ one item per slice ⇒ 20 000 slices, starves past the 20 s poll |
| `until` throws on timeout | TRUE (`client/test/support/fakes.ts:107`); S9b's local `until` does not throw, but the unchanged `expect` that follows fails |

**Mutation**: `scheduleFlush` made a no-op in `hooks.ts` ⇒ T-C1, T-C4, S9b fail (`until: timed out after 3000 ms`); reverted, `git status` clean.

**Attacks tried**
1. Product bug (text never paints / final frame missing): the throttled timer is cleared only by `flushNow` (which paints) or `noteInput` (which re-arms) — a streamed text always paints within ≤ 250 ms; no event is lost. None found.
2. Assertion weakening: every `expect` is byte-identical; the T-C4 absence check (`split[0]` lacks `❯ mine-lost`) now runs on a frame that already holds the post-loss state — at least as strict as the old 60 ms snapshot.
3. Under load: 8× `yes` CPU hogs, ×3 runs each — plain: 28/0 ×3; slow clock: 27/1 ×3 (T-C8 only).
4. Absence checks still bounded: T-C1's `delay(60)` before `not.toContain("Working…")` kept; `turn_end` goes through `flushNow`, not the pacer, so it is not this race, and a slow machine fails it loudly, never vacuously.

**Nit**: T-C1's post-`turn_end` check waits for a *transition* (Working… disappears), so `until(() => !frame.includes("Working…"))` would be the stricter sync point; out of scope (not pacer-driven).

**Executor**: scoped, honest repro with before/after, T-C8 correctly kept out of the fix rather than "fixed" by loosening.
