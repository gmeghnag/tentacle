# fix/sessions-swipe-title — A swiped Sessions row keeps its title

> **Status:** implementation (APPROVED — owner delegated the details)
> **Branch:** `fix/sessions-swipe-title`
> **Type:** fix · **Size:** S · **Blast:** contained (apps/mobile only) · **Suited:** Sonnet exec + standard in-context Review
> **Changelog:** `changelog.d/sessions-swipe-title.fixed.md` — «**A swiped Sessions row keeps its title.** …»

## Context

*— claude-sonnet-5-5, 2026-12-12*

Follow-up of feat/sessions-swipe (merged d643ee4e, owner chose mockup variant B). When a row is swiped, its title and meta line vanish and only a chevron remains: the whole row is `translateX`'d left by the actions' width, so the text slides off-screen. Variant B (mockup crops `b-1`, `b-3`, `b-4`) keeps the title visible from the row's left inset, truncated with an ellipsis («Andamento azioni Nvidia …»), the two outline actions on the right of the same row.

**Repro (evidence):** simulator shots of flow 60, `.tentacle/mockups/sessions-swipe/sim/60-sessions-swipe-open-dark.png` and `60-sessions-swipe-archived-dark.png` — title and meta absent while revealed. Cause in source: `SwipeRow.tsx:137-142` translates the whole `Animated.View` by `offset` (to `-SWIPE_ACTIONS_WIDTH`, `:60`), content included.

## Implementation

*— claude-sonnet-5-5, 2026-12-12*

### Load-bearing assumption

The row's title is already a one-line, flex-filling, ellipsizing label, so **narrowing the row's width** (instead of translating it) yields the B look with no change to `Row`. Proof: title `numberOfLines={1}` at `src/ui/Row.tsx:164`; the label column fills the row with `flex: 1` (`Row.tsx:17-19`, `:298`); meta `numberOfLines={1}` at `SessionsScreen.tsx:200`; the chevron is a trailing sibling, optional via `chevron` (`Row.tsx:84`, `:274`).

### Preconditions

- Actions are absolutely positioned at the right, width `SWIPE_ACTIONS_WIDTH`, behind the row, rendered only while `open || dragging` (`SwipeRow.tsx:99-136`, `:149-156`).
- The gesture maths is pure and untouched: `swipeClaims/swipeOffset/swipeRelease/swipeReduce` (`swipe-row.ts:32-87`); offset is in `[-SWIPE_ACTIONS_WIDTH, 0]`. Gesture behaviour, F13/F14, and «the gesture never fires an action» do not change.
- No AGENTS §7 trust rule is touched (pure UI layout, no protocol/persistence).

### Design

Option chosen (orchestrator decision, recommended): **reveal = narrower row, not translated row.**

1. `swipe-row.ts` (pure): add `swipeReveal(offset) = -offset` (width given to the actions, clamped `[0, SWIPE_ACTIONS_WIDTH]`) and `swipeShowsChevron(open, dragging) = !open && !dragging` (the chevron hides while revealed or being dragged). Documented in the module header.
2. `SwipeRow.tsx`: replace `transform: [{translateX: offset}]` by `marginRight: reveal` on the ground-coloured `Animated.View`, where `reveal` is the same `Animated.Value` driven by `-offset` semantics (store the positive reveal in the value; `swipeOffset` result is negated at the single `setValue` site). Margin animation is layout, so `useNativeDriver: false` for the snap timings (180 ms, one row; acceptable). The margin area shows the absolutely-positioned actions behind it, exactly as the translated row did. Row content keeps its left inset; the title ellipsizes in the remaining width.
3. `SwipeRow` exposes `chevron` to the child through a render prop: `children: ReactNode | ((view: { chevron: boolean }) => ReactNode)`; `SessionsScreen.tsx:161-205` passes `chevron={view.chevron}` to `Row` (replacing the literal `chevron` at `:191`).
4. e2e flow 60 asserts the title is visible while revealed.

Rejected: overlaying the actions over a still row (title would be covered, no ellipsis); `translateX` with an oversized row (title still slides).

### Files

1. `apps/mobile/src/swipe-row.ts` — `swipeReveal`, `swipeShowsChevron`.
2. `apps/mobile/src/ui/SwipeRow.tsx` — margin-driven reveal, render-prop `chevron`.
3. `apps/mobile/src/screens/SessionsScreen.tsx` — consume the render prop.
4. `apps/mobile/test/sessions-swipe.test.ts` — pure tests (below).
5. `apps/mobile/e2e/flows/60-sessions-swipe.yaml` — `assertVisible: id "session-${SWIPE_ID}"` after each swipe (open and archived), plus a wiring check in `test/e2e-flows.test.ts` that the flow asserts it.
6. `changelog.d/sessions-swipe-title.fixed.md`.

### Failure modes

- Swipe cancelled / terminated: `onPanResponderTerminate` snaps `reveal` to the resting value (`SwipeRow.tsx:86-93`); title width follows, no stuck narrow row.
- Another row opens / scroll / tap elsewhere: the `open` effect snaps this row back (`:67-69`) — reveal returns to 0, chevron returns.
- Very long title / large font scale: ellipsis by `numberOfLines={1}`; meta likewise. Very short width: `minWidth: 0` on the text column (`Row.tsx:296`) prevents overflow.
- Reduced-motion: unchanged (same 180 ms timing; no new animation kind).
- Archived rows (dimmed): same path; flow 60 covers it.

### Tests

Red first, on the property that kills the bug:

- `sessions-swipe.test.ts`: `swipeReveal(swipeOffset(-1000,false))` = `SWIPE_ACTIONS_WIDTH` and `swipeReveal(0)` = 0 (**red** now: export missing — will fail at the assertion once a stub is absent; executor records the red output); `swipeShowsChevron`: false when open or dragging, true at rest. Mutation: return `true` always → fails.
- A source-wiring test (the repo's pattern, cf. `drawer-row-actions-wiring.test.ts`) pinning that `SwipeRow.tsx` no longer contains `translateX` on the row and `SessionsScreen.tsx` passes the render-prop chevron (red on current code).
- e2e flow 60: `assertVisible` of the row's testID after the swipe (the row stays mounted, so this proves the content is on screen, not off-edge; Maestro's visibility check uses on-screen bounds — executor confirms it is red on the old build, else records that the shot comparison is the evidence).
- Re-shoot flow 60 dark + light on the simulator (`60-sessions-swipe-open-{dark,light}`, `-archived-{dark,light}`), compare by eye with `crops/b-1.png`, `b-3.png`, `b-4.png`; paste the new shot paths under Execution.

Journey test: single client, not cross-principal — flow 60 is the journey and is already in the gate.

## Execution

*— claude-sonnet-5-5, 2026-12-12*

**STOPPED at the load-bearing check; no code edited.**

The plan's assumption («the row's title is already a one-line, ellipsizing label») does not hold:

- `src/ui/Row.tsx:164` (cited as the title's `numberOfLines={1}`) is the **value** text (`valueText`), not the title.
- The title `<Text>` (`Row.tsx:248-253`) has **no `numberOfLines`**: it wraps. This is deliberate: the Row header comment (`Row.tsx:14-19`) says «the label NEVER truncates: it wraps … a truncated setting name is a bug». Only the subtitle takes `subtitleLines` (`:258`).
- Consequence: narrowing the row by `marginRight` makes a long session title wrap onto more lines and the row grow taller, not ellipsize as in mockup B («Andamento azioni Nvidia …»). Design step 2 therefore does not yield the B look.

Decision needed (plan fix, then re-approve): add an opt-in `Row` prop, e.g. `titleLines?: number` (passed as `numberOfLines`, with `ellipsizeMode="tail"`), and have `SessionsScreen` pass `titleLines={1}`. This changes `Row.tsx`, a shared component, so Blast moves from contained to cross-module (the prop is opt-in and the default is unchanged). The plan's Files and Tests then need a Row test for the default (wraps) against `titleLines` (capped). Alternative: accept the wrapping title while revealed. The row would grow taller on swipe, a layout jump, so not recommended.

## Review

*— claude-opus-5-5, 2026-12-12*

**Verdict: PASS (docs-only stop).** `git diff main...HEAD` is only this doc: no code, so no gate run.

1. The Execution stop is correct. `Row.tsx:164` is the value text (`numberOfLines={1}`), not the title. The title `<Text>` at `Row.tsx:244-248` has no `numberOfLines`, and the header comment (`Row.tsx:14-19`) says the label never truncates. The plan's load-bearing assumption is FALSE, so narrowing the row would wrap the title instead of ellipsizing it.
2. Next step: re-plan with an opt-in `Row` `titleLines` prop (Blast becomes cross-module). Add a default-wraps test and a capped test, keep the other Files and Tests, and have the owner or orchestrator re-approve.
3. No privacy issue found in the diff.

Not run: e2e, tests, lint, typecheck (nothing to run).
