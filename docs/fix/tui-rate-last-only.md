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

*— (pending)*
