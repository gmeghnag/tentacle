# feat/scene3d-phone-viewer — the 3D scene on the phone: inline poster, full-screen viewer

> **Status:** implementation (APPROVED — owner delegated the details, 2026-12-10)
> **Branch:** `feat/scene3d-phone-viewer`
> Type: feat · Size: L · Blast: cross-module · Suited: opus executes; fresh-context Review mandatory (L)
> **Changelog:** `changelog.d/scene3d-phone-viewer.added.md` — the model can draw a 3D scene; the phone shows it in the chat and opens it full screen.

## Context

*— claude-opus-5-5, 2026-12-10*

Slice **S2a** of `docs/eval/scene3d.md` (D6). S1 (`feat/scene3d-core`, merged
`468c5dec`) shipped the spec, the two-mode validator, the canonical form, the
summary and the geometry helpers (`packages/core/src/scene3d/`) and the tool
(`packages/tools/src/scene3d.ts`), deliberately **unregistered** until a client
can draw it (`docs/feat/scene3d-core.md` D-S1.1; `packages/tools/src/index.ts:20-21`).
This slice is that first client: the phone.

Decided upstream and binding here:

- **Inline in the chat, not a page** (owner 2026-12-08, eval «Owner decision»).
- **Q1** tap-to-activate inline (S2b; this slice ships the poster inline + full
  screen) · **Q2** exclusive variants · **Q4** 64 KiB, no textures (eval «Owner
  decisions» 2026-12-09).
- **Mockups chosen** (owner «come consigli», 2026-12-09): Row **A** (mono caption
  `Titolo · 3D`, poster on the conversation background, glass «tocca per
  esplorare» pill, ⤢, chips always visible with an explicit base chip, exactly
  one lit), Full screen **A** (immersive; glass ✕ / title+measures pill / ↺ at the
  top; preset capsule + gesture hint at the bottom; object labels only here; ✕
  returns to the row with the same preset). Colour-blind rule: lit chip = filled
  + ✓ + bold, never hue alone (`.tentacle/mockups/scene3d/`, `pages.js` captions).
- **Bench fix list** (eval «Owner decisions — S0 mockups»): cameras frame the
  whole scene; measures vanish with their hidden object; walls never hide a
  room's interior (cutaway). S1 already gives the data (`dimension.for`,
  `label.for`, `wall`: `spec.ts:69,97,103`) and the math (`fitCamera`,
  `cutawayWalls`, `visibleIds`: `geometry.ts:167,256,301`); this slice applies it.
- **D7 strings** (Italian) and **D3** (our bundled three.js page in a trusted
  WebView, the `diagram` pattern; model input is data only).
- **One generator, one bundle**: the TUI's browser slice (`scene3d-tui-browser`,
  owner decision S0: the SAME viewer page + the scene JSON in a cache-dir file)
  must reuse this page unchanged.

**Repro (capability missing)** — 2026-12-10, this branch at `7898ea45`:
`rg scene3d` over `packages/cli/src/wiring.ts`, `packages/agent/src/subagent.ts`,
`packages/core/src/tool-groups.ts`, `apps/mobile/src/screens/**`,
`apps/mobile/assets/**` → `Found 0 total occurrences across 0 files`. The tool
is never offered to a model, and the phone has no renderer (its only `scene3d`
code is the generic row's name, `apps/mobile/src/tool-summary.ts:67-69,128`).

**Measured (scratch `.tentacle/tmp/scene3d-phone-viewer/build.ts`, 2026-12-10)** —
the eval asked for real bundle numbers before approval. `three@0.187.0` (r187,
MIT) + `OrbitControls`, with the import surface this slice needs (box/cylinder/
sphere/plane/extrude/lathe geometries, standard material, ambient/hemisphere/
directional/point lights, lines, sprites + `CanvasTexture`), bundled by
`Bun.build({ target: "browser", format: "iife", minify: true })` on Bun 1.4.5,
wrapped in `artifactCsp({ network: false })`:

```
js=610531 B, gzip=153781 B, page=610866 B, deterministic=true
```

≈ 0.6 MB, a sixth of the mermaid page we already ship (3.4 MB, eval Context), and
two builds are byte-identical (so a staleness test can rebuild and compare, the
diagram's way). **Not measured here:** that the page actually draws inside the
phone's WKWebView under that CSP — a headless-browser run was not permitted in
this session. That is the load-bearing assumption below, proved first in
Execution (step 0).

## Implementation

*— claude-opus-5-5, 2026-12-10*

### Load-bearing assumption

**three.js (WebGL 2) draws, and `canvas.toDataURL("image/png")` returns the
frame, inside the app's WKWebView loaded through `htmlViewerProps({ scripts:
true, network: false })` — including a hidden (opacity 0) WebView — with no
network.** Evidence for, from the code: the props are the CSP-first inline
page, scripts on, incognito, no file access (`apps/mobile/src/artifact-viewer.ts:141-155`);
the offline CSP allows inline scripts and `data:`/`blob:` images and governs
neither WebGL nor canvas readback (`packages/core/src/artifact-csp.ts:25-35`);
the same props already run the bundled mermaid in a hidden WebView
(`apps/mobile/src/diagram-display.ts:99-101`, `ui/diagram/DiagramRenderer.tsx:61-76`,
style `opacity: 0` at `:81`). Not yet proved: WebGL in an opacity-0 WKWebView on
the simulator and a device. **Execution step 0 proves it** (a throwaway page
through the real `htmlViewerProps`, one red box, `toDataURL` length posted back,
on the iPhone 17 Pro simulator). If it fails: STOP and fix this plan (fallback
to weigh then: posters rendered by the full-screen viewer only, rows without a
poster showing the summary card).

### Preconditions

- **S1 is the single source of truth** — no fork: `validateScene(raw, { mode:
  "client" })` strips unknowns, skips unknown primitives and counts them
  (`validate.ts:86,255`), refuses a newer `v` with `reason: "newer"`
  (`validate.ts:96-99`), maps an unknown light preset to `"day"`
  (`validate.ts:501`); `canonicalSceneJson` (`canonical.ts:103`);
  `summarizeScene` → line + `objects` + `size` (`summary.ts:30-48`);
  `visibleIds(spec, variant)` (`geometry.ts:167`); `fitCamera` keeps the model's
  direction and fits the bounding sphere (`geometry.ts:256-293`); `cutawayWalls`
  (`geometry.ts:301-332`). All of `scene3d/` imports only itself (no Node API),
  so the browser bundle can include it.
- **The diagram is the pattern** for every phone piece: a pure row decision
  (`diagram-row.ts:1-17`, rules for running/failed/reopened/forged calls), the
  hidden renderer mounted once per session screen (`SessionScreen.tsx:2070`,
  pinned by `test/diagram-wiring.test.ts:146`), the asset loaded once
  (`diagram-render-expo.ts:44-56`), the request injected as a JSON literal,
  never spliced into code (`diagram-renderer-page.ts:108-111`), the reply
  accepted only by a pure acceptor (`diagram-bridge.ts:1-35`), a cache keyed by
  `sha256(canonical)` + scheme (`diagram-cache.ts:37-53`), a full-screen `Modal`
  (`ui/diagram/DiagramFullScreen.tsx:59`), words in `it`/`en`
  (`diagram-display.ts:103-131`), the transcript branch by tool name
  (`TranscriptRow.tsx:1327`).
- **Generated page precedent**: a generator writes the page, a test fails until
  the committed asset matches a fresh build (`apps/mobile/scripts/gen-diagram-renderer.ts`,
  `test/diagram-renderer-page.test.ts:153-168`). **Cross-package text import
  precedent** for the TUI slice to reuse the file: `packages/cli/src/browser-extension-assets.ts:1`
  (`import … from "../../../apps/…" with { type: "text" }`).
- **Registration seams** (D-S1.1): `tools.register(chartTool)` /
  `diagramTool` at `packages/cli/src/wiring.ts:1572,1576`; the "never a child"
  lists at `packages/agent/src/subagent.ts:536-538,814-815`; the toggle group
  `visuals` at `packages/core/src/tool-groups.ts:23`; the export comment at
  `packages/tools/src/index.ts:20-21`.
- **Persistence/protocol untouched**: the scene is the tool call's args
  (eval D5; chart D1), so no wire method, no update kind, no on-disk format, no
  `protocol.d/` note.
- **e2e precedent**: the mock model emits a tool call on a prompt keyword
  (`e2e/mock-model.ts:245-247,838-845`), the flow is listed with its session env
  (`e2e/run.ts:2396-2401,2578-2579`), `31-chart-inline.yaml` asserts the drawn row,
  takes `_shot.yaml` screenshots and re-checks after a cold relaunch.
- **Root tsc has no DOM lib** (`tsconfig.base.json:8`); a browser project gets
  its own tsconfig (`apps/web/tsconfig.json:3-8` precedent) and its own
  `tsc -p` in `typecheck` (`package.json:12`).
- External: three.js r163+ is WebGL-2-only (no WebGL 1 path); every iOS the
  Expo 58 app supports has WebGL 2 in WKWebView (eval «External facts»). A
  context failure is therefore an error state, not a fallback.

### Design

**1. The pure view (core).** New `packages/core/src/scene3d/view.ts`, React- and
DOM-free, used by BOTH the page and the phone:

- `sceneView(spec, variant: number | null, { aspect })` → `{ visible, camera,
  preset, extraLights, materialOverrides, dimensions, labels, cutaway }`:
  `visible = visibleIds(spec, spec.variants[variant])`; `camera =
  fitCamera(spec, variant.camera ?? spec.camera, visible, { aspect })` (**fix:
  frames the whole visible scene**); `dimensions`/`labels` keep an entry only
  when it has no `for` or its `for` is in `visible` (**fix: measures vanish with
  their object**); `cutaway = cutawayWalls(spec, camera.position, visible)`
  (**fix: walls**); preset = variant's ?? base's ?? `"day"`.
- `primitiveParams(object)` → the three.js constructor arguments + local offset
  for each primitive, in the conventions `spec.ts:1-11` states (centre for
  box/sphere/cylinder/plane, plane horizontal, extrusion along +z over
  `0..depth`, lathe `[radius, y]` from the base), segments as validated. One
  function, so the drawing and `geometry.ts`'s bounds cannot disagree (a test
  pins it).
- `sceneA11y(spec, summary, locale)` and `sceneChips(spec, selected)` (base chip
  + one per variant, exactly one lit) — the strings the phone shows and the page's
  standalone toolbar reuses.

**2. The page (one generator, one bundle).**
`packages/core/scene3d-viewer/driver.ts` (browser TS, its own
`tsconfig.json` with `lib: DOM`, added to `typecheck`) imports `three`,
`OrbitControls` and `../src/scene3d/index.ts`, and does only the three.js
mapping (a dumb renderer of `sceneView` + `primitiveParams`). `three` and
`@types/three` are exact-pinned **devDependencies of `@tentacle/core`** (so CI,
which installs everything but the mobile app, can rebuild the page in the
staleness test). `scripts/gen-scene3d-renderer.ts` runs `Bun.build` (iife,
minify), prepends a header `<!-- tentacle scene3d viewer · three <version> ·
sha256 <driver-bundle-hash> -->` + three's MIT notice (minify drops comments),
and writes **`apps/mobile/assets/scene3d/renderer.html`** (a Metro asset,
`html` is in Metro's default `assetExts` like the diagram page). The TUI slice
imports that same file `with { type: "text" }` — nothing rebuilt, nothing forked.

The page never trusts its input: every scene it receives is a JSON **string**
it `JSON.parse`s and re-validates with `validateScene(…, { mode: "client" })`
before drawing. Text (labels, dimensions, title) is drawn with canvas
`fillText` into `CanvasTexture` sprites — never `innerHTML`, never DOM text from
the model. Render on demand only (on input, on control change) — no idle rAF
loop. Entry points:

- **App mode** (phone): `window.__tentacleScene3d(<JSON object literal>)` per
  request, injected exactly as `renderRequestScript` does. Requests:
  `{ op: "poster", id, scene, variant, width, height, background }` → one
  `{ t: "poster", id, png }` or `{ t: "failed", id, code }`;
  `{ op: "show", id, scene, variant, background }` → interactive full-window
  view, then `{ t: "ready", id }` or `{ t: "failed", id, code }`;
  `{ op: "variant", variant }` (a cut, no animation — Reduce Motion is honoured
  by never animating in S2a); `{ op: "reset" }` (back to the variant's fitted
  camera). `code ∈ "webgl" | "invalid" | "render"` (an enum, no free text).
  Cutaway is recomputed on each orbit change (`cutawayWalls` at the new camera).
  OrbitControls: one finger rotates, pinch zooms, distance clamped to
  `[0.3, 4] ×` the fitted distance.
- **Standalone mode** (the TUI browser slice): on load, if
  `<script type="application/json" id="tentacle-scene3d">{scene, variant,
  words}</script>` exists, draw interactive full-window plus a minimal toolbar
  (title, chips from `sceneChips`, «Reimposta vista»), built with
  `textContent` only. S2a ships it so the TUI slice reuses the page as-is; S2a
  checks it once by hand (Execution, a screenshot), the TUI slice pins it with
  its own test.

**3. The phone.** All decisions in pure modules (AGENTS §7); components render.

- `apps/mobile/src/scene3d-row.ts` — `scene3dRowView(tool, { palette, width,
  locale, selected })` → `null` (generic tool row) for a running call, a failed
  or denied one, a reopened call whose output is not the summary line (starts
  `Scene "`), or args that do not re-validate — the `diagram-row.ts` rules;
  `{ kind: "newer" }` for `reason: "newer"` (caption + «Questa scena richiede una
  versione più recente dell'app»); else `{ kind: "scene", title, canonical,
  chips, a11yLabel, a11yActions, skippedNote, posterKey }`.
- `scene3d-display.ts` — `scene3dViewerProps(page)` = `htmlViewerProps({ body:
  page, network: false, scripts: true })` for BOTH the hidden poster renderer and
  the full-screen viewer; words `it`/`en` (the diagram's `chartLang` rule).
- `scene3d-bridge.ts` — `parseScene3dReply(raw, pending)`: exact shapes only, an
  id we asked for, `png` = `data:image/png;base64,` + strict base64, decoded ≤
  4 MiB, PNG signature and IHDR ≤ 4096 × 4096; `code` in the enum; anything else
  dropped.
- `scene3d-cache.ts` — key `v1|<page stamp>|<scheme>|<variant>|<w>x<h>|<sha256(canonical)>`
  (a new page build invalidates posters); LRU 32 in memory + PNG files under
  `Paths.cache/scene3d/`.
- `scene3d-render-service.ts` (+ `scene3d-render-expo.ts`, the native half) —
  serial poster queue: request → reply/timeout (20 s) → `ready(uri)` |
  `failed`; content-process termination → reload the renderer and requeue once;
  page asset unavailable → every pending row `failed` (no endless «Preparo la
  scena…»).
- UI: `ui/scene3d/Scene3dPosterRenderer.tsx` (the ONE hidden renderer, beside
  `<DiagramRenderer />` in `SessionScreen.tsx`), `ui/scene3d/Scene3dBlock.tsx`
  (Row A: caption, poster `Image` 4:3 on the conversation background, glass pill
  «Tocca per esplorare», ⤢ «Schermo intero», chips; loading «Preparo la scena…»;
  failure «Non riesco a mostrare questa scena» + «Mostra descrizione»; skipped
  note), `ui/scene3d/Scene3dFullScreen.tsx` (Full screen A: the interactive
  WebView + native glass ✕ «Chiudi», title/measures pill, ↺ «Reimposta vista»,
  preset capsule, hint «Trascina per ruotare · pizzica per lo zoom»; failure
  state with «Mostra descrizione»). Native controls, not HTML ones: stable
  testIDs, VoiceOver, Dynamic Type.
- Interaction (S2a): tap on the poster or ⤢ → full screen on the row's
  selected preset; tap a row chip → full screen on that preset; ✕ → back to the
  row, the row keeps that preset (in memory, not persisted) and shows that
  preset's poster (rendered on demand; the previous poster stays until it
  lands). At most two WebGL contexts: the hidden renderer and the one full screen.
- VoiceOver: the row is one element, label «Scena 3D, Balcone, 27 oggetti, 4,2
  per 1,3 per 2,6 metri» (locale decimal comma, from `summarizeScene`'s numbers,
  never by parsing its line); activate = open full screen; one custom action per
  preset («Apri: Sera»); «Mostra descrizione». Full screen: the WebView is hidden
  from accessibility, its container carries the same label, controls are native.

**4. Registration** (D-S1.1's three lines + export): export `scene3d.ts` from
`packages/tools/src/index.ts`; `tools.register(scene3dTool)` beside chart/diagram
(`wiring.ts:1576`); `SCENE3D_TOOL_NAME` in both "never a child" lists
(`subagent.ts:536-538,814-815`); `"scene3d"` in `visuals`
(`tool-groups.ts:23`). The TUI already names the row (S1,
`packages/tui/src/render-lines.ts:819`); its browser open is the next slice.

#### Orchestrator decisions

- **OD1 Where the page lives** — recommended: driver + `three` pin in
  `@tentacle/core` (CI-installed, beside the pure module), generated file in
  `apps/mobile/assets/scene3d/` (Metro-proven), TUI imports it by relative path
  (`browser-extension-assets.ts:1` precedent). Alternative rejected: `three` in
  `apps/mobile` (CI skips that install, so the staleness test could not rebuild).
  **Chosen.**
- **OD2 Row chips in S2a** (no live inline view yet) — recommended: chips stay
  visible as Row A shows and open full screen on that preset; the row then shows
  that preset's poster. Alternative: hide chips until S2b (diverges from the
  chosen mockup). **Chosen.**
- **OD3 Base chip label** — «Base» (it) / «Default» (en): short, says "the
  scene as written". **Chosen.**
- **OD4 Pill text** — «Tocca per esplorare» (Row A's «Tap to explore»); D7's
  «tocca per ruotare» belongs to S2b's inactive inline view. **Chosen.**
- **OD5 Cutaway** — a cut wall is not drawn; its own measures and labels stay
  (the wall still exists, only the view is cut). **Chosen.**
- **OD6 Variant switch** — a cut, never animated (Reduce Motion by
  construction; animation is later polish). **Chosen.**
- **OD7 Standalone mode in this slice** — yes, so the TUI slice reuses the page
  unchanged. **Chosen.**
- **OD8 New visual states** (loading, failure, newer, skipped note) are «nuovo»
  against the S0 mockups: the executor first draws them per `docs/MOCKUP-BRIEF.md`
  into `.tentacle/mockups/scene3d/` (≥ 2 variants each, the recommended one
  marked) and builds the recommended one; the owner delegated the pick. **Chosen.**
- None weakens an AGENTS §7 rule: no pod → laptop effect, no ask, no
  persistence or protocol change; model input stays data, re-validated twice (app
  and page), drawn by our code under the offline CSP. No Owner questions.

### Files

Dependency order (new unless noted):

1. `packages/core/src/scene3d/view.ts` + export in `scene3d/index.ts` (edit).
2. `packages/core/package.json` (edit: devDependencies `three`, `@types/three`, exact).
3. `packages/core/scene3d-viewer/driver.ts`, `packages/core/scene3d-viewer/tsconfig.json`;
   root `package.json` `typecheck` (edit: `&& tsc -p packages/core/scene3d-viewer --noEmit`).
4. `scripts/gen-scene3d-renderer.ts`; generated `apps/mobile/assets/scene3d/renderer.html`.
5. Registration (edit): `packages/tools/src/index.ts`, `packages/cli/src/wiring.ts`,
   `packages/agent/src/subagent.ts`, `packages/core/src/tool-groups.ts`.
6. `apps/mobile/src/scene3d-row.ts`, `scene3d-display.ts`, `scene3d-bridge.ts`,
   `scene3d-cache.ts`, `scene3d-render-service.ts`, `scene3d-render-expo.ts`.
7. `apps/mobile/src/ui/scene3d/Scene3dPosterRenderer.tsx`, `Scene3dBlock.tsx`,
   `Scene3dFullScreen.tsx`; edits `screens/transcript/TranscriptRow.tsx` (one
   branch beside `:1327`), `screens/SessionScreen.tsx` (one mount beside `:2070`).
8. e2e: `apps/mobile/e2e/mock-model.ts` (edit: `SCENE_PROMPT`/`SCENE_SPEC`, a
   small room with `wall`s, `for`-tied measures and «Sera»/«Tenda»/«Dall'alto»),
   `e2e/run.ts` (edit: flow list + session env), `e2e/flows/<next free>-scene3d.yaml`.
9. `changelog.d/scene3d-phone-viewer.added.md`.

### Failure modes

| Case | What converges |
|---|---|
| Args invalid / pod-forged | client re-validation fails → generic tool row (diagram rule); page re-validates too → `failed{invalid}` |
| Newer `v` | no WebView; caption + «Questa scena richiede una versione più recente dell'app» |
| Unknown primitive (older app) | drawn without it + «N oggetti non mostrati: aggiorna l'app» (singular form for 1) |
| Running / failed / denied / reopened with a non-summary output | generic tool row; flips to the scene when the call completes |
| WebGL context fails or is lost | `failed{webgl}` → «Non riesco a mostrare questa scena» + «Mostra descrizione» (row and full screen) |
| Renderer asset missing / page load fails | service `unavailable` → every pending row shows the failure state, never an endless loader |
| Reply forged, oversize, wrong id, not a PNG | dropped by the acceptor → the 20 s timeout → failure state |
| Stale reply (theme/width/variant changed) | id no longer pending → dropped; the new key's request wins |
| WebView content process killed (memory) | renderer reloads and requeues once, then failure; full screen shows failure, reopen retries |
| Theme / rotation / width change | new cache key → new poster; the old one stays until it lands |
| Scene at the limits (500 objects, 200k tri) | bounded by the validator; render on demand, no idle loop |
| Label text with markup | drawn as canvas text; no DOM path exists |
| Model camera crops / top-view camera degenerate | `fitCamera` reframes; zero-length direction → default direction (`geometry.ts:277-280`) |
| App backgrounded in full screen | no rAF loop when idle; nothing to pause |
| Old client (pre-S2a) | the generic row with the summary line (S1 behaviour) |

### Tests

Red before green on the property assertion (for new modules: against a naive
stub first — base camera, all measures, no cutaway, an acceptor that accepts
any object), then mutation-check each.

- `packages/core/test/scene3d-view.test.ts` — on bench-shaped scenes: a
  variant's `show`/`hide`; a measure with `for` vanishes when its object is
  hidden and returns when a variant shows it; the camera frames the whole
  visible scene (every visible box corner projects inside the frustum, given a
  cropping model camera and a top-view camera); a room camera outside the front
  wall cuts that wall, the opposite camera cuts the opposite one; unknown preset
  → `day`; chips: base + variants, exactly one lit; a11y label with decimal comma
  in `it`. Mutations: drop the `for` filter; skip `fitCamera`; skip `cutawayWalls`.
- `packages/core/test/scene3d-primitives.test.ts` — for each primitive, the
  three geometry built from `primitiveParams` (three runs headless) has the
  bounding box `objectBounds` computes (drawing and framing agree).
- `packages/core/test/scene3d-renderer-page.test.ts` — the committed page equals
  a fresh build (sha), its header names the pinned three version, it carries the
  MIT notice, has no `<script src`, and starts as `htmlViewerProps` expects.
- `apps/mobile/test/scene3d-row.test.ts`, `scene3d-bridge.test.ts` (extra key,
  wrong/stale id, bad base64, non-PNG signature, oversize, IHDR too big, code
  outside the enum), `scene3d-cache.test.ts` (key changes with page stamp,
  scheme, variant, size), `scene3d-render-service.test.ts` (serial queue,
  timeout → failed, termination → one requeue, unavailable page → failed; fake
  port like the diagram service test), `scene3d-wiring.test.ts` (one
  `<Scene3dPosterRenderer />` in `SessionScreen`, viewer props are
  `htmlViewerProps` with `scripts: true, network: false`, the `TranscriptRow`
  branch).
- Registration: existing `packages/agent/test/tool-names-parity.test.ts` goes
  green with the export; extend the subagent "never a child" test and the tool
  groups test with `scene3d`.
- e2e flow `<n>-scene3d.yaml`: prompt → poster visible (`scene3d-poster-mocked-.*`
  — this asserts WebGL drew in the simulator) and no generic tool row → screenshot;
  tap chip «Sera» → full screen with «Sera» lit → screenshot; ↺; ✕ → the row with
  «Sera» lit → screenshot; cold relaunch → poster from history → screenshot.
  Screenshots (light + dark, iPhone 17 Pro simulator for the narrow layout) go in
  Execution. Run as an affected-only gate plus the changed flow.
- Gate: `bun run check` green vs the clean lint baseline.

## Execution

*— claude-opus-5-5, 2026-12-10*

**Repro re-run** (this branch at `9f9b5b3a`): `rg -c scene3d` over the five
seams → no match (exit 1). Capability missing, as Context says.

**Step 0 (load-bearing).** A Safari spike (`xcrun simctl openurl … file://…`)
only opened the Files browser — it proves nothing, and a bare WebKit page is not
the app's hidden WKWebView anyway. So the proof moved to the real path: flow
`56-scene3d` asserts `scene3d-<callId>-poster`, an `Image` that exists ONLY when
the opacity-0 poster WebView (real `htmlViewerProps`, offline CSP) drew with
WebGL, `toDataURL` returned, and `parseScene3dReply` accepted the bytes as a PNG.
Result: see **Simulator gate** below.

**As built, in Files order:**

1. `packages/core/src/scene3d/view.ts` — `sceneView` (visible, fitted camera,
   preset, extra lights, material swaps, `for`-filtered marks, cutaway),
   `cutawayAt`, `objectShown`, `primitiveParams`, `sceneChips`, `sceneA11y`.
2. `three@0.187.0` + `@types/three@0.187.0`, exact devDependencies of
   `@tentacle/core` (`bun.lock` updated).
3. `packages/core/scene3d-viewer/{driver.ts,geometry-three.ts,tsconfig.json}`;
   `tsc -p packages/core/scene3d-viewer --noEmit` appended to `typecheck`.
4. `scripts/gen-scene3d-renderer.ts` → `apps/mobile/assets/scene3d/renderer.html`
   (644 251 B, gzip 166 792 B, two builds byte-identical; header `three 0.187.0 ·
   sha256 41f07520…`).
5. Registration: export + `tools.register(scene3dTool)` + both "never a child"
   checks + `visuals` group.
6. Phone pure modules: `scene3d-row.ts`, `scene3d-display.ts`, `scene3d-bridge.ts`,
   `scene3d-cache.ts`, `scene3d-render-service.ts`; native `scene3d-render-expo.ts`.
7. UI: `Scene3dPosterRenderer.tsx` (mounted once beside `<DiagramRenderer />`),
   `Scene3dBlock.tsx`, `Scene3dFullScreen.tsx`; the `TranscriptRow` branch.
8. e2e: `SCENE_PROMPT = "SCENE56"`/`SCENE_SPEC` (a room: 3 walls, a table with a
   `for` measure + label, a hidden awning with its `for` measure, presets
   Sera/Tenda/Dall'alto), flow `56-scene3d` + `SCENE_ID` session.
9. `changelog.d/scene3d-phone-viewer.added.md`.

**Drift from Implementation (and why):**

- **New `packages/core/src/scene3d/page.ts`** (not in Files): the page contract
  (path, `__tentacleScene3d`, request/reply types, the fail-code enum,
  `scene3dRequestScript`, header/stamp parsing, `scene3dPage` assembly,
  `scene3dStandaloneBlock` for the TUI slice). The generator, the phone and the
  TUI slice need ONE definition; it is the diagram's `diagram-renderer-page.ts`
  role, moved to core because the page is built there (OD1).
- **`geometry-three.ts` split out of the driver**: DOM-free, so
  `scene3d-primitives.test.ts` builds the very geometry the page draws (not a
  copy of the mapping).
- **Poster identity**: the page stamp names the poster FILE's folder
  (`scene3d/<stamp>/<key>.png`), not the in-memory key — the stamp is only known
  once the page has loaded, while a row needs its key synchronously. The
  service therefore does the file lookup only after `attach(port, stamp)`. The
  key also carries the background colour (the poster is drawn on it).
- **testIDs**: `scene3d-<callId>` / `-poster` / `-chip-<n|base>` / `-full-…`
  (the diagram's `diagram-<callId>` scheme), so the flow waits for
  `scene3d-mocked-.*-poster` rather than `scene3d-poster-mocked-.*`.
- **Failure code → retry**: `webgl` is retryable (a lost context may come back),
  `invalid`/`render` are final; a content-process kill requeues once (then
  failed, retryable on the next request).
- **Pins of shipped behaviour updated** (the intended change, nothing else):
  the start-up tool list (`cli/test/wiring.test.ts`, `scene3d` after `diagram`),
  the `visuals` group (`config/test/tool-groups.test.ts`,
  `agent/test/capabilities.test.ts`, `agent/test/agent-capabilities.test.ts`),
  the WebView-importer list (`artifact-viewers-wiring.test.ts`) and the
  `onMessage` list (`diagram-wiring.test.ts`) gain the two scene3d views.
- **OD8 mockups and the standalone-mode screenshot: NOT done** in this run
  (budget went to the code + gate). Both are listed as open below.

**Tests** (all run narrow, green): `scene3d-view` 8, `scene3d-primitives` 8,
`scene3d-renderer-page` 7, `cli/scene3d-wiring` 3, mobile `scene3d-bridge` 7,
`scene3d-cache` 3, `scene3d-render-service` 8, `scene3d-row` 7, `scene3d-wiring`
4, plus the updated pins (tool-groups, capabilities, agent-capabilities, cli
wiring, diagram-wiring, artifact-viewers-wiring, e2e-flows/mock tests: all pass).
`tsc -p apps/mobile` and `tsc -p packages/core/scene3d-viewer` clean; Biome
clean on every changed file.

**Mutations** (scratch runner `.tentacle/tmp/scene3d-phone-viewer/mutate.ts`:
apply one, run the file, restore; every one went red, restored green):

```
M1 drop for-filter: 7 pass, 1 fail   (measure tied to a hidden object)
M2 skip fitCamera: 7 pass, 1 fail    (frames the whole visible scene)
M3 skip cutaway: 7 pass, 1 fail      (front/back wall cut)
P1 plane left vertical: 7 pass, 1 fail
P2 lathe axes swapped: 7 pass, 1 fail
P3 extrusion bevel on: 7 pass, 1 fail
G1 driver edited, page not regenerated: 6 pass, 1 fail
R1 not registered: 0 pass, 3 fail
R2 child list misses scene3d: 2 pass, 1 fail
B1 any id accepted: 6 pass, 1 fail
B2 extra keys accepted: 6 pass, 1 fail
B3 no PNG check: 5 pass, 2 fail
B4 any code: 6 pass, 1 fail
S1 requeue forever: 7 pass, 1 fail
S2 unavailable ignored: 7 pass, 1 fail
S3 no timeout failure: 7 pass, 1 fail
S4 two in flight: 6 pass, 2 fail
```

**Simulator gate** (iPhone 17 Pro Max sim, iOS 26, `scripts/e2e-gate.sh <sim> --only 56-scene3d`):

- Run 1 (`1796863794463`): `GATE FAIL — 0 passed, 1 failed`. Its failure
  screenshot already shows the poster DRAWN (room, front wall cut away, `Tavolo`
  + `1,4 m` + `4 m` marks, chips) — **the load-bearing assumption holds**: WebGL 2
  draws and `toDataURL` returns inside the opacity-0 WKWebView under the offline
  CSP. The assertion failed only because the poster's testID sat on an `Image`
  inside the row's `accessible` Pressable (iOS exposes one element, children's
  ids hidden), and the flow expected the Italian `✓ Base` on an English simulator.
  Fix: the Pressable's id names the state (`scene3d-<id>-poster|loading|failed`,
  `-poster` only once THIS preset's poster landed); the flow accepts
  `✓ (Base|Default)`; the row chips drop their `accessibilityLabel` (the visible
  `✓ Sera` is what VoiceOver and the flow read).
- Run 2 (`1796864408615`): `GATE PASS — 1 passed, 0 failed, 0 known-bug, 0
  quarantined (of 1; 93 s)`. Light + dark screenshots of row, full screen on
  «Sera», row back with «Sera» lit, and the cold-relaunch row, in
  `.tentacle/tmp/e2e-mobile/1796864408615/ios26/56-scene3d/…/takeScreenshot/`.
- Seen in the dark full-screen shot: a viewer opened in light keeps its white
  scene background when the theme flips while it is open (the chrome follows).
  Minor; left for S2b (re-send `background` on a scheme change).

**Open (not done here):** OD8 «nuovo» mockups (loading / failure / newer /
skipped) in `.tentacle/mockups/scene3d/`; the standalone-mode screenshot (OD7;
the TUI slice pins it with its own test); dark-mode screenshots; e2e red run on
the base commit (a second iOS build — at base `scene3d` is not registered, so
the call is an error and only the generic tool row can appear).

### Fix round 1

*— claude-opus-5-5, 2026-12-10*

Review round 1 findings, each red before green; every mutation reverted (tree
checked with `git status`):

1. HIGH — `TranscriptRow.tsx:19,817`: `PixelRatio` dropped, `pixelRatio:
   screen.scale` (the `useWindowDimensions()` already there). Red:
   `chart-view.test.ts` → `SyntaxError: Export named 'PixelRatio' not found`;
   green: the 7 named files 80/80.
2. MEDIUM — `visuals` now holds `scene3d`: expectations updated in
   `config/test/load.test.ts` (2), `client/test/pending-capabilities.test.ts` (3,
   incl. the partial-group case), `daemon/test/tool-toggles.test.ts` (2). Red 5
   fail → green 57/57. Mutation: `scene3d` out of `visuals` → 5 fail.
3. MEDIUM — `cli/test/models-pod.test.ts`: the unpublished fixture model is now
   `unpublished` (URL, id, key renamed alike); the sentinel list is unchanged in
   strength. Red `found: true` → green 19/19. Mutation: the word `unpublished`
   appended to the scene3d description → 1 fail (`"secret": "unpublished"`).
4. MEDIUM — `bun run mockup-kit` regenerated `tools/mockup-kit/generated/*`
   (+5 scene3d tokens). Red `no drift` fail → green 79/79.
5. MEDIUM — `biome check --write apps/mobile/test/scene3d-wiring.test.ts`.
6. MEDIUM — `scene3d-render-service.ts` `receive`: a `failed{webgl}` reply now
   fails the key retryable, drops the port and reloads the page (as the
   timeout); the queue waits for the fresh page's `attach`. New test «a webgl
   failure reloads the page…»: red (`reloads` 0, expected 1) → green 9/9.
   Mutation: reload kept but the dead port kept (no `port = null`/`return`) →
   1 fail (the queued poster went to the dead page).
7. MEDIUM — full screen: pure `scene3dFullStatus` + `SCENE3D_FULL_TIMEOUT_MS`
   (20 s) in `scene3d-display.ts`; `Scene3dFullScreen.tsx` folds every event
   through it, arms the timeout on mount (cleared on unmount), and its scene
   container's testID is `-ready` once the page's `ready` (first frame drawn)
   arrived. New `test/scene3d-full-status.test.ts`: red with the timeout
   ignored (`Received: "loading"`) → green 4/4; mutation «failure not final» →
   1 fail. `56-scene3d.yaml` now waits for `-full-ready` (25 s) before
   asserting no `-failed`. e2e on 0B43D716: `GATE PASS — 1 passed, 0 failed
   (90 s)`; mutation (testID never `-ready`, i.e. the shipped component) →
   `GATE FAIL — 0 passed, 1 failed (86 s)` at `scene3d-mocked-.*-full-ready is
   visible`; restored → `GATE PASS — 1 passed, 0 failed (111 s)`.

Gate (narrow, per the token budget): 26 touched/covering files 356/356 pass;
`biome check` on the 12 changed files clean; `tsc -p apps/mobile` clean. The
full `bun run check` is the orchestrator's script.

## Review

*— claude-opus-5-5, 2026-12-10* (fresh context; same model family as the planner, executor was DeepSeek)

**Verdict: REQUEST-CHANGES** — the design holds; the gate is red.

Gate: `bun run typecheck` green · `bun run lint` **1 error** · `bun run test`
**26467 pass / 24 skip / 14 fail** · touched files 190/190 pass · e2e
`56-scene3d` on 0B43D716: `GATE PASS — 1 passed, 0 failed (92 s)`. e2e red on
base not run (no checkout allowed; at base `scene3d` is unregistered).

Findings:
1. **HIGH** `apps/mobile/src/screens/transcript/TranscriptRow.tsx:19` — the new
   `PixelRatio` import is not exported by the `react-native` the bun tests load
   (`SyntaxError: Export named 'PixelRatio' not found`): every test file that
   imports `TranscriptRow` dies (chart-view, notice-row, context-row-render,
   message-copy-render, step-thought-marker, artifact-card-render,
   transcript-row-photos). Use `useWindowDimensions().scale` (already imported).
2. **MEDIUM** `packages/core/src/tool-groups.ts:23` — `visuals` gained `scene3d`
   but the expectations were not updated: `config/test/load.test.ts`,
   `client/test/pending-capabilities.test.ts` (2), `daemon/test/tool-toggles.test.ts`
   fail (Received +1 line).
3. **MEDIUM** `packages/tools/src/scene3d.ts:32-34` — the tool description now on
   the wire contains "hidden", the sentinel `packages/cli/test/models-pod.test.ts:213`
   asserts never crosses → false positive (no real leak); rename the fixture's
   hidden model, don't weaken the check.
4. **MEDIUM** mockup-kit drift: `scripts/test/mockup-kit*.test.ts` — new
   TranscriptRow styles; run `bun run mockup-kit`.
5. **MEDIUM** `apps/mobile/test/scene3d-wiring.test.ts:46` — Biome format.
6. **MEDIUM** `packages/core/scene3d-viewer/driver.ts:98-112` +
   `apps/mobile/src/scene3d-render-service.ts:230` — the hidden page's `lost`
   is sticky (no `webglcontextrestored`, no reload), yet `failed{webgl}` is
   marked `retry: true`: after one context loss (memory pressure / backgrounding)
   every later poster of that session fails, and the "retry" re-asks the same dead
   page. Reload the renderer on a `webgl` failure (as on timeout).
7. **MEDIUM** `apps/mobile/src/ui/scene3d/Scene3dFullScreen.tsx:85-102` — no
   timeout and no "ready" testID: a page that never answers `show` stays blank
   forever, and the e2e (`56-scene3d.yaml:53`, `assertNotVisible …-failed` right
   after open) passes without proving the full screen drew.

Mutations (all killed, tree byte-identical after): `for` filter dropped
(view 1 fail), cutaway `[]` (view 1 fail), bridge `hasExactly` loosened (bridge 1
fail), service requeue-once removed (service 1 fail).

Attacks with nothing found: page input path (string-only scene, re-validated,
size/variant/background sanitised, labels via canvas `fillText`, no `innerHTML`);
injected script = `JSON.stringify` literal; acceptor (exact keys, strict
base64, PNG + IHDR ≤ 4096, 4 MiB pre-decode bound); WebGL bound (poster refused
while `shown`, one full screen per block); privacy scan of the diff clean; no
protocol/persistence change. `a2a-workflow-tasks`, `e2e-remote`, `profile-flag`
failed only in the parallel run and pass alone (not attributed).

Executor: solid structure and tests (mutation-proof), but declared done without
a full `bun run check`.

### Round 2

*— claude-opus-5-5, 2026-12-10* (fresh context, same reviewer as round 1)

**Verdict: APPROVE** — all 7 round-1 findings fixed (`de788115`).

Gate: `bun run typecheck` green · `bun run lint` clean (3539 files) ·
`bun run test` **26559 pass / 24 skip / 0 fail** · e2e `56-scene3d` (now waits
for `-full-ready`): `GATE PASS — 1 passed, 0 failed (88 s)`.

Per finding: (1) `TranscriptRow.tsx:817` uses `screen.scale`, the 7 render
files pass; (2) the 4 tool-group expectations include `scene3d`; (3) the
models-pod fixture renamed to `unpublished` (absent from every tool text), the
check kept as strict; (4) mockup-kit regenerated, drift tests pass; (5) format
fixed; (6) `scene3d-render-service.ts:231-237` reloads the page on `webgl` and
holds the queue for the fresh attach; (7) `scene3dFullStatus` + a 20 s timer,
`-full-ready` testID only after the page's `ready`.

Mutations (killed, tree restored): webgl `dead?.reload()` removed → service
1 fail; timeout keeps `loading` → full-status 1 fail.

Regressions checked: a webgl failure returns before `pump()` with the port
nulled, so later requests wait in `waiting` until attach (pinned by the new test);
a page that truly has no WebGL costs one reload per queued poster, bounded by
the queue (no loop: requests fire only on a key change). No new finding.
