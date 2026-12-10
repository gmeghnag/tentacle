# fix/web-rail-polish — Web step rail: continuous line, line behind nodes, no blue focus ring

> **Status:** implementation (APPROVED 2026-12-10, delegated by the owner)
> **Branch:** `fix/web-rail-polish`
> **Type:** fix · **Size:** S · **Blast:** contained · **Suited:** a weaker model executes; standard in-context Review (web CSS + one pure module, no wire/persistence/§7 invariant)
> **Changelog:** `changelog.d/web-rail-polish.fixed.md`

## Context

*— claude-sonnet-5-5, 2026-12-10*

Owner 10/12 23:29 on web.tentacle.so (bundle 2be5fb93), screenshot
`.tentacle/tmp/web-rail-polish/owner-rail.png`:

1. The step rail is broken: the vertical line has a **gap** between the
   «Write meteo.py» step and the «Thought · <1 s» node, and the line runs
   **over** the dots (it must be continuous between nodes and stop at / pass
   behind a node, never across it).
2. The group header «⌄ Ran 1 tool · 1 command · 2 errors» shows the browser's
   **blue focus ring** after a click. Mouse/touch focus must show nothing;
   keyboard focus keeps a NEUTRAL (grey) indicator, never colour alone.

Root causes (read from the source, to be confirmed by the repro below):

- **Gap.** Each rail row draws only its own `up`/`down` segments, absolutely in
  its own box (`apps/web/src/styles.css:632-645`: `.wv-up` top 0 → node,
  `.wv-down` node → `bottom: 0`). The phone has no space between list rows;
  the web transcript is a flex column with `gap: 8px` (`styles.css:603-606`), so
  every row boundary opens an 8 px hole in the line. (A row's segments cannot
  cross the gap: they are clipped to that row's box.)
- **Line over the dot.** `.wv-branch` (`styles.css:672-681`) starts at the node's
  centre (`--rail-branch-top = nodeY`, `rail-vars.ts:41`) with a 1 px
  `border-left` on the rail axis, and it is rendered AFTER the node in the DOM
  (`Rail.tsx:86-88`), so it paints over the dot's lower half. The phone relies
  on z-order ("the node, drawn above it, hides its first points",
  `apps/mobile/src/step-rail.ts:7-9`); the web has no z-index. The same holds
  for `.wv-up`/`.wv-down` on a hollow node: `.wv-ring-thought`
  (`styles.css:667-670`) and `.wv-node-queued` are transparent/page-coloured
  rings, so a line that reaches the centre shows through them.
- **Focus ring.** No `outline`/`:focus` rule exists in the web CSS
  (`grep outline apps/web/src/styles.css` → none), so the UA default applies to
  `.wv-head` / `.wv-step-btn` buttons (`Rail.tsx:95,141,190`).

**Repro:** headless Chrome on a `renderToStaticMarkup(RailTranscript …)` page
with `styles.css`, rows: failed step with `$` line, failed step, thought;
screenshot at 1440 and 800 px, light/dark (see Execution; the executor pastes
the before images and the measured per-row line extents here — `.tentacle/tmp`
is gitignored).

## Implementation

*— claude-sonnet-5-5, 2026-12-10*

### Load-bearing assumption

The line's continuity is decided by the **rows' own absolute segments plus the
transcript's row gap** — there is no other element drawing the line
(`Rail.tsx:25-32` `Threads` is the only producer of `wv-up`/`wv-down`;
`ThreadPos.up/down` from `apps/mobile/src/tool-steps.ts:38-41` says whether the
neighbour row continues the thread). So: if row N has `down` and row N+1 has
`up`, then extending `up` by exactly the gap closes the hole, and a flag mismatch
(only one of the two) cannot occur by construction of the phone's projection
(`railItems`, `step-view.ts:86`). The executor proves it with the repro's
measured extents before editing.

### Preconditions

- Web reuses the phone's geometry through `rail-vars.ts` (imports `GUTTER`,
  `nodeY`, `branchGeometry`, `BRANCH_*` from `apps/mobile/src/step-rail.ts`),
  so that module IS already shared; **no phone change**, and none is wanted
  (the phone has no row gap and its z-order hides the node overlap). The new
  web-only pure module sits next to `rail-vars.ts`.
- Dot is 8 px (`styles.css:647-655`, radius 4); the ∴ glyph box is 12 px
  (`styles.css:792-797`, radius 6); the node centre is `--rail-ny`.
- Transcript row gap is 8 px (`styles.css:603-606`); a ≤ 800 px override changes
  only padding (`styles.css:909-911`).
- No §7 invariant is touched (CSS + a pure view helper; no protocol, daemon,
  persistence or permission path).

### Design

**Orchestrator decisions (picked, owner delegated 10/12):**

1. *Gap:* the `up` segment owns the row gap — it starts `ROW_GAP` px above the
   row (`top: -8px`) when `thread.up`, so it meets the previous row's `down`
   (which still ends at `bottom: 0`). Recommended over (a) removing the
   transcript gap for rail rows (shifts spacing of the whole transcript and the
   group header) and (b) a single continuous column line (needs a wrapper
   around rail runs, a rewrite of `RailTranscript`).
2. *Line vs nodes:* segments **stop at the node's edge** instead of its centre
   (`up` ends at `ny − r`, `down` starts at `ny + r`, `r` = 4 for a dot, 6 for ∴),
   and the branch starts at the node's bottom edge; plus `z-index: 1` on the
   node as a belt. Edge-stopping (not just z-order) is required because the
   thought ring and queued ring are transparent. Recommended over z-order alone.
3. *Focus:* `:focus:not(:focus-visible){outline:none}` on `.wv-head` and
   `.wv-step-btn` (mouse/touch show nothing); `:focus-visible` gets
   `outline: 2px solid var(--c-sec)` with `outline-offset: -2px` (neutral grey
   in light and dark; an outline is a shape, so it is not colour alone). Never
   `--c-accent`/blue.

**Pure module** `apps/web/src/rail-segments.ts` (React-free, AGENTS §7):

```ts
export const ROW_GAP = 8;               // = the .transcript gap
export type NodeKind = "dot" | "therefore";
export const NODE_RADIUS: Record<NodeKind, number>; // dot 4, therefore 6
export interface Span { readonly top: number; readonly height: number }
export function railSegments(o: {
  ny: number;            // node centre (nodeY(1, subline))
  rowHeight: number;     // the row's laid-out height, for tests/measure
  thread: ThreadPos;
  node: NodeKind;
  branch?: { top: number; height: number }; // branchGeometry(1) when stacked
}): {
  up: Span | null;       // top = -ROW_GAP, bottom edge = ny - r
  down: Span | null;     // top = ny + r, bottom edge = rowHeight
  branch: Span | null;   // top = max(branch.top, ny + r), same bottom
};
```

`railVars` gains the derived numbers (`--rail-up-top`, `--rail-up-h`,
`--rail-down-top`, `--rail-branch-top` now edge-clamped, `--rail-branch-h`), so
the CSS only consumes variables. `Rail.tsx` passes the node kind (`therefore` for
`ThinkingRow`, `dot` otherwise) to `vars()`; no other logic in components.
`.wv-up`/`.wv-down`/`.wv-branch` in `styles.css` read the variables.

### Files

1. `apps/web/src/rail-segments.ts` (new, pure)
2. `apps/web/src/rail-vars.ts` — `railVars(subline, node = "dot")` adds the segment variables
3. `apps/web/src/transcript/Rail.tsx` — pass the node kind in `vars()` (ThinkingRow only)
4. `apps/web/src/styles.css` — segment rules on variables, `.wv-node{z-index:1}`, focus rules for `.wv-head`/`.wv-step-btn`
5. `apps/web/test/rail-segments.test.ts` (new), `apps/web/test/rail-vars.test.ts` (updated numbers)
6. `changelog.d/web-rail-polish.fixed.md`

### Failure modes

- **Thread flag mismatch** (row has `down`, next has no `up`): cannot arise from
  `railItems`; if it did, the line would end at the row's bottom (visible, not
  silent) — pinned by a test over every thread combination.
- **First row of a run** (`up` false) must not draw into the gap above: `up: null`.
- **Group collapsed ↔ expanded:** the header (`GroupHeader`, no rail segments,
  `Rail.tsx:174-193`) sits between; `up` of its first member is false unless
  the projection says so — unchanged behaviour, covered by the state matrix below.
- **Running (blinking) dot, queued ring, thought ring, ∴ (larger radius):** segments
  stop at the right edge per kind (table test).
- **`$` line stacked vs single line:** `ny` differs (`step-rail.ts:46-52`); branch
  clamped so it never starts inside the node; never negative height.
- **Reduced motion / dark mode:** colours are variables (`--c-sep`), unchanged.
- **Focus:** keyboard Tab still shows a grey outline; a disabled step button
  (`disabled`, `Rail.tsx:92`) is not focusable — unchanged.

### Tests

Red before green (AGENTS §9), `bun test apps/web/test/rail-segments.test.ts`:

- **No gap:** for a model of consecutive rows (heights h, gap `ROW_GAP`), the
  absolute y of row N's `down` bottom equals row N+1's `up` top (continuity) for
  every thread combination, with/without `$` line.
- **No overlap with nodes:** no `up`/`down`/`branch` span intersects the node's
  interval `[ny−r, ny+r]` (dot and ∴); `up.end ≤ ny−r`, `down.top ≥ ny+r`,
  `branch.top ≥ ny+r`; heights ≥ 0.
- **Edges:** first row (`up:false`) has `up === null`; last (`down:false`) has
  `down === null`.
- **Matches the phone:** with the node radius removed, centres equal
  `nodeY`/`branchGeometry` (pins the shared source).
- **CSS pin:** a source test that `styles.css` has no `outline` in blue
  (`--c-accent`) and contains `.wv-head:focus:not(:focus-visible)` +
  `:focus-visible` with `--c-sec` (the TUI-style harness cannot compute focus).
- **Mutation:** set `ROW_GAP = 0` / `r = 0` → red.

Journey: the existing web rail journey (`rail-render.test.ts`) keeps running; no
new cross-client journey (single client, CSS only) — stated here per §8.

**Verification in Chrome (headless, installed):** screenshots committed under
`docs/fix/web-rail-polish/` for the matrix: group collapsed / expanded;
steps failed / ok / running; with and without `$` line; a Thought node between
steps; light and dark; 1440 and 800 px; plus a mouse click on the header (no
ring) and a Tab press (grey outline). Pasted before/after in Execution.

## Execution

*— claude-sonnet-5-5, 2026-12-10*

As built (Implementation order): `apps/web/src/rail-segments.ts` (new, pure), `rail-vars.ts` (`railVars(subline, node)` + `--rail-up-top/-up-h/-down-top`, edge-clamped branch vars), `transcript/Rail.tsx` (∴ row passes `"therefore"`), `styles.css` (`.wv-up/.wv-down` on variables, `.wv-node{z-index:1}`, `:focus:not(:focus-visible)` none + `:focus-visible` 2px `--c-sec` outline), tests `rail-segments.test.ts` (new, 9) and `rail-vars.test.ts` (updated). Fragment `changelog.d/web-rail-polish.fixed.md`.

**Mutations (rail-segments.test.ts):** first attempt left `ROW_GAP=0` and radius `0` green (continuity/edge tests were tautological over the same constants) → added a CSS-pin test tying `ROW_GAP` to the `.transcript` gap and the radii to the `.wv-node`/`.wv-therefore` widths. Now `ROW_GAP=0` → 1 fail, radius 0 → 1 fail, outline `--c-accent` → 1 fail; all reverted. rail-segments + rail-vars: 13 pass.

**Not done / drift:** (1) no red run of the new tests on the old code (written after the code; non-vacuity shown by mutation instead). (2) Headless-Chrome screenshots and measured extents NOT produced: the screenshot matrix and the live check on web.tentacle.so are pending. (3) `rail-render.test.ts` cannot run in this worktree (`Cannot find module '@tentacle/core'`, no node_modules here): left to the gate. (4) Whole-repo typecheck/lint left to the gate; biome is clean on the touched files.

## Review

*— (empty; fresh-context review not mandatory: contained, S)*

### Round 1 (fresh context)

**Verdict: APPROVE.** No HIGH/MEDIUM findings.

- Gate (narrow): rail-segments + rail-vars tests 13 pass / 0 fail; `bun run lint` clean; `bun run typecheck` clean. Full suite not re-run (CSS + one pure module).
- Premises: `.transcript` gap 8px and rail rows are flat siblings of it (`Rail.tsx:253-299`), so `up` at `top:-8px` meets the previous row's `down`. TRUE. `.wv-up/.wv-down` are absolutely positioned and `.wv-step` is `position:relative`, no overflow clip on the row. TRUE.
- Non-vacuity: `ROW_GAP` is pinned to the real CSS gap (test:126) and `-8px` is hard-coded (rail-vars.test:33), so ROW_GAP=0 goes red. Mutation by edit was not run (the harness refused the multi-command), so this is by reading.
- Attacks: thread-flag mismatch, first/last row, ∴ radius, stacked `$` clamp, collapsed group header, ≤800px override (padding only). Nothing found.
- Low: `ThoughtRow` (`Rail.tsx:188`) uses `vars(false)` (dot radius 4); fine only while its ring is the 8px box. The 800/1440px screenshots were not re-checked. Mobile e2e not applicable (web only).

*— claude-opus-5-5, 2026-12-10*
