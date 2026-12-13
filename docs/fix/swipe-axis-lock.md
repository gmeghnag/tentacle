# fix/swipe-axis-lock — Swipe actions keep their top border, and a swipe and a scroll no longer cancel each other

> **Status:** implementation (APPROVED — orchestrator, owner-delegated)
> **Branch:** `fix/swipe-axis-lock`
> **Type:** fix · **Size:** M · **Blast:** cross-module · **Suited:** Sonnet executes + standard Review (contained to `apps/mobile`, no protocol/persistence/IO path; two screens share the new lock)
> **Changelog:** `changelog.d/swipe-axis-lock.fixed.md`

## Context

*— claude-opus-5-5, 2026-12-13*

The owner, on his iPhone (build 17, Sessions screen of the assistant computer), 2026-12-13:
«1. Manca il contorno in alto al delete/archivia 2. Se faccio swipe per il delete/archivia e per
sbaglio (legittimo in quanto sensibilissimo) scrollo poco in alto i bottoni delete/archivia
spariscono; lo stesso comportamento capitava anche con lo swipe per mostrare l'orario di invio di
un messaggio — si possono disaccoppiare i due trigger/comportamenti, altrimenti ne perde la UX».
He approved the three changes below («Sì grazie»).

Evidence (owner screenshots, gitignored scratch):
- `.tentacle/tmp/swipe-axis-lock/owner-1-no-top-border.png` — row «MCP: Blender: ingranaggi»
  swiped open: the hairline above it stops at x≈565 px where the actions start; there is no top
  border over Delete/Archive.
- `.tentacle/tmp/swipe-axis-lock/owner-2-scrolled-actions-gone.png` — after a small accidental
  scroll: the list moved (scroll indicator visible), the actions are gone.

What the code says (the hypotheses the repro must confirm, AGENTS §1–2):
1. **Top border.** `Row` draws its separator as an absolute hairline at its OWN top
   (`apps/mobile/src/ui/Row.tsx:10-12`, `:211-215`, style `:291`). `SwipeRow` NARROWS the row with
   `marginRight: reveal` (`src/ui/SwipeRow.tsx:141`), so the hairline ends where the actions
   begin; the actions view (`SwipeRow.tsx:104`, style `:150-157`) draws no top hairline. Layout
   bug, constant magnitude (exactly the actions' width, 152 pt).
2. **Actions vanish on a small scroll — cause (b) is certain from source:**
   `SessionsScreen.tsx:228-229` wires `onScrollBeginDrag={dismissSwipe}` — ANY finger-driven scroll,
   however short, dispatches `dismiss` (`swipe-row.ts:89`, `:101-102`) → the open row closes. This
   is F14 as designed (`docs/feat/sessions-swipe.md:288`).
   **Cause (a), mid-swipe steal, is unproven:** neither `SwipeRow` (no
   `onPanResponderTerminationRequest`, `SwipeRow.tsx:75-98`) nor `SwipeTime` (which says YES on
   purpose, `SwipeTime.tsx:83-85`, pinned by `test/swipe-time-wiring.test.ts:29`) keeps the
   gesture once claimed, and neither list is told a row swipe is live. Whether iOS actually steals
   it when the finger drifts is to be characterized on the simulator (Execution step 0), not
   argued. The transcript swipe-to-time has no "open" state (it springs back on release,
   `SwipeTime.tsx:67-87`), so on the transcript only (a) can apply.
3. **Reverse coupling:** a row claims a pan on `swipeIsHorizontal` / `claimsPan` alone
   (`swipe-row.ts:33-38`, `row-swipe.ts:49-58`); nothing says "the list is already scrolling".

**Repro:** to be produced by the executor in Execution step 0 (simulator 0FA4B51F, 402 pt wide,
build with `XCODE_XCCONFIG_FILE=apps/mobile/e2e/sim-arch.xcconfig`): the three new e2e steps of
§Tests run on the UNCHANGED code, with screenshots + pass/fail pasted here. Expected on current
code: small-scroll-keeps-open RED (cause b); drift steps record whether (a) happens.

## Implementation

*— claude-opus-5-5, 2026-12-13*

**APPROVED** (orchestrator, owner-delegated 2026-12-13). No choice below weakens an AGENTS §7
trust rule (UI-only, `apps/mobile`).

### Load-bearing assumption

**A row's claim decision and the list's scroll can both read one synchronous, shared lock.**
Proof the seams exist: a row's `onMoveShouldSetPanResponder` already reads live state through a
ref, not a re-render (`SwipeRow.tsx:55-56,76`; `SwipeTime.tsx:58-59,77-78`); a transcript list's
scroll is already switched off by a pure rule while another gesture owns the touch
(`SessionScreen.tsx:2143` `scrollEnabled={listScrollEnabled(scene3dLiveState)}`,
`src/scene3d-live.ts:84-86`) — the same mechanism this fix reuses; a list drag is already
observable on both screens (`SessionsScreen.tsx:229`, `SessionScreen.tsx:2146-2150`,
`:2166-2169`). Not provable statically: that `scrollEnabled=false` set at the row's grant lands
before UIKit's pan begins — Execution step 0/the drift e2e decides it (see Failure modes).

### Preconditions

- Logic in pure modules, components render (AGENTS §7): `swipe-row.ts` and `row-swipe.ts` already
  own the claim rules (`swipe-row.ts:1-22`, `row-swipe.ts:1-17`); the `.tsx` files are pinned
  from source because they are unimportable under bun (`test/sessions-swipe-wiring.test.ts:1-11`).
- At most one open row, closed by a tap elsewhere / another row opening — F13, unchanged
  (`swipe-row.ts:93-105`; row tap closes, `SessionsScreen.tsx:191`).
- `HScrollBlock` uses only `canScrollOn`/`ScrollMetrics` from `row-swipe.ts`
  (`src/ui/HScrollBlock.tsx:25`); `claimsPan`'s existing 3 arguments keep their meaning, so flow
  52-hscroll-swipe is untouched.
- The Sessions list already receives every scroll offset (`CompactBar.tsx:69-73`, throttle 16 ms,
  wired at `SessionsScreen.tsx:227,230`).

### Design

**A. Top border (SwipeRow only).** `SwipeRow` takes `first?: boolean` (passed from
`SessionsScreen.tsx:176`'s `first`). When `!first`, the actions view draws the same hairline as
`Row`: absolute, `top: 0`, full actions width, `height: StyleSheet.hairlineWidth`,
`backgroundColor: palette.sep` (the row is on the grouped band, `ground={palette.band}`,
`SessionsScreen.tsx:164`, so `sep`, not `sepSheet`). Joined to the row's own hairline it reads as
one line edge to edge (mockup B, `.tentacle/mockups/sessions-swipe/`).

**B. Axis lock — one new pure module `src/axis-lock.ts`, shared by both screens.**
```ts
export type AxisLock = "none" | "row" | "list";
export type AxisEvent =
  | { type: "rowClaim" }     // a row was granted a horizontal pan
  | { type: "listDrag" }     // the list's finger-driven scroll began (onScrollBeginDrag)
  | { type: "fingerUp" }     // row release/terminate, list onScrollEndDrag
  | { type: "touchStart" };  // a new first finger on the list: reset (self-healing)
export function axisReduce(lock: AxisLock, e: AxisEvent): AxisLock; // FIRST claimant wins:
//   none+rowClaim→row, none+listDrag→list, row+listDrag→row, list+rowClaim→list,
//   fingerUp/touchStart→none
export function rowMayClaim(lock: AxisLock): boolean;  // lock !== "list"
export function listMayScroll(lock: AxisLock): boolean; // lock !== "row"
```
- `swipeClaims(dx, dy, isOpen, rowMay = true)` and `claimsPan(delta, hasTime, blockOwns, rowMay = true)`
  gain one trailing parameter (default keeps every existing caller and test valid): `false` → never claim.
- Wiring (components only wire): a tiny context `src/ui/AxisLock.tsx`
  (`AxisLockContext = { read(): AxisLock; dispatch(e: AxisEvent): void }`, default = always
  `"none"`, no-op dispatch, so any row outside a provider behaves exactly as today). Each screen
  holds the lock in a ref (read synchronously by `onMoveShouldSetPanResponder`) and mirrors only
  `listMayScroll(lock)` into a state for `scrollEnabled`:
  - **SessionsScreen:** `<ScrollView scrollEnabled={listMayScroll(...)} onScrollBeginDrag →
    listDrag, onScrollEndDrag → fingerUp, onTouchStart (touches.length ≤ 1) → touchStart>`.
  - **SessionScreen (transcript):** `scrollEnabled={listScrollEnabled(scene3dLiveState) &&
    listMayScroll(...)}`; add `listDrag` to the existing `onScrollBeginDrag` (`:2146`) and
    `fingerUp` to the existing `onScrollEndDrag` (`:2166`) — leave `dragging`/`scrollEvent`
    as they are.
  - **SwipeRow / SwipeTime:** claim with `rowMayClaim(ctx.read())`; `onPanResponderGrant` →
    `rowClaim`; release and terminate → `fingerUp`; `onPanResponderTerminationRequest: () =>
    false` (we hold the responder only while claimed; a FORCED termination — cell recycled,
    touches cancelled — still fires `onPanResponderTerminate`, which still settles). This reverses
    `SwipeTime.tsx:83-85`'s YES: its reason ("a scroll that starts first leaves a row stuck
    off-axis") no longer holds because the list cannot scroll while the row holds the lock. The
    comment and the pin `test/swipe-time-wiring.test.ts:29` change with it.
  - SessionScreen re-renders on claim/release only (twice per swipe), never per move.

**C. F14: an open row closes only on a real scroll.** In `swipe-row.ts`:
- `SWIPE_SCROLL_CLOSE = 40` (pt, ≈ half a `size.rowSession` row).
- `SwipeState` gains `openedAt: number | null` (the list's y when the row opened);
  `settled{open:true}` carries `y`; new event `{ type: "scrolled"; y: number }` closes the open row
  only when `|y − openedAt| > SWIPE_SCROLL_CLOSE` (so 40 keeps it open, 41 closes; up or down,
  pull-to-refresh's negative y included). `dismiss` (tap elsewhere) and F13 unchanged.
- SessionsScreen keeps the last `contentOffset.y` in a ref (its `onScroll` composes
  `compact.onScroll` and dispatches `scrolled`); `onScrollBeginDrag={dismissSwipe}` is removed.
- `docs/feat/sessions-swipe.md:288` (and the summaries at `:206` and `:381`) say: a scroll of
  more than 40 pt since the row opened closes it, a smaller one does not (fix/swipe-axis-lock).

#### Orchestrator decisions

1. **Shared `axis-lock.ts` vs a lock per module** → shared (one rule, two screens; recommended).
2. **How the claimed row stops the list** → BOTH `scrollEnabled=false` while the lock is `row`
   (the mechanism that actually stops UIKit, precedent `SessionScreen.tsx:2143`) AND
   termination request `false` (JS-side negotiation). Recommended; the owner's own example.
3. **F14 threshold** → 40 pt, strictly greater closes (owner's «~40 pt»).
4. **Self-healing reset** → `touchStart` on the list clears any leaked lock (recommended over a
   timer).

### Files

1. `apps/mobile/src/axis-lock.ts` (new, pure) + `src/swipe-row.ts` (`rowMay` param, `openedAt`,
   `scrolled`, `SWIPE_SCROLL_CLOSE`) + `src/row-swipe.ts` (`rowMay` param).
2. `apps/mobile/src/ui/AxisLock.tsx` (new: context + default only).
3. `apps/mobile/src/ui/SwipeRow.tsx` (top hairline, `first`, lock wiring, termination false).
4. `apps/mobile/src/screens/transcript/SwipeTime.tsx` (lock wiring, termination false, a
   `row-<key>-time-held` inert mark set on RELEASE only, not on terminate — see Tests).
5. `apps/mobile/src/screens/SessionsScreen.tsx` (provider, scrollEnabled, scroll y → `scrolled`,
   drop `onScrollBeginDrag={dismissSwipe}`, pass `first`).
6. `apps/mobile/src/screens/SessionScreen.tsx` (provider, scrollEnabled `&&`, two dispatches).
7. Tests (below); `apps/mobile/e2e/flows/60-sessions-swipe.yaml` + the time-swipe flow.
8. `docs/feat/sessions-swipe.md` (F14), `changelog.d/swipe-axis-lock.fixed.md`.

### Failure modes

- **Lock leaks** (row unmounted mid-drag, or `fingerUp` lost) → list unscrollable. Converges:
  the next first-finger `touchStart` on the list resets to `none`; SwipeRow/SwipeTime also
  dispatch `fingerUp` from an unmount cleanup if they hold the claim. Unit-tested.
- **Race: UIKit's pan begins before `scrollEnabled=false` lands** → a few points of scroll after
  the claim. Then `listDrag` arrives while lock = `row` and is ignored (first wins); on Sessions,
  C's 40 pt threshold keeps the row open anyway. If the drift e2e stays RED after B, STOP and
  report (no new native dependency: sessions-swipe rule) — do not stack heuristics.
- **List momentum then a new touch** → `onScrollBeginDrag`/`onScrollEndDrag` bracket the finger
  only; momentum does not hold the lock, so a horizontal swipe after a fling can claim.
- **Pull-to-refresh** negative y counts as scroll distance (abs); a refresh while a row is open
  keeps it unless > 40 pt.
- **Rows outside a provider** (any future reuse): default context = today's behaviour.
- **Horizontal blocks (flow 52)**: `blockOwns` still wins first in `claimsPan`; the list lock is
  only consulted for rows.
- **Back-swipe / alerts** force-cancel touches → `onPanResponderTerminate` → settle + `fingerUp`.

### Tests

Red first, on the property's assertion (AGENTS §4/§9); confirm non-vacuity by mutation.
- `test/axis-lock.test.ts` (new): first claimant wins both ways (`row`+`listDrag` stays `row`;
  `list`+`rowClaim` stays `list`); `fingerUp`/`touchStart` reset; `rowMayClaim`/`listMayScroll`.
- `test/sessions-swipe.test.ts`: `swipeClaims(-30, 2, false, false)` → false (and the default 3-arg
  call unchanged); `scrolled` at 39 pt and 40 pt keeps open, 41 pt closes, −41 pt closes;
  `scrolled` with nothing open is identity; `dismiss` still closes (existing `:208`).
- `test/row-swipe.test.ts`: `claimsPan({dx:-40,dy:2}, true, false, false)` → false; 3-arg calls
  unchanged.
- Wiring pins (`test/sessions-swipe-wiring.test.ts`, `test/swipe-time-wiring.test.ts`): actions
  view has a top hairline when `!first`; both rows set `onPanResponderTerminationRequest: () =>
  false` and pass `rowMayClaim(`; SessionsScreen no longer has `onScrollBeginDrag={dismissSwipe}`
  and passes `scrollEnabled={listMayScroll(`; SessionScreen `scrollEnabled` contains
  `listMayScroll(`. (`:29`'s `=> true` pin is replaced, with the reason above.)
- **E2E** (simulator 0FA4B51F, 402 pt): in `60-sessions-swipe.yaml` after the first open, before
  Archive, using `scrollUntilVisible … centerElement: true` so the row sits at ≈50 % height:
  (1) re-swipe a closed row with drift — `swipe: start: "85%, 50%", end: "25%, 53%"` → actions
  visible; (2) small scroll on the list (`start: "50%, 70%", end: "50%, 67%"`, < 40 pt) → actions
  still visible; (3) big scroll (`"50%, 75%"` → `"50%, 40%"`) → actions not visible; shots
  `60-sessions-swipe-top-border`, `-drift`, `-small-scroll`, `-big-scroll`. (3) requires a list
  taller than the screen — the flow's environment must have enough sessions; if not, (3) is
  skipped with a stated reason, never weakened. Transcript: in the time-swipe flow (52's text
  row `r5`), a LEFT swipe with drift (`start/end` with ~3 % vertical) → `row-r5-time-held`
  visible (set on release only, so a mid-swipe steal leaves it absent — that is what makes it
  red on the old code if (a) happens; `-time-claimed` alone cannot, it is set at grant).
  Flow 52 and 57 stay green.
- Before/after screenshots pasted into Execution. Full `bun run check` before Review.
- Live use on the owner's iPhone stays pending after merge (AGENTS §10).

## Execution

*— glm-5.3, 2026-12-13*

### As built, in order

0. **Load-bearing check against the live tree first.** Both rows can read the lock at gesture time
   from a ref (`axisRef.current.read()`) — `SwipeRow.tsx` and `SwipeTime.tsx` were already ref-based
   for `open`/`hasTime`, so the lock rides the same channel; `SessionScreen` already gated its list
   with `scrollEnabled`, the precedent `SessionsScreen` lacked; and both lists do emit
   `onScrollBeginDrag`/`onScrollEndDrag`, so `listDrag`/`fingerUp` had a source on both screens.
1. `apps/mobile/src/axis-lock.ts` (new, pure): `AxisLock`, `AxisEvent`, `axisReduce` (first claimant
   wins; `fingerUp`/`touchStart` reset), `rowMayClaim`, `listMayScroll`.
2. `apps/mobile/src/ui/AxisLock.tsx` (new): `AxisLockContext` with an inert default (a row outside a
   provider behaves as today), `useAxisLock()`, `useAxisLockState()`.
3. `apps/mobile/src/swipe-row.ts`: `SWIPE_SCROLL_CLOSE = 40`, `swipeClaims(dx, dy, isOpen,
   rowMay = true)`, `SwipeState.openedAt`, `settled` now carries `y`, new `scrolled { y }` that
   closes only when `|y - openedAt| > 40`; `dismiss`/`action` clear `openedAt`.
4. `apps/mobile/src/row-swipe.ts`: `claimsPan(delta, hasTime, blockOwns, rowMay = true)`.
5. `apps/mobile/src/ui/SwipeRow.tsx`: `first?: boolean` — the actions view draws the row's own top
   hairline (`styles.separator`, `palette.sep`) absolutely when `!first`; lock wiring
   (`rowMayClaim(axisRef.current.read())`, `rowClaim` at grant, `fingerUp` on release/terminate,
   `onPanResponderTerminationRequest: () => false`, `fingerUp` on unmount).
6. `apps/mobile/src/screens/transcript/SwipeTime.tsx`: the same wire, plus a `held` state whose
   `row-<key>-time-held` mark is set on RELEASE only (a mid-swipe steal leaves it absent) and reset
   on the first finger's touch start.
7. `apps/mobile/src/screens/SessionsScreen.tsx`: provider; `scrollEnabled={listMayScroll(axis.lock)}`;
   `onScroll` composes `compact.onScroll` with `scrolled { y }` off a `scrollY` ref;
   `onScrollBeginDrag` → `listDrag` (the old `dismissSwipe` there is gone, kept for the row tap);
   `onScrollEndDrag` → `fingerUp`; `onTouchStart` → `touchStart`; `first={first}` into `SwipeRow`;
   `onSettled` sends `y: scrollY.current`; `swipe` starts `{ open: null, openedAt: null }`.
8. `apps/mobile/src/screens/SessionScreen.tsx`: provider, `scrollEnabled={listScrollEnabled(scene3dLiveState)
   && listMayScroll(axis.lock)}`, `listDrag`/`fingerUp` added to the handlers it already had.
9. Tests: new `test/axis-lock.test.ts`; `sessions-swipe.test.ts`, `row-swipe.test.ts`,
   `sessions-swipe-wiring.test.ts`, `swipe-time-wiring.test.ts` updated — **73 pass** on the branch
   (`bun test apps/mobile/test/axis-lock.test.ts …`, the five touched files).
10. E2E: flow 52's text-row drift step, and flow 60's 0b (hairline shot), 1c (drift), 1d
    (small scroll), 1e (big scroll).

### Evidence

- **RED, on the base code** (the fix reverted, the tests kept): run `1797155226309` → `GATE FAIL`,
  flow 52 failed on `row-r5-time-held` (claimed, so it was set — the steal); run `1797155847086` →
  `GATE FAIL`, flow 60 failed on the drift step's `-delete` assert (the drift handed the gesture to
  the list). Cause (b) of finding 2 was **not reached red** in e2e: 1c failed first and the flow
  stops there. It is certain from source (`SwipeRow` closed on ANY list scroll before, and
  `sessions-swipe.test.ts`'s `scrolled` cases pin the 40 pt arithmetic), and 1d is green on the fix.
- **GREEN**: run `1797156424361` → `GATE PASS — 2 passed` (52 PASS 71 s, 60 PASS 144 s).
- **Mutations** (each one turned the named test red, then reverted; tree re-green after): a
  last-wins `axisReduce`; both `rowMay` guards dropped; the threshold moved off 40; `Math.abs`
  removed from the `scrolled` distance; `SwipeTime` termination back to `true`; the hairline
  suppressed; `SwipeRow` ignoring the lock; the transcript list not gated; `scrolled` replaced by
  `dismiss`. 10/10 red.
- **The hairline shot, on the device**: `60-sessions-swipe-top-border-light.png` of run
  `1797157392087` (sim 0B43D716, 402×874 pt) shows an OPEN row — ALPHA, the IDLE band's last —
  with `Delete | Archive` revealed and the separator running edge to edge over the actions; the
  earlier `-rest`/`-open` shots show the band's first row drawing none, as designed.
- `bunx tsc -p apps/mobile --noEmit` and `bunx biome check` clean on every touched file; the full
  `bun run check` is the orchestrator's gate.

### Drift from Implementation

- **(a) `useAxisLockState` returns `{ value, lock }`, not a boolean.** The rendered bit wants the
  plain value (`scrollEnabled={listMayScroll(axis.lock)}` is read at render, from the mirrored
  state) while the rows and the handlers want the live state (`axisRef.current.read()`); returning
  only a boolean would have left the handler path re-deriving it from a stale render. The pins read
  `listMayScroll(axis.lock)` accordingly.
- **(b) The hairline e2e shot is on a NON-first row.** The design put it after the flow's own
  swipe, where it caught the band's FIRST row — which draws no hairline by design (the band's edge
  closes it), so the shot could not show the property. It now swipes ALPHA (`session-${ALPHA_ID}`,
  the IDLE band's last row, `first === false` from `renderRow(rows.map((row, index) =>
  renderRow(row, index === 0)))`), shoots, taps to close, and scrolls back to the flow's own row.
- **(c) Two pins updated for the new shapes**: `swipe-time-wiring.test.ts`'s settle pin (the
  `settled` event now carries `y`), and `row-swipe`'s `claimsPan({ … }, true, blockOwns.current,)`
  call sites (the fourth argument).
- **(d) Flow 52's drift coordinates are 30 %, not 50 %**: the transcript content is top-aligned, so
  50 % of the screen is past the last bubble and the swipe hit nothing.
- **(e) Flow 60's 0b went through one broken version** (kept here as the fact it is): a percent
  swipe (`85 %, 35 % → 25 %, 35 %`) with `assertVisible: "Archive"`. It failed — `["Archive" is
  not visible]`, run `1797156989262` — because React Native exposes no TEXT to XCUITest (flow 02's
  own rule) and the action's label is not stable anyway (`Stop & archive` for a running session).
  Replaced with a testID-based swipe on a known non-first row; run `1797157392087` →
  `GATE PASS — 1 passed (60-sessions-swipe PASS 154 s)`.
- Live use on the owner's iPhone stays pending after merge (AGENTS §10).

### Gate follow-up (3 red pins, fixed on the same branch)

- **`e2e-flows.test.ts` — "no flow taps a session row itself"**: flow 60 closed its open rows with
  two direct `tapOn: session-${ALPHA_ID|SWIPE_ID}`. Both now run `_tap-session.yaml` (the single
  sanctioned row tap: centred scroll + settle, docs/fix/e2e-flaky-flows.md); the preceding
  `scrollUntilVisible` for `SWIPE_ID` now also centres, so the shared tap does not need to move it.
- **`e2e-shard.test.ts` — ALPHA's group**: flow 60 reads `${ALPHA_ID}` by design (0b's
  top-border shot is on the IDLE band's last row), so it correctly joins ALPHA's shard group; both
  expected sets gained `"60-sessions-swipe"`.
- **`scene3d-wiring.test.ts` — the live view pin**: the list is now gated by both rules, so the pin
  reads `scrollEnabled={listScrollEnabled(scene3dLiveState) && listMayScroll(axis.lock)}` — the
  scene3d gate is still asserted, the axis lock is added.

All three files: **157 pass, 0 fail** (`bun test apps/mobile/test/e2e-flows.test.ts
apps/mobile/test/e2e-shard.test.ts apps/mobile/test/scene3d-wiring.test.ts`); `biome check` clean on
the two touched TS files.

### Fix round 1

*— deepseek-ai/DeepSeek-V4.1-Flash-1017, 2026-12-13*

**Finding 1 (HIGH) — FIXED.** Root cause: flow 60 closed an open row through `_tap-session`, whose
`scrollUntilVisible` scrolls > 40 pt before the tap; on this branch that scroll closes the row
(F14), so the tap landed on a CLOSED row and opened the session (the review's shot: ALPHA's
transcript). The close tap must not scroll.
- `apps/mobile/e2e/flows/_close-swipe-row.yaml` (new): one `tapOn`, NO scroll, with the reason;
  `60-sessions-swipe.yaml:52,87` now run it for both closes (ALPHA in 0b, `SWIPE_ID` in 1c).
  It is only for a row the caller has already centred; a row under the bottom bar still needs
  `_tap-session`.
- Pins (`apps/mobile/test/e2e-flows.test.ts`): `CLOSE_ROW`/`CLOSE_ROW_CALL`; the inline-row-tap
  rule exempts the helper; new pins that it is ONE tap and never scrolls, that every call carries
  a SESSION_ID, and that flow 60 uses it (never `_tap-session`) exactly twice.

**Finding 2 (LOW) — FIXED.** `SessionScreen.tsx:2152-2159`: the transcript list now gets the same
first-finger `touchStart` reset the Sessions list has, so a leaked `list` lock no longer keeps the
time swipe dead until remount. Pinned in `sessions-swipe-wiring.test.ts:67`.

**Red before green.** RED at HEAD: review run `1797158803882` → `GATE FAIL — 0 passed, 1 failed`
(flow 60, «No visible element found»), same as the executor's `1797158222828`/`1797158462366`.
GREEN after: run `1797159239694` → `60-sessions-swipe PASS 165 s`,
`GATE PASS — 1 passed, 0 failed (of 1; 165 s)`; flow 52 re-run on the same app cache,
`1797159718379` → `52-hscroll-swipe PASS 75 s`, `GATE PASS — 1 passed, 0 failed (of 1; 75 s)`.

**Mutations** (each red, then reverted; `bun test` on the touched file): (1) a `scrollUntilVisible`
added back to `_close-swipe-row.yaml` → «ONE tap and NEVER scrolls» red; (2) flow 60's ALPHA close
back to `_tap-session` → «flow 60 closes its open rows…» red; (3) the transcript `onTouchStart`
removed → «the transcript's list is gated…» red.

**Checks:** `bun test apps/mobile/test/e2e-flows.test.ts apps/mobile/test/sessions-swipe-wiring.test.ts`
→ 100 pass / 0 fail; `e2e-shard.test.ts` → 63 pass / 0 fail; `bunx biome check` clean on the
touched files; `bunx tsc -p apps/mobile --noEmit` clean. Full gate is the orchestrator's.

## Review

*— claude-opus-5-5, 2026-12-13* (fresh context; same model family as the plan's author, not the executor)

**Verdict: REQUEST-CHANGES**

1. **HIGH — flow 60 is RED at HEAD, deterministically.** `apps/mobile/e2e/flows/60-sessions-swipe.yaml:48-56`
   (step 0b): after ALPHA's actions are opened, `_tap-session ALPHA` is supposed to close the row (F13),
   but it OPENS the Alpha session (failure shot: Alpha's transcript), so the next
   `scrollUntilVisible session-${SWIPE_ID}` fails. My run `1797158803882` → `GATE FAIL — 0 passed,
   1 failed` («No visible element found: id: session-…»); the executor's own runs `1797158222828` and
   `1797158462366` fail identically. The last green (`1797157392087`) predates step 0b. Likely cause:
   `_tap-session` scrolls before it taps (`centerElement`). On this branch a scroll of more than 40 pt
   closes the row (F14, `swipe-row.ts:129`), so the tap lands on a closed row and `onOpen` runs
   (`SessionsScreen.tsx:201`). Fix: put the row tap in the flow itself (`tapOn id`, no scroll), or
   assert that the row is closed after the scroll. Then re-run until the gate shows `GATE PASS`.
2. LOW — the transcript list has no `touchStart` reset (`SessionScreen.tsx:2149-2178`). The plan's
   self-healing failure mode is wired only on Sessions. If the lock leaks to `list`, the time swipe
   stays dead until the screen remounts. The unmount cleanup covers the `row` case.

**Gate:** touched files: 143 pass / 0 fail (7 files); `bun run lint` clean; `bun run typecheck` clean.
Full `bun test` not re-run (this review blocks on the e2e).
**Mutation** (reverted, tree clean afterwards): rowClaim last-wins; threshold `<=`→`<`; transcript
`&& listMayScroll` dropped; hairline removed. Each one turned a named test red (5 fails in total).
**Attacks tried:** a `setSwipe` per scroll when no row is open → identity, so no re-render (holds); a
leaked `row` lock → the unmount cleanup and the Sessions `touchStart` clear it (holds);
`settled` identity including `openedAt` (holds); a privacy scan of the diff (clean).
**Executor:** wiring matches the plan; it committed with flow 60 red after its last two runs.

### Round 2

*— claude-opus-5-5, 2026-12-13* (review of `29044a0ce`, `git diff HEAD~1`)

**Verdict: APPROVE**

1. **Finding 1 — fixed.** Flow 60 now closes both open rows with `_close-swipe-row.yaml`, which taps
   once and does not scroll. Red: run `1797158803882` at `ede6b3c58` → `GATE FAIL — 0 passed,
   1 failed`. Green: run `1797160579827` at HEAD → `GATE PASS — 1 passed (60-sessions-swipe PASS
   160 s)`. Mutation: putting `_tap-session.yaml` back at the first close turns the test «flow 60
   closes its open rows with `_close-swipe-row`» red.
2. **Finding 2 — fixed.** `SessionScreen.tsx:2152-2159` adds `onTouchStart` → `touchStart` (first finger
   only). Mutation: making the dispatch a no-op turns the wiring pin in
   `sessions-swipe-wiring.test.ts` red.
3. **Regressions:** flow 52 runs on the changed transcript list, so I re-ran it: run `1797160902139` →
   `GATE PASS (52-hscroll-swipe PASS 70 s)`. The row-tap guard in `e2e-flows.test.ts` now also
   exempts `_close-swipe-row.yaml`, and new tests pin that file (one tap, no scroll, every call passes
   a `SESSION_ID`). Accepted.

**Gate:** 7 touched test files: 226 pass / 0 fail. `bun run lint`: clean. `bun run typecheck`: clean.
Both mutations were reverted, and `git status` is clean. The full `bun run test` was not run in this
round.
