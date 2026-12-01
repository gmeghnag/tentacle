# fix/mobile-hscroll-vs-time-swipe — a pan inside a sideways-scrolling block scrolls the block

> **Status:** implementation (**APPROVED**: the owner delegated the details)
> **Branch:** `fix/mobile-hscroll-vs-time-swipe`
> **Size:** S · **Blast:** contained · **Suited:** Sonnet, standard review
> **Changelog:** `changelog.d/mobile-hscroll-vs-time-swipe.fixed.md`

## Context

*— claude-sonnet-5-5, 2026-12-01*

Owner bug (01/12, iPhone screenshot; seen before on a markdown table): a
horizontal swipe that starts inside a sideways-scrolling block (a file preview
such as `Read MEMORY.md`, a code block, a table) moves the whole row and reveals
its arrival time, when it should scroll the block. The block must own the pan.
The row may take it only when the block cannot scroll further left-swipe-wise
(it is at its right edge, or its content fits), or when the pan starts outside
any block. It goes into the next iOS build.

**Repro** (static half, 2026-12-01; from `apps/mobile`). The rule has no input
that could say "a block is under the finger":

```
$ bun -e 'import {claimsPan} from "./src/row-swipe.ts"; console.log(claimsPan.length, claimsPan({dx:-40,dy:2}, true))'
2 true
```

The device half has **not** been reproduced yet: that is Step 0 below.

## Implementation

*— claude-sonnet-5-5, 2026-12-01*

Paths are under `apps/mobile/` unless they start with `RN/`
(`node_modules/react-native/`, 0.88.0).

### Load-bearing assumption

On iOS, a horizontal `ScrollView` can be stopped from scrolling by a **JS
responder among its ancestors**. If the row never claims the pan, the block gets
it.

- When the responder changes, Fabric calls `setIsJSResponder` on the responder's
  view (`RN/Libraries/Renderer/implementations/ReactFabric-prod.js:11688-11705`),
  and the view stores it
  (`RN/React/Fabric/Mounting/ComponentViews/View/RCTViewComponentView.mm:728-731`).
- The scroll view walks its **superviews** and, if any is the JS responder,
  answers NO to `touchesShouldCancelInContentView`
  (`RN/React/Fabric/Mounting/ComponentViews/ScrollView/RCTScrollViewComponentView.mm:573-589`,
  `:738-743`).
- `SwipeTime`'s `Animated.View` carries the pan handlers and is an ancestor of
  every block in the row (`src/screens/transcript/SwipeTime.tsx:93-98`,
  `src/screens/transcript/TranscriptCell.tsx:66-94`).
- It claims from `claimsPan(delta, hasTime)` alone (`SwipeTime.tsx:66-67`,
  `src/row-swipe.ts:34-42`).

**What source reading does not prove:** two other JS responders are also
ancestors of blocks. `CopyPress` is a `Pressable` around a message's `Markdown`
(`src/screens/transcript/TranscriptRow.tsx:198-229`, `:473`, `:499-500`).
`FileBody`'s own `Pressable` wraps its scroller (`src/ui/FileBody.tsx:50-67`).
A `Pressable` becomes responder at touch start, so by the walk above it could
block the scroll even after the row declines. Whether UIKit asks that question
for a swipe depends on timing, so **Step 0 measures it**.

### Preconditions

- Touch events are separate from the responder system. `onTouchStart` bubbles
  from child to ancestor, and a parent's `onTouchStartCapture` runs before any
  child's `onTouchStart`. Both arrive before the first move that `claimsPan`
  judges. Neither prop grants a responder.
- `ScrollView` forwards `onTouchStart` through its own handler
  (`RN/Libraries/Components/ScrollView/ScrollView.js:1886`). Keep passing it as
  a prop.
- Native `onScroll` is throttled, but the next event is forced at drag begin,
  drag end and the momentum edges (`RCTScrollViewComponentView.mm:752`,
  `:786-800`, `:870-881`).
- Cell scrollers: `src/ui/CodeBlock.tsx:83`, `src/ui/OutputBlock.tsx:37`,
  `src/ui/FileBody.tsx:67`, `src/screens/transcript/DiffView.tsx:79`,
  the table at `src/screens/transcript/Markdown.tsx:140-146`, and the pager at
  `src/screens/transcript/MediaViewer.tsx:109-110` (a modal, but in the row's
  React tree: `TranscriptRow.tsx:374`). `src/screens/compose/ComposeBar.tsx:136`
  is not in a cell.
- A tool step's body sits outside the step header's `Pressable`
  (`src/ui/StepNode.tsx:607-610`).
- `SwipeTime.tsx:9-27` states the guarantees to keep. They are pinned by
  `test/swipe-time-wiring.test.ts:18-64`.

### Step 0 — reproduce on the simulator, before the fix

1. Add only the observables: the mock prompt, the two markers, the table testID
   and the flow (see Design and Tests). Do not change the claim rule.
2. Run `scripts/e2e-gate.sh <udid> --only 52-hscroll-swipe`. It must fail
   because the row's claim marker appears after a swipe inside a block. A
   failure on a missing id does not count. Paste the output into Execution.
3. Temporarily make `claimsPan` return `false` and run the flow again. Both
   blocks must get their `-scrolled` marker, inside an assistant message (under
   `CopyPress`). Then revert. Also try a slow drag by hand (hold about 0.3 s,
   then drag) on the table and on an open `Read` file body, and record both.
4. If a block does **not** scroll in item 3, a `Pressable` ancestor is blocking
   it. Apply the fallback and record it as drift. The responder must be a
   **descendant** of the scroller:
   - `FileBody`: the outer element becomes a `View`. The header, the lines
     (inside the `ScrollView`) and the "more" line each get a `Pressable` with
     the same `onShowAll`. `diff-<callId>` and one accessibility label stay.
   - `CopyPress`: it provides its long-press, press-out and delay through a
     context, and a block wraps its scroller content in a `Pressable` with them.
   If neither makes it scroll, **STOP and amend this plan**.

### Design

**Pure rule** (`src/row-swipe.ts`):

- `canScrollOn({ offset, viewport, content }): boolean` is true when
  `viewport > 0 && offset + viewport < content - 1`. A leftward finger moves
  toward the content's end. One point of slack absorbs fractional layout.
  Unmeasured or fitting content gives false. A negative offset (left bounce)
  with overflow gives true.
- `claimsPan(delta, hasTime, blockOwns)` returns false when `blockOwns`. The
  third argument is **required**, so no caller can forget it. The slop, ratio and
  direction rules do not change.

**Report channel:**

- New `src/ui/HScrollBlock.tsx` exports a context
  `(owns: boolean) => void`, with a no-op default (so `WorkflowEditReview`'s
  `DiffView` and other uses outside a row are unaffected). It also exports
  `HScrollBlock`, a horizontal `ScrollView` that takes the normal
  `ScrollViewProps`.
- `HScrollBlock` keeps `{offset, viewport, content}` in a ref. It updates the
  ref from `onLayout`, `onContentSizeChange`, `onScroll`, `onScrollEndDrag` and
  `onMomentumScrollEnd`, with `scrollEventThrottle={16}`. On `onTouchStart` it
  reports `canScrollOn(ref)`. It calls the caller's own handlers too, so the
  fades in `CodeBlock` and `OutputBlock` and the pager's page count keep working.
- `SwipeTime` keeps a `blockOwns` ref. `onTouchStartCapture` on the
  `Animated.View` sets it to false. The provider's stable callback does
  `ref ||= owns`, so with nested blocks any one that can still move wins. The
  responder passes the ref to `claimsPan`.
- The edge is judged **at touch start**. A pan that scrolls a block to its end
  does not hand over to the row mid-gesture. The next swipe reveals the time.
- No block changes its `bounces`. At the edge the row claims, as it does today.
- All six cell scrollers use `HScrollBlock`.
- Add to `SwipeTime.tsx`'s header: a block that can still scroll left owns the
  pan; the report uses touch events, so the responder stays move-only.

**Observables** (RN exposes no text to Maestro, and the row springs back on
release, so "the time showed" needs a mark that outlives the gesture):

- `SwipeTime`: `onPanResponderGrant` sets state that renders a 1×1, absolute,
  `pointerEvents="none"`, accessible `View` with testID
  `row-<row.key>-time-claimed`. The next `onTouchStartCapture` clears it.
- `HScrollBlock`: when it has a `testID` and its offset is above 1, it renders a
  sibling mark of the same shape, `<testID>-scrolled`. Re-render only when that
  boolean flips. An absolute mark takes no layout space. Without a testID the
  component returns the bare `ScrollView`.
- The table gets `testID={`table-${id}`}`. The code block's scroller gets
  `code-<index>-scroll`.
- These are inert in production. There is no test-only branch. If XCUITest does
  not expose a mark under an accessible ancestor, move it or set `accessible` on
  it, and record that. Do not drop the assertion.

### Files

1. `src/row-swipe.ts` — `canScrollOn`, the `claimsPan` argument, the header.
2. `src/ui/HScrollBlock.tsx` — new.
3. `src/screens/transcript/SwipeTime.tsx` — provider, capture reset, mark,
   header. `row` is already a prop (`:38`); destructure it.
4. `src/ui/CodeBlock.tsx`, `src/ui/OutputBlock.tsx`, `src/ui/FileBody.tsx`,
   `src/screens/transcript/DiffView.tsx`,
   `src/screens/transcript/Markdown.tsx`,
   `src/screens/transcript/MediaViewer.tsx` — use `HScrollBlock`.
5. `e2e/mock-model.ts` — prompt `HSCROLL52`: a plain sentence paragraph, a table
   much wider than the phone and a fenced block with one very long line. Keep it
   short enough for all three to be on screen.
6. `e2e/flows/52-hscroll-swipe.yaml` — new. `e2e/run.ts` — add it to `FLOWS`
   (near `32-chart-interact`) with its own session id var `HSCROLL_ID`, seeded
   the same way as the other per-flow sessions. Add a row to `e2e/README.md`.
   Touch `e2e/shard.ts` only if a seed test asks for it.
7. `test/row-swipe.test.ts`, `test/swipe-time-wiring.test.ts`.
8. `changelog.d/mobile-hscroll-vs-time-swipe.fixed.md`: "- **Swiping a wide code
   block or table scrolls it.** On the phone, a sideways swipe inside a
   scrollable block no longer reveals the message's time instead; the time still
   shows from plain text, or once the block is at its right end."
9. Step 0's fallback files, only if it triggers.

No protocol, daemon, persistence or dependency change.

### Failure modes

| Case | How it converges |
|---|---|
| Not measured yet (viewport or content 0) | The block does not own; the row behaves as today. Layout reports on mount. |
| Content fits | The block never owns, so there is no dead zone. |
| Streaming grows the content, or the device rotates | `onContentSizeChange` and `onLayout` update the ref for the next touch. |
| Recycled or hidden cell | The metrics live in the block instance and the flag resets at each touch, so nothing stale carries over. |
| Touch outside after a touch inside | The capture reset clears the flag. |
| A second finger lands outside while the first is in a block | The reset must apply only to a first finger (`nativeEvent.touches.length <= 1`). |
| Swipe during momentum | The last throttled offset is used. An error only matters within a few points of the edge, and the next swipe is correct. |
| At the right edge, the native bounce races the row's claim | The row usually wins, as it does today. If UIKit wins, the block bounces and no time shows. This is harmless; the flow does not assert it. |
| Rightward back-swipe, vertical scroll | `claimsPan`'s refusals are unchanged. |
| Termination, release | Unchanged: the termination request returns true and both paths settle. |
| A horizontal scroller added to a cell later | The source test fails on any bare `horizontal` outside its allowlist. |
| A non-`ScrollView` sideways gesture in a row (chart scrub, WebView) | Out of scope and unchanged. See Notes. |

### Tests

Show each one red before the fix (on the assertion, not on an import or type
error). A stub `canScrollOn` that returns false is enough for that.

- `test/row-swipe.test.ts`:
  - `canScrollOn`: at the start with overflow → true; mid-way → true; at the
    exact end and within 1 pt → false; past the end → false; fits → false;
    viewport 0 and content 0 → false; negative offset with overflow → true.
  - `claimsPan(leftPan, true, true)` is false (the red one). With
    `blockOwns=false` all the existing cases keep their results. Rightward and
    vertical stay false either way.
- `test/swipe-time-wiring.test.ts` (source pins, the existing pattern):
  - `claimsPan` receives the ref; `onTouchStartCapture` resets it; the provider
    wraps the children; `onStartShouldSetPanResponder` is still absent.
  - Scan `src/**/*.tsx`: the JSX attribute `horizontal` on a `<ScrollView` or
    `<FlatList` appears only in `HScrollBlock.tsx` and `ComposeBar.tsx`.
  - `HScrollBlock` reports `canScrollOn(` from `onTouchStart`.
  - Mutations that must turn a test red: remove the capture reset; revert one
    block to a bare `ScrollView`; ignore `blockOwns`.
- Maestro `52-hscroll-swipe.yaml`: `_pair`, open its session, send `HSCROLL52`,
  wait for `turn-idle`, hide the keyboard. Then:
  1. Swipe LEFT starting on the table (one swipe, less than its overflow):
     `table-…-scrolled` becomes visible and `row-r2-time-claimed` is not.
  2. The same on the code block.
  3. Swipe LEFT starting on plain text (use the user row `row-r1`):
     `row-r1-time-claimed` is visible, and a screenshot is saved.

  Read the real ids from the first run. Swipe with explicit start and end points
  inside the block if `from: id` is unreliable. The "at the edge the row takes
  it" rule is proved by the unit tests, not by the flow.
- Gate: `bun run check`; flow 52 green; flows 06, 24, 29 and 41-file-view-shots
  still green (long-press copy and the blocks' look).

### Notes / debt

- `testID`-less blocks (`DiffView`, `FileBody`, `OutputBlock` without an id)
  render no mark.
- Chart scrubbing and WebViews do not report. Open a separate item if the owner
  sees the same conflict there.
- Unverified until a real device: how the swipe feels at the edge. Check it on
  the next iOS build with a long `Read` preview.

### Orchestrator decisions

The owner delegated these. The first option in each is the one picked.

1. **When the edge is judged:** at touch start. (Not picked: handing the same
   gesture to the row when the block reaches its end.)
2. **Observing the flow:** inert on-screen marks. (Not picked: screenshots only,
   which cannot fail a flow.)
3. **One wrapper component** with a source guard. (Not picked: a hook wired by
   hand into each scroller.)
4. **`Pressable` ancestors:** change them only if Step 0 shows they block.

None of these touches an AGENTS §7 trust rule, so there are no owner questions.
**APPROVED.**

## Execution

*— claude-sonnet-5-5, 2026-12-01*

**Load-bearing check:** held. Static repro `claimsPan.length` = 2, `true`; the RN 0.88.0 lines cited (`ReactFabric-prod.js:11689-11702`, `RCTViewComponentView.mm:728-731`, `RCTScrollViewComponentView.mm:573-589`, `:738-743`) are as described.

**Step 0 (simulator, iOS 26).**
1. Observables only (marks, `HSCROLL52`, flow 52), old rule: `GATE FAIL — 0 passed, 1 failed` (run 1796145484480), `Assertion is false: id: row-r5-time-claimed is not visible` — the row took the pan inside the table.
2. `claimsPan` forced to `false`: `GATE FAIL` (run 1796145587785), `Assertion is false: id: table-mdb1-scrolled is visible`; screenshot: the table did not move. So a `Pressable` ancestor (`CopyPress`) blocked the native scroll — plan item 4 triggered.

**Drift (fallback applied, as the plan allows).** `CopyPress` is now a `View` (same `row-<key>-copy` testID, a11y action) that provides its long-press through `HScrollPress`. `HScrollBlock` wraps its scroller content in a `Pressable` with it; `PressArea` does the same for `Markdown` paragraphs/headings, so long-press copy still works on text. Not covered: the 10 pt gaps between blocks, list bullets, inline code chips outside a paragraph's `Text` do not long-press. `FileBody`'s outer `Pressable` became a `View` with three `Pressable {...tap}` (header, lines inside the scroller, "more" line). `MediaViewer` resets `HScrollPress` to null (a pager must not be wrapped). Tests adapted: `message-copy-render` reads the long-press from the provider value (`pressOf`); new `test/hooks-shim.ts` (inert dispatcher) so the walker tests can render `PressArea`; three source pins (`code-block`, `output-block-render`, `file-body-render`) follow the renamed props.

**As built.** `row-swipe.ts` (`canScrollOn`, `claimsPan(…, blockOwns)`), new `ui/HScrollBlock.tsx` (context, `HScrollBlock`, `PressArea`), `SwipeTime.tsx` (ref, provider, first-finger capture reset, `-time-claimed` mark), the six scrollers use `HScrollBlock`, `e2e/mock-model.ts` `HSCROLL52`, `e2e/flows/52-hscroll-swipe.yaml`, `e2e/run.ts` (FLOWS + `HSCROLL_ID`), README row, changelog fragment. Flow ids read from the first run: the swiped assistant row is `r5`, the user row `r4`.

**Red → green.** Unit/source tests: 10 new tests red on their assertions against a stub `canScrollOn`/old wiring, then green. E2E: red runs above; green `GATE PASS — 1 passed, 0 failed` (flow 52, run 1796146271038). Regression flows `06-session-open, 24-ui-shots, 29-tool-rows, 41-file-view-shots`: `GATE PASS — 4 passed, 0 failed` (run 1796146563729).

**Mutations (each turned a test red, then reverted):** remove the capture reset → `a new FIRST finger resets the report` fails; revert the table to a bare `ScrollView` → `every sideways scroller is HScrollBlock` fails; ignore `blockOwns` → `claimsPan: a pan a block owns is never the row's` fails.

**Checks run:** `bun test apps/mobile/test` 6315 pass / 0 fail; `tsc -p apps/mobile` clean; `biome check apps/mobile` clean. Full gate left to the orchestrator.

**Unverified:** the feel at the right edge on a real device (see Notes); long-press copy on a real finger (only unit-tested; flow 06/24 do not long-press).

## Review

*— <model-id>, <YYYY-MM-DD>*

## Review

*— <model-id>, <YYYY-MM-DD>*

## Review

**Verdict: APPROVE.** No HIGH/MEDIUM findings.

- Gate subset: 83 pass / 0 fail (6 touched files); `bun run lint` clean; `bun run typecheck` clean.
- E2E: `scripts/e2e-gate.sh <udid> --only 52-hscroll-swipe` → `GATE PASS — 1 passed, 0 failed`. The seed log printed an `RpcError: connection closed` at close, but the flow passed.
- Mutation: dropping `blockOwns` from `claimsPan` makes 1 test fail (31 pass / 1 fail). Reverted; tree clean.
- Attacks: nested blocks (`||=` makes any block that can scroll win); second finger (the reset only runs for a first touch); the `Pressable` ancestor of a scroller (replaced by a context and `PressArea`). All hold.
- Not verified: red-on-main for the e2e flow (not re-run); `PressArea` wraps paragraphs only, so a long-press on a heading no longer copies (low).

*— claude-opus-5-5, 2026-12-01*
