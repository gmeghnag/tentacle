# fix/sessions-swipe-row-title — A swiped Sessions row keeps its title

> **Status:** implementation (APPROVED — owner delegated the details to the orchestrator)
> **Branch:** `fix/sessions-swipe-row-title`
> **Type:** fix · **Size:** S · **Blast:** cross-module (shared `Row` component, opt-in prop) · **Suited:** Sonnet exec + standard Review that checks the «other `Row` users unchanged» pin
> **Changelog:** `changelog.d/sessions-swipe-row-title.fixed.md` — `- **A swiped session row keeps its title.** Swiping a row in Sessions left now shows its title and status line, cut with «…», beside Delete and Archive. Before, the text slid off-screen and only a chevron was left.`

Follows `docs/fix/sessions-swipe-title.md`. That attempt was merged as docs only: it stopped at its load-bearing check, because the `Row` title wraps and does not ellipsize. The orchestrator approved this re-plan on 2026-12-12: an opt-in `titleLines` prop on `Row`.

## Context

*— claude-opus-5-5, 2026-12-12*

This follows feat/sessions-swipe (merged d643ee4e, mockup variant B). When a Sessions row is swiped left, its title and meta line disappear. The row moves left by the width of the actions, so the text slides off-screen.

**Repro (evidence):** the simulator shot of flow 60, `.tentacle/mockups/sessions-swipe/sim/60-sessions-swipe-open-dark.png` (checked by eye 2026-12-12). The swiped row under IDLE shows **only a chevron** at about x 700/1186, then Delete and Archive. It has no title and no «1 attached · just now» line. Every other row shows both. `60-sessions-swipe-archived-dark.png` is the same shot for the archived row.

**Target (mockup B):** `.tentacle/mockups/sessions-swipe/crops/b-1.png` (also `b-3.png` and `b-4.png`). The swiped row keeps «Andamento azioni Nvidia …» from the row's normal left inset, on one line ending in «…». The meta line «1h ago» sits under it. There is no chevron, and the two outline actions are on the right of the same row.

**Cause in the source:**
- `apps/mobile/src/ui/SwipeRow.tsx:137-142` translates the whole row (`transform: [{ translateX: offset }]`), content included.
- The resting offset is `-SWIPE_ACTIONS_WIDTH` (`:60`, `:80`, `:89`), which is 152 pt (`swipe-row.ts:22-24`).

Constraint: apps/mobile only. Gesture decisions stay in the pure `swipe-row.ts` (AGENTS §7). This does not touch any trust, protocol or persistence rule.

## Implementation

*— claude-opus-5-5, 2026-12-12*

### Load-bearing assumption

If the row is **narrowed** instead of translated, and its title is capped at one line, the B look follows. This is only true if `Row` can cap its title, and today it cannot:
- The title `<Text>` at `apps/mobile/src/ui/Row.tsx:248-253` has no `numberOfLines`, so it wraps. The header comment says this is deliberate (`Row.tsx:14-19`).
- The pattern to copy already exists: the opt-in `subtitleLines` (`Row.tsx:57-58` prop, `:115` destructure, `:258` `numberOfLines={subtitleLines}`). When it is absent, the subtitle is never cut.

So the fix needs an **opt-in `titleLines?: number`**, built the same way as `subtitleLines`. When it is absent, the code passes `numberOfLines={undefined}`, the same as today.

### Preconditions

- The label column fills the row and may shrink (`text: { flexShrink: 1, minWidth: 0 }`, `textFill: { flex: 1 }`, `Row.tsx:296-298`). A capped title therefore ellipsizes at the width the row actually has, and a narrower row gives a shorter title.
- The chevron is an optional trailing sibling (`Row.tsx:84`, `:125` default `false`, `:274`). The sessions screen passes it as a literal (`SessionsScreen.tsx:191`).
- The meta line is the `Row`'s children: a `flexDirection: "row"` View (`SessionsScreen.tsx:484`) whose last `Text` already has `numberOfLines={1}` (`:200`). That Text has no `flexShrink`. As a flex-row child it may refuse to shrink, so it gets `flexShrink: 1` here. Without it, the meta could overflow instead of showing «…».
- The actions are absolute, right-aligned, `SWIPE_ACTIONS_WIDTH` wide, and drawn only while `open || dragging` (`SwipeRow.tsx:99-136`, `:153-160`). A row that is `SWIPE_ACTIONS_WIDTH` narrower uncovers them exactly as the translated row did.
- `swipeOffset` already clamps to `[-width, 0]` (`swipe-row.ts:36-40`). It is pure and stays unchanged, as do `swipeClaims` (`:29-34`), `swipeRelease` and `swipeReduce`. «The gesture never fires an action» still holds.
- `Row` is used by 12 files under `src/` (`grep -rlE "<Row\b" src`). The prop is opt-in, so all of them except `SessionsScreen` stay byte-identical.

### Design

#### Orchestrator decisions

The owner delegated these; each is the recommended option, and none touches an AGENTS §7 trust rule.

1. **`Row` gets an opt-in `titleLines?: number`, approved by the orchestrator on 12/12.**
   - It is passed to the title `<Text>` as `numberOfLines={titleLines}`. The «…» comes from React Native's default `ellipsizeMode`, which is `"tail"`, the same as `subtitleLines`.
   - When it is absent, the title is unchanged.
   - Amend the header comment at `Row.tsx:14-19`. The label still never truncates by default. A caller may cap it when the label is content, not a setting name (session titles). Only `SessionsScreen` does so.
2. **The row is revealed by narrowing it, not by translating it.**
   - `SwipeRow`'s ground-coloured `Animated.View` drops `transform: [{ translateX }]` for `marginRight: reveal`.
   - `reveal` is an `Animated.Value` holding the **positive** width given to the actions.
   - The row content keeps its left inset, and the title ellipsizes in what is left.
   - A margin is a layout property, so the three `Animated.timing` calls switch to `useNativeDriver: false` (`SwipeRow.tsx:62`, `:82`, `:91`). This only affects one row and a 180 ms snap.
3. **Pure helpers in `swipe-row.ts` (AGENTS §7):**
   - `swipeReveal(offset: number, width = SWIPE_ACTIONS_WIDTH): number` returns `-offset` clamped to `[0, width]`. It is used at the single `setValue` site: `reveal.setValue(swipeReveal(swipeOffset(g.dx, openRef.current)))`.
   - `swipeRevealTo(open: boolean, width = SWIPE_ACTIONS_WIDTH): number` returns `open ? width : 0`. It replaces the three `open ? -SWIPE_ACTIONS_WIDTH : 0` targets.
4. **The chevron hides while the row is open.**
   - `SessionsScreen` passes `chevron={swipeShowsChevron(swipe.open, row.sessionId)}` instead of the literal at `:191`.
   - `swipeShowsChevron(openId: string | null, id: string): boolean` is `openId !== id`, pure, in `swipe-row.ts`.
   - Rejected: also hiding it mid-drag through a render prop out of `SwipeRow`. That means more API for a 180 ms frame. During a drag the chevron sits at the narrowing row's right edge, next to the actions, and does not overlap them.
5. **`SessionsScreen` passes `titleLines={1}`** on its session rows. It also gives the meta `Text` (`:200`) `flexShrink: 1` and gives the meta `View` (`:193`) `testID={`session-${row.sessionId}-line`}`, so e2e can check the text area directly.

Rejected alternatives:
- Overlay the actions on a still row: the title would be covered and not ellipsized.
- Keep `translateX` and widen the row: the title still slides away.
- Cap all `Row` titles: this breaks Design 4 («a truncated setting name is a bug»).

### Files

In dependency order:
1. `apps/mobile/src/swipe-row.ts`: add `swipeReveal`, `swipeRevealTo` and `swipeShowsChevron`, documented in the module header.
2. `apps/mobile/src/ui/Row.tsx`: add the `titleLines` prop and its doc comment, destructure it, pass `numberOfLines={titleLines}` on the title Text, and amend the header comment.
3. `apps/mobile/src/ui/SwipeRow.tsx`: replace the `translateX` reveal with the `marginRight` reveal, use the helpers, and set `useNativeDriver: false`. Update the header comment.
4. `apps/mobile/src/screens/SessionsScreen.tsx`: add `titleLines={1}`, the `chevron={swipeShowsChevron(...)}` call, the meta `flexShrink: 1` and the meta testID.
5. `apps/mobile/test/sessions-swipe.test.ts`: pure tests for the three helpers.
6. `apps/mobile/test/row-title-lines.test.ts` (new): rendered `Row` tests, copying the mocked-host walker of `test/row-a11y.test.ts:72-98`, `:129-130`.
7. `apps/mobile/test/sessions-swipe-wiring.test.ts` (new; source-pinned, in the pattern of `drawer-row-actions-wiring.test.ts:15-20`): wiring checks.
8. `apps/mobile/e2e/flows/60-sessions-swipe.yaml`: after each swipe (open and archived), `assertVisible: id "session-${SWIPE_ID}-line"`.
9. `changelog.d/sessions-swipe-row-title.fixed.md`: the bullet from the metadata line.

### Failure modes

- **Drag cancelled or terminated:** `onPanResponderTerminate` snaps `reveal` to `swipeRevealTo(openRef.current)`, so no row stays narrowed.
- **Another row opens, a scroll, a tap elsewhere:** the `open` effect (`SwipeRow.tsx:67-69`) snaps this row back to 0, and the chevron comes back because `swipe.open !== id`.
- **Very long title or large Dynamic Type:** it is capped at 1 line with «…». The row height does not jump on swipe, because the title was 1 line before the swipe too (`titleLines={1}` applies at rest as well). Note the behaviour change: at rest, a session title that used to wrap is now one ellipsized line, as in mockup B. The full title is still read by VoiceOver through `accessibilityLabel` (`SessionsScreen.tsx:179`).
- **Meta line too wide:** with `flexShrink: 1` it ellipsizes. Without it, it overflows under the actions, which the shot would show.
- **Other `Row` users:** `titleLines` is absent, so `numberOfLines` is `undefined` and the title still wraps. This is pinned by a test (below).
- **JS-driven margin animation under load:** one row, layout on each move frame. If the shots show jank, record it under Execution and do not change the design silently.
- **Archived (dimmed) row:** same code path. Flow 60's archived step covers it.

### Tests

Red before green (§9). The executor records each red output under Execution.

1. **Rendered `Row`** (`row-title-lines.test.ts`, red now because the prop is ignored):
   - `titleLines: 1` means the title Text node (the Text whose child is the title string) has `numberOfLines === 1`.
   - **Other users unchanged:** with no `titleLines`, the same node has `numberOfLines === undefined`. This holds both with and without `subtitleLines: 2`, which pins that the two props are independent.
   - Mutation check: hard-code `numberOfLines={1}` on the title, and the default test must go red.
2. **Pure helpers** (`sessions-swipe.test.ts`, red now because the exports are missing; the import error is the recorded red):
   - `swipeReveal(swipeOffset(-1000, false))` is `SWIPE_ACTIONS_WIDTH`. `swipeReveal(0)` is `0`. `swipeReveal(10)` is `0`, so it never goes negative.
   - `swipeRevealTo(true)` is `SWIPE_ACTIONS_WIDTH`. `swipeRevealTo(false)` is `0`.
   - `swipeShowsChevron("a", "a")` is `false`, while `("b", "a")` and `(null, "a")` are `true`.
   - Mutation check: if `swipeShowsChevron` always returns `true`, the test goes red.
3. **Wiring** (`sessions-swipe-wiring.test.ts`, red now):
   - `SwipeRow.tsx` has no `translateX` and does have `marginRight`.
   - `SessionsScreen.tsx` passes `titleLines={1}` and `swipeShowsChevron(`, and no longer has the bare `chevron` prop line.
4. **e2e, flow 60:** `assertVisible` of `session-${SWIPE_ID}-line` after the open and archived swipes.
   - Maestro counts an element whose bounds are fully off-screen as not visible. In the old shot the whole text column is off-screen, so the executor should confirm the check is red on the old build if a build is at hand.
   - If it cannot be shown red, record that, and the rendered tests plus the shot comparison are the evidence.
   - `test/e2e-flows.test.ts` already parses every flow, so the new step is checked for syntax there.
5. **Re-shoot flow 60, dark and light,** on the simulator: `60-sessions-swipe-open-{dark,light}.png` and `60-sessions-swipe-archived-{dark,light}.png`.
   - Compare them by eye with `crops/b-1.png`, `b-3.png` and `b-4.png`: title from the left inset with «…», meta line under it, no chevron, two outline actions.
   - Put the new shot paths under Execution.
6. **Gate:** `bun test apps/mobile/test/<file>` while iterating, then `bun run check` (including `tsc -p apps/mobile`).

Journey test: this is a single client, not cross-principal (AGENTS §8). Flow 60 is the journey and is already in the e2e gate.

## Execution

*— claude-sonnet-5-5, 2026-12-12*

**Load-bearing check:** held. The title `<Text>` in `Row.tsx` had no `numberOfLines`, and `subtitleLines` is the pattern copied. No drift from the Implementation.

**Setup:** the worktree had no `node_modules`, so every mobile test failed on import (even `row-a11y`). I ran `bun install --frozen-lockfile`. No tracked file changed.

**Red (before the code):** `row-title-lines`, the three new helper tests and `sessions-swipe-wiring` gave 7 fails: «`swipeReveal` is not a function» and the like for the helpers, and `expected 1, received undefined` for `titleLines: 1`. The e2e `-line` check was not run on the old build; the evidence is the old shot (flow 60, chevron only) against the new one.

**Built (in order):**
1. `swipe-row.ts`: `swipeReveal`, `swipeRevealTo`, `swipeShowsChevron`.
2. `Row.tsx`: the `titleLines` prop, and the header comment amended.
3. `SwipeRow.tsx`: `translateX` replaced by `marginRight: reveal`, with `useNativeDriver: false` on the three timings.
4. `SessionsScreen.tsx`: `titleLines={1}`, `chevron={swipeShowsChevron(...)}`, the meta `flexShrink: 1` (`styles.metaText`) and the `session-<id>-line` testID.
5. Tests: `row-title-lines.test.ts` (new), `sessions-swipe-wiring.test.ts` (new), and the helper tests added to `sessions-swipe.test.ts`.
6. Flow 60: `assertVisible session-${SWIPE_ID}-line` after the open and archived swipes.
7. `changelog.d/sessions-swipe-row-title.fixed.md`.

**Green:**
- The 5 touched files (the 3 above plus `e2e-flows` and `row-a11y`): 123 pass, 0 fail.
- `tsc -p apps/mobile` is clean.
- `biome` is clean on the changed files after `--write`.

**Mutations (both red, then reverted and green):**
- `numberOfLines={1}` hard-coded on the title: «absent» and «subtitleLines» go red.
- `swipeShowsChevron` always `true`: its test goes red.

**e2e:** `scripts/e2e-gate.sh <sim> --only 60-sessions-swipe` gave `GATE PASS — 1 passed, 0 failed (108 s)`.
- Run: `.tentacle/tmp/e2e-mobile/1797079252564/`.
- Shots: `.../ios26/60-sessions-swipe/2026-12-12_134631/60-sessions-swipe/takeScreenshot/60-sessions-swipe-{open,archived}-{dark,light}.png`.
- Checked by eye, open-dark: «compose» and «just now» keep the left inset, there is no chevron, Delete and Archive are on the right, and the other rows are unchanged. I did not look at the other three shots.
- The shots were not copied into `.tentacle/mockups`.

**Unverified:** the «…» on a long title was not seen on screen (the seeded titles are short); it follows from `numberOfLines={1}`. JS-driven margin animation jank was not measured.

## Review

*— claude-opus-5-5, 2026-12-12* (fresh context; same family as the planner, a different model from the executor)

**Verdict: APPROVE-WITH-NITS.** No HIGH or MEDIUM findings.

**Gate (re-run by the reviewer):**
- Touched tests (`row-title-lines`, `sessions-swipe`, `sessions-swipe-wiring`, `band-wiring`, `e2e-flows`, `row-a11y`): 143 pass, 0 fail.
- `bun run lint`: clean. `bun run typecheck`: clean.
- e2e `--only 60-sessions-swipe`: `GATE PASS — 1 passed, 0 failed (of 1; 103 s)`, run `1797080169988`.
- The full `bun run test` was not run in this pass.

**Mutations (each reverted, then the tree was clean and the tests green):**
- `Row.tsx:254` set to `numberOfLines={undefined}`: «titleLines: 1» went red.
- `swipeReveal` without the `max(0, …)`: «never negative» went red.
- The executor's two mutations (title hard-capped; chevron always shown) were not re-run.

**Premises:**
- TRUE: `SwipeRow` is used only by `SessionsScreen`.
- TRUE: `titleLines` is passed only there. The other `Row` users pass no `titleLines`, so their titles are unchanged.
- TRUE: the `swipeOffset` clamp, and the actions are still absolute and right-aligned.

**Attacks tried:**
1. A cancelled drag: `onPanResponderTerminate` snaps the row back to `swipeRevealTo(openRef)`. Holds.
2. Another row opens: the `open` effect snaps this one back, and the chevron returns. Holds.
3. Privacy grep of the diff (owner paths, host names, IPs, key files): nothing found.
4. §7 «logic in pure modules»: the three helpers are pure and tested. Holds.

**Nits:**
- The e2e `-line` check was not shown red on `main`. The reviewer cannot check out `main`, and on `main` the testID is simply missing, so a red there would not prove the off-screen bug anyway. The evidence is the shot.
- In `sessions-swipe-wiring.test.ts:25`, the first regex alternative never matches the formatted source. Only `flexShrink: 1` carries the check.
