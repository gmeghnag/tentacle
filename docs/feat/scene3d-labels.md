# feat/scene3d-labels — scene3d labels declutter, «Measures» chip, labels on/off

> **Status:** implementation (APPROVED — orchestrator, owner-delegated details)
> **Branch:** `feat/scene3d-labels`
> **Size:** M · **Blast:** cross-module · **Suited:** Opus executes; standard Review (fresh-context recommended: three packages + the generated page)
> **Changelog:** `changelog.d/scene3d-labels.added.md`

Type: feat · Size: M · Blast: cross-module · Suited: Opus

## Context

*— claude-opus-5-5, 2026-12-10*

**Problem.** A scene3d with many labels and measures on a small object hides the
model under its own text. Owner screenshot (build 14, Arduino Uno R3 scene,
`.tentacle/mockups/scene3d-labels/owner-arduino-labels.png`): six labels and two
measures («68,6 mm», «53,4 mm») stacked on top of each other over the board; the
board itself is barely visible. There is no way to hide them.

Cause, from the source: every label and every measure is a sprite drawn with
`depthTest: false` at `renderOrder` 10 (`packages/core/scene3d-viewer/driver.ts:238-240`),
all of them, always (`driver.ts:300-318`): nothing lays them out, nothing can
switch them off, and the page accepts no request for it (`Scene3dRequest`,
`packages/core/src/scene3d/page.ts:31-47`).

**Decision served.** TODO item **feat/scene3d-labels** (owner 2026-12-10); the
owner chose **variant B** of `.tentacle/mockups/scene3d-labels/` (2026-12-10 11:35;
`B.inline.html` is the reference, `browser.inline.html` the ^X^O page):

1. labels declutter by themselves — depth order, the nearest wins; a label that
   would cover a nearer one collapses to a **hollow dot** (shape, not colour);
   a tap on the dot (hover in the browser) brings that label forward;
2. measures are hidden unless the **«Measures»** chip (✓ + ruler icon, filled +
   bold when on) is on;
3. a **labels on/off** toggle next to ↺/⤢ — tag icon full / struck through plus
   the word «Labels on/off», never colour alone;
4. the ^X^O browser page gets the same, with keys **L** (labels) and **M** (measures).

Constraints: ONE generated page (`scripts/gen-scene3d-renderer.ts`) serves the
phone inline view, the phone full screen and the TUI browser page, so the
declutter lives once, in the page. Decisions with branching go in a pure,
unit-tested module (AGENTS §7). App strings follow the scene UI's existing
words table (English on the owner's device, as in mockup B).

**Repro** (2026-12-10, this branch = main `a97709ab`): the page has no request
or key for marks, and draws every measure and label unconditionally.

```
$ rg -n 'op: "(marks|labels|measures)"|keydown|for \(const (d|l) of view\.(dimensions|labels)\)' \
    packages/core/scene3d-viewer/driver.ts packages/core/src/scene3d/page.ts
packages/core/scene3d-viewer/driver.ts:300:  for (const d of view.dimensions) {
packages/core/scene3d-viewer/driver.ts:314:  for (const l of view.labels) {
```

No `marks` op, no `keydown`; the two loops add a sprite per measure/label with no
condition. The visible symptom is the owner screenshot above.

## Implementation

*— claude-opus-5-5, 2026-12-10*

**APPROVED** (orchestrator, details delegated by the owner; no choice below
touches an AGENTS §7 trust rule — the page↔host contract is in-app, not the
wire protocol, and no pod/laptop boundary is crossed).

### Load-bearing assumption

**The page and every host that talks to it are always the same build, so the
page request contract (`Scene3dRequest`) can grow without a version fallback, and
a new page build invalidates every cached poster.** Proven:

- The page is ONE generated asset, `apps/mobile/assets/scene3d/renderer.html`
  (`packages/core/src/scene3d/page.ts:15`), bundled into the app (Metro asset)
  and imported as text by the TUI (`scripts/gen-scene3d-renderer.ts:1-6`;
  `packages/tui/src/scene3d-row.ts:257-290` appends the standalone block to that
  page). Host and page ship together; there is no peer of another version.
- A freshness test fails until the asset matches the driver
  (`packages/core/test/scene3d-renderer-page.test.ts:27`).
- Posters are cached under the page stamp = the bundle sha
  (`page.ts:86-88`; `apps/mobile/src/scene3d-cache.ts:8,38-40`): a driver change
  → new stamp → new folder, so no build-14 poster (with the pile-up) survives.
- `Scene3dRequest` is a TypeScript type in `@tentacle/core`, not a
  `@tentacle/protocol` schema: no `PROTOCOL_VERSION` note is needed.

### Preconditions

- Labels and measures are already filtered per view by their `for` object
  (`packages/core/src/scene3d/view.ts:56-71`); this task decides only HOW the
  survivors are drawn. `SceneLabel = {at, text, for?}` (`spec.ts:100-104`),
  `SceneDimension = {from, to, label, for?}` (`spec.ts:92-98`); at most
  `CAP.maxMarks` = 50 of each (`spec.ts:42`, `validate.ts:589`) — an O(n²)
  greedy layout per render is ≤ 1 225 rect tests.
- Rendering is on demand (`driver.ts:10-12`): `Shown.render()` (`driver.ts:538-542`)
  runs on every camera change (`driver.ts:554-560`), resize, reset and variant
  switch — the one place to re-run the layout. Physics frames call it too
  (`driver.ts:458`).
- A bare tap does not move the camera and posts no `moved` (`driver.ts:545-560`),
  so a tap on a dot does not show ↺ on the phone.
- The page receives requests through `window.__tentacleScene3d`
  (`driver.ts:604-612`); the phone injects them with `scene3dRequestScript`
  (`page.ts:74-76`) from `Scene3dLiveView` (`apps/mobile/src/ui/scene3d/Scene3dLiveView.tsx:91-113`)
  and `Scene3dFullScreen` (`Scene3dFullScreen.tsx:92-101,214`).
- The phone's controls are NATIVE (`Scene3dBlock.tsx:248-298`: ↺ `-live-reset`,
  ⤢ `-expand`, preset chips `-chip-*`; `Scene3dFullScreen.tsx:192-262`); the
  browser page's toolbar is built in the page (`driver.ts:629-704`, `textContent`
  only). The variant is carried row → full screen → row (`Scene3dBlock.tsx:116-119`,
  `Scene3dFullScreen.tsx:40,103`) — the same path carries the marks.
- The inline chrome decisions are pure in `apps/mobile/src/scene3d-live.ts:90-140`
  (`scene3dLiveChrome`); the scene words are `scene3d-display.ts:21-71`; the
  browser page's words come from `Scene3dStandaloneWords` (`page.ts:141-150`),
  filled by the TUI at `packages/tui/src/scene3d-row.ts:275-282`.
- SF Symbols `tag`, `tag.slash`, `ruler` exist; `IconName` is a checked union
  (`apps/mobile/src/ui/Icon.tsx:1-11`).
- Mobile e2e: flows `56/57/58-scene3d*` (`apps/mobile/e2e/run.ts:2649-2659`,
  ids `run.ts:2841-2843`), scenes from the mock model (`apps/mobile/e2e/mock-model.ts:936-945`).

### Design

**1. Pure module `packages/core/src/scene3d/labels.ts`** (React-free, three-free,
exported from `@tentacle/core`):

- `Scene3dMarks = { labels: boolean; measures: boolean }`;
  `SCENE3D_MARKS_DEFAULT = { labels: true, measures: false }`;
  `parseMarks(x: unknown): Scene3dMarks` (non-boolean field → default; the page
  never trusts a request shape).
- `markControls(view: {labels: number; dimensions: number}, marks)` →
  `{ labels: { on, icon: "tag" | "tag.slash", word: "on" | "off" } | null,
  measures: { lit: boolean } | null }` — `null` when the scene (spec-level,
  any variant) has no label / no measure, so no empty control ever shows.
- `marksKey(key: string): "labels" | "measures" | null` — `l`/`L` → labels,
  `m`/`M` → measures (ignores modifiers' combos: the caller passes only
  unmodified keys); `toggleMarks(marks, which)`.
- `declutterLabels(items, opts)`: `items: {x, y, w, h, depth, onScreen}[]` (CSS px,
  `x,y` = the anchor; the pill sits above it), `opts: {focus: number | null, pad}`
  → `("full" | "dot" | "off")[]` by input index. Order: `focus` first, then depth
  ascending (nearest first), ties by index (deterministic). Greedy: an item whose
  pill rect (+pad) intersects an already-`full` rect is `dot`; an anchor behind
  the camera or off the viewport is `off`. Never two `full` rects overlap.
- `dotAt(items, modes, x, y, radius)` → the index of the nearest `dot` within
  `radius`, else `null` (the tap/hover hit-test).

**2. The page (`driver.ts`)**:

- `buildScene` puts measure lines + measure sprites in one `Group` (`dims`) and,
  per label, the pill sprite raised by half its height above the anchor, a small
  filled anchor dot, and a hollow-ring sprite (canvas-drawn, `fillText`-free) at
  the anchor, all `depthTest: false` as today. `Built` gains `dims` and
  `labels: {pill, anchor, ring, at, w, h}[]`.
- `applyMarks(s)`: `dims.visible = marks.measures`; labels hidden when
  `!marks.labels`; otherwise each render projects anchors (`Vector3.project`),
  calls `declutterLabels`, and sets pill+anchor visible for `full`, ring for
  `dot`, nothing for `off`. Called from `render()` before `r.render`.
- Posters: rendered with `SCENE3D_MARKS_DEFAULT` and decluttered once with their
  own camera (no request field: a poster is always the default look).
- Requests: `show` gains `marks: Scene3dMarks`; a new `{op: "marks"; marks}`
  applies + re-renders without a rebuild. A variant switch / reset / resize keeps
  the marks (they live on `Shown`) and clears the focused label.
- Focus: pointerdown→pointerup within 6 px and 500 ms is a tap; `dotAt` hit →
  `focus = i`, re-render; a tap on no dot clears it. Mouse `pointermove` (pointer
  type `mouse`) sets a transient hover focus. No new reply: focus is page-local.
- Standalone toolbar (browser page, mockup `browser.inline.html`): a **Labels on /
  Labels off** button (tag / struck-tag glyph drawn in the page + word + `L`
  key-cap) left of ↺; a **Measures** chip (`✓` + ruler glyph + bold when lit,
  `M` key-cap) after the preset chips, shown per `markControls`; `keydown` on
  `window` (ignored with Ctrl/Meta/Alt, or when focus is in an input) toggles via
  `marksKey`. The hint row gains «L labels · M measures». New
  `Scene3dStandaloneWords` fields: `labelsOn`, `labelsOff`, `measures`, `keysHint`.

**3. Phone (native controls, state per row like the variant)**:

- `Scene3dBlock` holds `marks` (default) next to the variant; passes it to
  `Scene3dLiveView` (`show.marks`; a change after `show` → `{op:"marks"}`,
  same effect shape as the variant at `Scene3dLiveView.tsx:91-96`) and to
  `Scene3dFullScreen` (initial marks; `onClose(variant, marks)` hands them back).
- `scene3dLiveChrome` gains `labels: boolean` (the toggle shows only on a drawn
  live view, as ↺ does). The toggle sits left of ⤢ (`-labels`, round glass
  button, `Icon` `tag` / `tag.slash`, `accessibilityLabel` «Labels on/off»,
  `accessibilityState.selected`); when OFF the word «Labels off» shows beside the
  struck icon (shape + word; ON is the default and needs no word).
- The «Measures» chip (`-chip-measures`, `ruler` icon, `✓` + fill + bold when
  lit, `accessibilityState.selected`) closes the chip row after a hairline
  separator, only when `markControls(...).measures !== null`. On a poster, like
  a preset chip, it turns measures on AND activates the live view.
- Full screen: the same toggle next to ↺ and the same chip in its capsule.
- Words in `scene3d-display.ts` (both tables, the existing pattern):
  en `labelsOn: "Labels on"`, `labelsOff: "Labels off"`, `measures: "Measures"`;
  it `"Etichette sì"`, `"Etichette no"`, `"Misure"`.

#### Orchestrator decisions

Owner-delegated details, each the recommended option:

- **D1 — overlap = label vs label in screen space**, not mesh occlusion (mockup B:
  «un'etichetta che copre una più vicina diventa un cerchietto»). No raycasts.
- **D2 — posters always use the default look** (labels decluttered, measures
  off); no marks in the poster key → no poster-cache multiplication.
- **D3 — the word «Labels off» shows whenever labels are off**, not only on «first
  use»: no persisted first-use flag (no new storage).
- **D4 — marks are per row, not persisted** (like the preset; a new session row
  starts at the default).
- **D5 — browser keys: L and M only** (the spec). The mockup's `R` / `1–4` key
  caps are out of scope (listed as debt); the hint row lists only keys that work.
- **D6 — controls hidden when the scene has nothing to toggle** (no label → no
  tag toggle; no measure → no Measures chip), spec-level so a variant switch does
  not make the control jump.

### Files

In dependency order:

1. `packages/core/src/scene3d/labels.ts` (new) + export in `packages/core/src/index.ts`.
2. `packages/core/src/scene3d/page.ts` — `Scene3dMarks` on `show`, `{op:"marks"}`,
   4 new `Scene3dStandaloneWords` fields.
3. `packages/core/scene3d-viewer/driver.ts` — groups, ring sprite, `applyMarks`,
   tap/hover focus, toolbar button + chip, `keydown`.
4. `apps/mobile/assets/scene3d/renderer.html` — regenerated (`bun scripts/gen-scene3d-renderer.ts`), never hand-edited.
5. `packages/tui/src/scene3d-row.ts:275-282` — the 4 new words.
6. `apps/mobile/src/ui/Icon.tsx` — `tag`, `tag.slash`, `ruler`.
7. `apps/mobile/src/scene3d-display.ts` — words; `apps/mobile/src/scene3d-live.ts` — `labels` in the chrome.
8. `apps/mobile/src/ui/scene3d/Scene3dLiveView.tsx`, `Scene3dBlock.tsx`, `Scene3dFullScreen.tsx` — render only.
9. `apps/mobile/e2e/mock-model.ts` (a `SCENE59` Arduino-like scene: board, ≥ 6
   labels clustered, 2 measures, 3 variants), `apps/mobile/e2e/flows/59-scene3d-labels.yaml`,
   `apps/mobile/e2e/run.ts` (list + id map).
10. `docs/eval/scene3d.md` — append «Owner decision — labels declutter, variant B
    (2026-12-10)» (executor, signed).
11. `changelog.d/scene3d-labels.added.md` — one bullet.

### Failure modes

- **Bad request shape** (`marks` missing / non-boolean) → `parseMarks` → default;
  never throws, never a blank page.
- **Every label overlaps** (tiny inline box) → the nearest is `full`, the rest
  dots: something readable always remains; never all dots.
- **Anchor behind the camera / off screen** → `off` (no ring drawn at a
  mirrored projection).
- **Zero labels / zero measures** → no control (D6); `declutterLabels([])` → `[]`.
- **Focus on a label that a variant hides** → focus cleared on variant / reset /
  rebuild; an out-of-range focus index is ignored by the pure fn.
- **Tap vs drag** → only a < 6 px, < 500 ms gesture is a tap; a drag rotates as
  today and never changes focus; OrbitControls still sees the events.
- **Key while typing / with modifiers** → ignored (no hijack of Cmd-L etc.).
- **Physics running** → render per frame re-runs the layout (≤ 50 labels); a
  physics scene's labels stay at their `at` (unchanged behaviour).
- **WebGL lost / failed** → unchanged paths; the marks op on no shown scene is a no-op.
- **Full screen ↔ row** → marks handed back on close like the variant; a
  closed-by-unmount full screen loses nothing persisted (D4).
- **Version skew** → none possible (load-bearing assumption); stale posters gone
  with the new stamp.

### Tests

Red before green: each test is written first and shown failing (missing export /
wrong mode, on the assertion, not an import error — stub the export first).

- `packages/core/test/scene3d-labels.test.ts` (new, pure): two overlapping pills →
  the nearer is `full`, the farther `dot`; focus promotes the farther (and demotes
  the nearer); disjoint pills → all `full`; ties → by index (deterministic,
  shuffled input same result); no two `full` rects intersect (property over a
  seeded random set of 50); behind-camera → `off`; empty → `[]`; `dotAt` hits the
  nearest dot within radius, misses `full` items; `parseMarks` defaults;
  `markControls` null for 0 labels / 0 measures, icon/word per state; `marksKey`
  `l L m M` and others null. Mutation check: swap the depth sort direction → the
  overlap test fails.
- `packages/core/test/scene3d-renderer-page.test.ts` — the regenerated page is
  fresh (existing test, red until regenerated); a `marks` request script stays
  one JSON literal.
- `apps/mobile/test/scene3d-live.test.ts` — `labels` chrome only on a drawn live view.
- `packages/tui/test/scene3d-row.test.ts` (pins `sceneHtml`) — the standalone block
  carries the 4 new words.
- Mobile e2e flow **59** (`59-scene3d-labels.yaml`): `SCENE59` → poster → tap
  `-chip-measures` (activates, `selected`) → `-live-ready` → tap `-labels` (the
  «Labels off» word visible) → ⤢ full screen keeps both states → close → row keeps
  them. Then simulator screenshots, light AND dark, inline + full screen + the
  owner's Arduino-like scene (memory rule: pixels verified before any build).
- Browser page: open `sceneHtml` output in Chrome, screenshot light/dark with L/M
  toggled (manual visual gate, pasted into Execution).

## Execution

*— pending*

## Review

*— pending*

### Notes / debt (planned)

- Mockup key caps `R` (reset) and `1–4` (views) on the browser page: not in this
  task (D5); a follow-up if the owner wants them.
- Declutter ignores mesh occlusion (D1): a label behind the board stays a full
  pill if nothing nearer overlaps it.
