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

*— claude-opus-5-5, 2026-12-10*

**Load-bearing check re-run (holds).** `page.ts:15` one generated asset; the
freshness test (`scene3d-renderer-page.test.ts:27`) went red after the driver
change and green only after `bun run scripts/gen-scene3d-renderer.ts`; posters are
under `scene3dPosterPath(stamp, …)` (`scene3d-cache.ts:38-40`); `rg Scene3dRequest
packages/protocol` → nothing. Repro re-run on the base: only the two unconditional
loops (`driver.ts:300,314`), no `marks` op, no `keydown`.

**As built, in plan order.**

1. `packages/core/src/scene3d/labels.ts` (new, exported through
   `scene3d/index.ts`): `Scene3dMarks`, `SCENE3D_MARKS_DEFAULT`, `parseMarks`,
   `toggleMarks`, `marksKey`, `markControls`, `declutterLabels`, `dotAt`, plus
   `labelRect` (the pill rect, shared by the declutter, the hover test and the
   property test) and `sceneMarkCounts(spec)` (the spec-level counts D6 needs,
   one place for the page and both phone screens).
2. `page.ts`: `show.marks`, `{op:"marks"}`, the 4 standalone words.
3. `driver.ts`: measures in one `dims` group; per label a pill (`center` 0.5/-0.35:
   it sits above its anchor in screen space), a filled anchor dot and a hollow
   ring, all `depthTest:false`; `applyMarks` projects the anchors (distance ahead
   of the camera as depth, the pill's pixel size from fov/zoom), runs
   `declutterLabels`, sets visibility — called in `render()` and once for
   posters with the default marks (D2). `Shown` holds `marks`, `focus`, `hover`,
   `layout`; `applyView` clears focus/hover (variant, reset, resize). Tap
   (< 6 px, < 500 ms) → `dotAt` r 22 px; mouse hover r 12 px, kept while on the
   pill/anchor, cleared on `pointerleave`. Standalone toolbar: «Measures» chip
   after the presets (✓ + ruler + bold/fill when lit, `M` cap), «Labels on/off»
   (tag / struck tag + word + `L` cap) left of ↺, the hint row
   «L labels · M measures»; `keydown` ignores Ctrl/Meta/Alt, repeats and
   input/textarea/select/contentEditable targets.
4. Page regenerated (`bun run scripts/gen-scene3d-renderer.ts`).
5. `packages/tui/src/scene3d-row.ts`: the 4 words.
6. `Icon.tsx`: `tag`, `tag.slash`, `ruler`.
7. `scene3d-display.ts` words (en/it); `scene3d-live.ts`: chrome `labels`
   (input `hasLabels`).
8. Phone: `Scene3dLiveView` (`marks` prop → `show.marks`, later changes →
   `{op:"marks"}`, value-keyed like the variant); `Scene3dBlock` (row state,
   toggle at `right: 48` left of ⤢, chip after the presets; on a poster the chip
   turns measures on AND activates); `Scene3dFullScreen` (toggle before ↺, chip
   in the capsule, `onClose(variant, marks)`).
9. e2e: `SCENE_LABELS_SPEC` / `SCENE59` (a 6.86 × 5.34 board, 6 labels, 2
   measures, 3 presets; validates `ok skipped=0`), flow
   `59-scene3d-labels.yaml`, `run.ts` list + `SCENE4_ID`.
10. `docs/eval/scene3d.md` owner decision appended; 11. changelog fragment.

**Drift from the plan (and why).**

- New render-only `apps/mobile/src/ui/scene3d/Scene3dMarksControls.tsx`: the
  toggle and the chip are drawn by both the row and the full screen — one
  renderer instead of two copies.
- `apps/mobile/src/screens/artifacts/ArtifactViewerModal.tsx`: a 4th caller of
  `Scene3dFullScreen` the plan did not list; it passes `SCENE3D_MARKS_DEFAULT`.
- `packages/tui/test/scene3d-row.test.ts` «no URL» test: the page now contains
  `http://www.w3.org/2000/svg` (the toolbar glyphs' SVG namespace, never fetched);
  added to the allowed list with a comment.
- e2e: the «Labels off» word is a child of the accessible toggle, so its id is
  hidden on iOS; the flow asserts the toggle's text (its label is the word) and
  the screenshots show it.
- `bun install` was needed in this worktree (no `apps/mobile/node_modules`).

**Red → green (pasted).**

- `scene3d-labels.test.ts` on the stub: `5 pass / 13 fail` (assertions) →
  implemented: `18 pass / 0 fail` (19 with `sceneMarkCounts`).
- `scene3d-renderer-page.test.ts` after the driver change: `(fail) the generated
  asset > is a fresh build …` → regenerated: pass.
- `scene3d-row.test.ts` (words): `(fail) … the toolbar's words` → pass.
- `scene3d-live.test.ts`: `(fail) the labels toggle …`, `(fail) marks words …`
  → `25 pass / 0 fail`.
- Final narrow run (8 files): `196 pass / 0 fail`. `tsc -p apps/mobile`,
  `tsc -p packages/core`, `tsc -p packages/core/scene3d-viewer`: clean. Biome on
  every touched file: clean.

**Mutations (each reverted, suite green again).**

- Depth sort reversed (`db - da`): 6 fail (overlap, out-of-range focus,
  all-overlap, 3 `dotAt`).
- Overlap test disabled (`&& false`): 8 fail, including the property test.
- Chrome `labels: drawn` → `i.live`: `(fail) the labels toggle …`.

**Not verified.**

- Mobile e2e flow 59: NOT RUN — both attempts exited 2, `simulator 0B43D716… is
  in use by … pid=88207` (another run's lock; not removed). Verify:
  `scripts/e2e-gate.sh 0B43D716-9670-421A-BE51-9162004F2963 --only
  59-scene3d-labels` once the simulator is free; its red counterpart is the
  same flow on the base (no `-chip-measures`).
- Browser page visual gate: headless Chrome needed an approval this run did not
  have. Ready in `.tentacle/tmp/scene3d-labels/`: `b59-{light,dark}.html`
  (default) and `b59-{light,dark}-lm.html` (L and M pressed) — open in Chrome.
- Simulator screenshots light/dark (inline, full screen, the Arduino-like scene)
  come from flow 59's `_shot` steps: pending with the flow.

### Fix round 1

*— claude-opus-5-5, 2026-12-10*

1. **MEDIUM hover flicker → FIXED.** The hover decision moved out of the page
   into the pure `hoverAt(items, modes, prev, x, y, {radius, pad})`
   (`packages/core/src/scene3d/labels.ts`, after `dotAt`): `prev` is kept FIRST
   while the point is on its pill (grown by `pad`) or within `radius` of its
   anchor (and not `off`), else `dotAt`. `driver.ts` `watchLabelPointer` calls
   it (the inline block and the `labelRect` import are gone); page regenerated
   (`bun run scripts/gen-scene3d-renderer.ts`; freshness test green).
   Red: `hoverAt` first written with the driver's old order (`dotAt` first) +
   the new test `hoverAt > clustered anchors …` (anchors 8 px apart, mouse
   jittering between them) → `(fail)`, received `[1, 0, 1, 0, 1, 0]`, expected
   `[1, 1, 1, 1, 1, 1]`. Fixed order → `scene3d-labels.test.ts` 21 pass / 0 fail.
2. **LOW lit chip on a poster → FIXED.** `scene3dLiveChrome` gains
   `measuresLit` (input `measures`): `marks.measures` while live (not failed),
   always `false` on a poster (D2). `Scene3dBlock` lights the chip from it (the
   full screen is always live: unchanged). Red: stub `measuresLit =
   i.measures === true` in both branches (the old behaviour) → `(fail) … the
   Measures chip is lit only while the row is live …` (expected false, received
   true). Fixed → `scene3d-live.test.ts` 26 pass / 0 fail. Flow 59 had pinned
   the bug (after ✕ the poster asserted the chip `selected: true`): now
   `selected: false`, and lit again once the row is live.

**Mutations (each reverted, green again):** `hoverAt` pill-keep disabled
(`onPill && false`) → `(fail) hoverAt > off the hovered label's pill …`;
`hoverAt` without the `off` guard → same test fails; `measuresLit: false` in
the live branch → `(fail) … the Measures chip is lit only while the row is live`.

**Evidence.** `bun test` of `scene3d-labels`, `scene3d-renderer-page`,
`scene3d-live`: 56 pass / 0 fail. Biome on the 6 touched files: clean.
`tsc -p apps/mobile`, `tsc -p packages/core`, `tsc -p
packages/core/scene3d-viewer`: clean. `scripts/e2e-gate.sh 0B43D716… --only
59-scene3d-labels` → `GATE PASS — 1 passed, 0 failed, 0 known-bug, 0
quarantined (of 1; 79 s)`. Not run: the edited flow on the pre-fix code (it
would need a rebuild of the base); its red is the unit test above.

## Review

**Verdict: REQUEST-CHANGES** (one MEDIUM).

1. **MEDIUM: browser hover flickers between clustered labels.** In
   `packages/core/scene3d-viewer/driver.ts:717-729`, `dotAt` runs BEFORE the
   "keep the hovered label" check. Hovering dot A promotes A to `full` and
   demotes the nearer B to a dot. If B's anchor is within `HOVER_RADIUS`
   (12 px) of the mouse, the next `pointermove` switches hover to B, then back
   to A, and so on: the label swaps on every mouse move. That is exactly the
   clustered case (pins 2.54 mm apart) the feature is for. Repro
   (`.tentacle/tmp/scene3d-labels/hover.ts`): the driver's hover logic over
   the pure fns, anchors 8 px apart, mouse jittering between them, gives
   `hover=1,0,1,0,1,0` (modes alternating `dot,full` / `full,dot`). The cause
   is a §7 slip: this branching hover decision lives in the page, untested.
   Fix: move it into `labels.ts` as a pure `hoverAt(items, modes, prev, x, y)`
   that keeps `prev` while the point is still on its pill or anchor, and pin
   it with a test.
2. LOW: once the row goes back to a poster (another row went live), the
   «Measures» chip stays lit (✓) while the poster, which always has the
   default look (D2), draws no measures (`Scene3dBlock.tsx:331`).

**Gate:** touched tests 89 pass / 0 fail (4 files); `bun run lint` clean;
`bun run typecheck` clean. Mobile e2e `--only 59-scene3d-labels` on
0B43D716: the first run was `GATE FAIL — 0 passed, 1 failed` from an infra
error (Maestro `DeviceUnreachableException`, 9 s, no assertion reached); the
retry was `GATE PASS — 1 passed, 0 failed (of 1; 80 s)`. Red: flow 59 and its
`SCENE59` / testIDs do not exist on `main`, so it is red by construction. It
was not run on main (no checkout allowed). The screenshot
`live-measures-light` shows decluttered pills, a ring, both measures and a lit
chip.

**Mutation** (`labels.ts`, reverted, `git status` clean): reversing the depth
sort → 6/19 fail; disabling the overlap test → 8/19 fail.

**Attacks tried:** every `show` sender passes `marks` (a required field, so
`tsc` enforces it, and `apps/web` is covered too). Nothing private in the diff
(IP / user / host / key-path grep). The poster gets `setSize` before
`applyMarks`. A marks change before `onLoadEnd` reaches the page through
`wantedMarks`. The focus is cleared on rebuild. Keys are ignored with
modifiers or in inputs. All of these hold.

*— claude-opus-5-5, 2026-12-10* (same model family as the planner: shared blind
spots possible)

### Round 2

**Verdict: APPROVE.** Commit `61babe47` addresses both findings.

1. **MEDIUM fixed:** `hoverAt` (`packages/core/src/scene3d/labels.ts:166-182`)
   checks `prev` first, keeping it while the point is on its pill or within
   the radius of its anchor, and only then calls `dotAt`. The driver
   (`driver.ts:717`) now only calls it. Mutation (restore the order: dot
   first) → the "clustered anchors … no flicker" test FAILS; reverted.
2. **LOW fixed:** `scene3dLiveChrome.measuresLit` is lit only on the live
   branch (`apps/mobile/src/scene3d-live.ts:138,150`), and the row's chip
   reads it (`Scene3dBlock.tsx:326`). Flow 59 now asserts the chip unlit on
   the poster. Mutation (return `measures` on the poster branch) → the
   "lit only while live" test FAILS; reverted.

After both reverts `git status` is clean.

**Gate:** touched tests 92 pass / 0 fail (4 files, the renderer freshness
test included); `bun run lint` clean; `bun run typecheck` clean. Mobile e2e
`--only 59-scene3d-labels` (app rebuilt, cache key `4ab75fb930b1`):
`GATE PASS — 1 passed, 0 failed (of 1; 79 s)`.

**Regressions checked:** the full screen still lights the chip from
`marksUi`, which is right because it is always live. Tapping the chip on a
poster still turns measures on and activates the row. No new finding.

*— claude-opus-5-5, 2026-12-10*

### Notes / debt (planned)

- Mockup key caps `R` (reset) and `1–4` (views) on the browser page: not in this
  task (D5); a follow-up if the owner wants them.
- Declutter ignores mesh occlusion (D1): a label behind the board stays a full
  pill if nothing nearer overlaps it.
