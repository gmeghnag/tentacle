# fix/tui-rate-last-only — Speed line only under the last reply

> **Status:** execution (live use on the owner's terminal pending)
> **Branch:** `fix/tui-rate-last-only`
> **Size:** S · **Blast:** contained · **Suited:** any model; standard Review
> **Changelog:** `changelog.d/tui-rate-last-only.changed.md`

## Context

*— claude-sonnet-5-5, 2026-12-26*

Owner request (screenshot, 26/12): with `tui.tokenRate` = `summary`/`both` the dim line `712 tok in 1.2 s · 607 tok/s · first token 1.1 s` (`RateItem`, `state.ts:225-236`, design `docs/feat/tui-tokens-per-second.md`) stays under EVERY reply. Decided: at most one `rate` item in the transcript; when a turn appends its line, every earlier one is removed (the old stays visible while the next reply streams).

**Repro:** `turn(state,0)` twice in `token-rate-state.test.ts` → `rateItems(s)` has length 2 (expected 1); frame test: after the second turn the frame contains both `111 tok in` and `222 tok in` (2026-12-26, before the fix).

## Implementation

*— claude-sonnet-5-5, 2026-12-26*

### Load-bearing assumption
`withRateSummary` (`state.ts`, called only from the `turn_end` case) is the ONLY place a `rate` item is created (`rg 'kind: "rate"'` → one site).

### Preconditions
Items are an immutable array rebuilt per event (`append`, `state.ts:292`); no other state stores an item index across `turn_end` (frame test: transcript intact after removal). Paths: normal end, cancelled/interrupted (same `turn_end`), steering and continuation (same `turn_end`), sub-agents (their events never reach the main `rate` fold; the key doc says the main conversation only), `/clear` (`freshState` → empty items), resume (items rebuilt from messages: no rate items).

### Design
In `withRateSummary`, filter earlier `rate` items out before appending the new one. A turn with no summary leaves items untouched (old line stays). Pure reducer, no component change (§7).

### Files
`packages/tui/src/state.ts`; tests `packages/tui/test/token-rate-state.test.ts`, `token-rate-frame.test.tsx`; docs `docs/feat/tui-tokens-per-second.md`, key doc `packages/config/src/key-docs.ts` + `docs/guide/configuration.md`; `changelog.d/tui-rate-last-only.changed.md`.

### Failure modes
No new line (tool-only/cancelled before text) → old line kept. Mode `off`/`live` → no rate items, untouched. Joined/attached turn → same path.

### Tests
State: replacement over 3 turns, old line kept while streaming, cancelled-with-text replaces, cancelled-without keeps. Frame (ink-testing-library): first line present before, absent after the second turn, second present, both prompts still shown.

## Execution

*— claude-sonnet-5-5, 2026-12-26*

Red first: the 3 new tests fail on the old code (state: `Received length: 2`). Fix applied. Mutation (filter removed): same 3 fail, restored. Phone app: no per-reply speed line (`rg "tok/s|first token" apps/mobile` → no match); not changed. Gate: `bun run lint` clean; `bun run typecheck`: only the pre-existing env errors (DOM lib types), none in touched files; `bun run test`: 25900 pass, 294 fail — all `apps/mobile` module-resolution/toolchain failures from the `--filter '!@tentacle/mobile'` install here (none in tui/config; the 10+ tui token-rate tests pass). `bun run check` itself is therefore not green in this install: unverified on a full install.

Live use: not done (the agent cannot drive the owner's terminal). To verify: `tui.tokenRate: "summary"`, two replies, only the second has the line.

## Review

*— claude-sonnet-5-5 (fresh context, same model family as the executor: shared blind spots possible), 2026-12-26*

**VERDICT: APPROVE** (two nits, neither blocking)

**Gate.** `bun run lint`: clean (4114 files). `bun run typecheck`: fails only on environment errors (DOM lib types, `apps/mobile` highlight.js), 0 lines in `packages/tui`/`packages/config`. `bun run test`: 25900 pass · 29 skip · 294 fail; the non-mobile-named fails are the mobile toolchain/NSE checks of the `--filter '!@tentacle/mobile'` install. Narrow: `token-rate-state` + `token-rate-frame` + `packages/config` = 789 pass, 0 fail. `bun run check` is NOT green in this install (same as Execution says): unverified on a full install.

**Mutation.** Filter removed (`state.items`): 3 of the new tests FAIL (state ×2, frame ×1); restored, tree clean (`git status` empty). The tests are non-vacuous.

**Premise table.** `rate` item created only in `withRateSummary` (`rg 'kind: "rate"'` → state.ts:718 only): TRUE. `withRateSummary` called only from `turn_end` (state.ts:995): TRUE. `/clear` → `freshState` keeps no items (state.ts:288-290): TRUE. Resume rebuilds items from messages, no rate: TRUE (state.ts:235 doc).

**Attacks tried.**
1. Abort/cancelled: same `turn_end`; with text → replaces, without → old kept (test pins both). Holds.
2. Steering/continuation: one `turn_end` per turn, one line, filter idempotent. Holds.
3. Modes: `off`/`live` → `state.rate === null` or `showSummary` false → items untouched; `summary`/`both` → one line. Holds.
4. Sub-agent / `/clear` / resume: no rate item created or kept. Holds.
5. Frame: second turn shows one `tok in`, both prompts intact, old line present while streaming; no position breakage visible in frames. Holds.
6. Logic placement: in the pure reducer, no component change (§7). Holds.

**Findings.**
1. (nit) A turn that ends with no line (tool-only, or cancelled before any text) leaves the old line under an EARLIER reply while a newer reply exists, so "only under the last reply" is strictly "the last reply that has a measurement". It is the documented design (Failure modes); say so in the key doc/changelog only if the owner wants it exact.
2. (nit) No test for `tokenRate: "summary"` through two turns in the state file (only `both`, and the frame test uses `summary`): covered in practice by the frame test; adding one is cheap.

**What holds.** Minimal diff (10 lines in `state.ts`), docs/key-doc/changelog fragment accurate, no protocol/persistence change, phone app has no such line. Live use on the owner's terminal is still pending, as Execution says.

**Executor.** Red-first and mutation done as stated, honest about the gate and the unverified part.
