# feat/web-inline-visuals — Charts, diagrams, 3D scenes and images inline in the web conversation

> **Status:** implementation (APPROVED 2026-12-10, owner delegated the details)
> **Branch:** `feat/web-inline-visuals`
> **Type:** feat · **Size:** M · **Blast:** contained (apps/web; the phone's pure modules are imported unchanged, plus ONE additive line in the diagram page's driver — OD3) · **Suited:** Opus; standard in-context Review (no §7 invariant touched: no pod→laptop capability, no wire/persistence change; the CSP gains two exact hashes, scene3d's OD2 precedent)
> **Changelog:** `changelog.d/web-inline-visuals.changed.md` — «Charts, diagrams, 3D scenes and images now appear inside the web conversation, at the column width where the tool result arrived — no card, no side panel — like on the phone.»

## Context

*— claude-sonnet-5-5, 2026-12-10*

Owner 2026-12-10 21:00: «tutta la parte visual, grafici, 3D, charts ecc. deve stare nel centro della conversazione dentro la pagina, e non in una card a parte — proprio integrati nella conversazione, come succede oggi su mobile».

State on `main` (verified):
- Only scene3d draws on the web: `renderRow` (`apps/web/src/screens/Session.tsx:174-185`) sends every tool row to `TranscriptTool`, which picks the scene row for scenes and `ToolRow` (a bordered `<details>`, `transcript/Rows.tsx:70-101`) for everything else (`transcript/Scene3dRow.tsx:63-74`). A `chart` or `diagram` call, and a presented image, therefore show as a collapsed «chart ✓» tool line — the text, not the picture.
- The scene row itself is not inline at the column width: `.s3-row` is `max-width: 600px`, left-aligned inside the 1040 px wide lane (`styles.css:919-924`, `scene3d-web.ts:22` `WEB_SCENE3D_WIDTH = 600`), so it reads as a small block beside empty space.
- The phone already does all of it, as pure modules: a chart takes the row's place with only its title (`apps/mobile/src/chart-row.ts:1-10`, `chartRowView` `:80-`, `TranscriptRow.tsx:744-768`), a diagram likewise (`diagram-row.ts:1-17`, `TranscriptRow.tsx:775-`), a scene via `scene3dRowView`. Presented artifacts carry `ArtifactMeta` (kind `image`, `packages/protocol/src/artifact.ts:57-58`) and are read with `artifact/read` (`RemoteClient.readArtifact`, `packages/client/src/remote-client.ts:3543`).
- The web already groups chart rows as blocks (`isBlockRow` = artifact or `chartRowSpec`, `mobile/src/tool-steps.ts:1299-1301`; `isWebBlockRow` adds scenes, `scene3d-web.ts:48-50`), so they are never folded into «Ran N tools» — only their drawing is missing.

**Repro (feature missing):** `bun test apps/web/test/scene3d-render.test.ts` shows the scene row only; rendering a `chart` tool row through `TranscriptTool` (`renderToStaticMarkup`) yields the generic `<details class="tool …">` and no `<svg>` (to be pasted by the executor, with the date, in Execution). The mockup `.tentacle/mockups/web-v2/A.inline.html` is not in this worktree (`.tentacle/` is gitignored); the executor takes it from the main checkout, and the doc's screenshots replace it.

## Implementation

*— claude-sonnet-5-5, 2026-12-10*

### Load-bearing assumption

**The phone's pure view-models are reusable on the web unchanged, so the web adds only elements, not decisions.** Proved: `apps/web` already imports `chartLang` (`scene3d-web.ts:16`), `scene3dRowView`, `isBlockRow` and `theme.ts` palettes from `apps/mobile/src` (`scene3d-web.ts:16-23`); `chartRowView(tool, {width, fontScale, locale, palette, labels})` returns a `ChartLayout` of plain shapes (`chart-row.ts:80-`, cache `:60-`) and `diagramRowView` a validated source + render key (`diagram-row.ts:101-`); neither needs a React Native import in the `*-row.ts` / `chart-layout*.ts` / `diagram-*.ts` modules (the `forbid-native` build rule, `apps/web/test/forbid-native.test.ts`, is the test that decides this, and runs in the gate). The one place a phone module IS native-shaped is the diagram page's driver, which posts through `window.ReactNativeWebView` (`diagram-renderer-page.ts:43-47`): OD3.

### Preconditions

- Lanes: `rowLane` (`block-lane.ts:25-40`) puts tools in the wide lane (≤ 1040 px, `WIDE_MAX_PX`); prose is ≤ 720 px with the SAME left edge (`laneCss`, `block-lane.ts:67-71`). Components map a lane to a class (`LANE_CLASS`).
- Grouping needs nothing new: charts are already blocks; a diagram and an image row must be added to `isWebBlockRow` (`scene3d-web.ts:48`) so a run of tools is not folded around them (as for scenes, OD9 of web-scene3d-view).
- CSP: `default-src 'none'`, `img-src 'self' data:`, scripts only `'self'` + `'wasm-unsafe-eval'` + the scene3d page's exact hash (`apps/web/build/harden.ts:68-78`); the Caddy header repeats it and a test pins them equal (`apps/web/test/harden.test.ts:86-93`). `img-src data:` already admits an SVG/PNG data URI: an `<img>` runs no script.
- `sha256Bytes` is set on the web client (`web-session.ts:143`), so `RemoteSession.readArtifact(meta)` works in the browser and verifies the bytes against `meta` (`remote-session.ts:1087`).
- Read-only grants: whether `artifact/read` is inside a web grant's allowed methods is NOT verified here; the executor checks it first (daemon grant scope). Either answer is safe — a refused read renders the generic row (Failure modes); this task adds no method to any grant.

### Design

**OD1 — One lane for every visual: the PROSE column (≤ 720 px, the shared left edge). Recommended, taken.** «Nel centro della conversazione, al column width»: the conversation reads at ≤ 720 px; a 1040 px chart under 720 px of text looks like a different surface, and a 600 px left block (today's scene) looks like a stray. `block-lane.ts` gets `VISUAL_LANE: Lane = "prose"` and `rowLane` returns it for a visual tool row; `.s3-row`'s own `max-width: 600px` is deleted (`styles.css:923`). Below 800 px the column is the window minus its padding, so the same CSS gives full width. Rows have NO border, background or radius (the scene box keeps only its poster and glass buttons; the existing `.s3-box` background is the page colour).

**OD2 — Charts: the phone's layout drawn as inline `<svg>`. Recommended, taken.** `transcript/ChartRow.tsx` (dumb) renders `chartRowView` output: caption (title only, owner rule `chart-row.ts:4-8`), hero, the SVG of the `ChartLayout` (paths, dots, texts, legend), tokens from `chartTokensFor`. Width = the column's measured width (a `ResizeObserver` quantised to 8 px so a resize never re-lays-out per pixel; `fontScale: 1`), the layout cache (`chart-row.ts:60-`) handles repeats. Chart typography is mono, as on the phone. `Grafico | Tabella` toggle uses `tableView` (`chart-interact.ts:57`); the table reuses the web's `Table`. Colours come from the phone's `paintColor`/`textColor` (`chart-row.ts:73,78`) — never hue alone (owner colour-blind rule; the layout already carries glyph/dash per series, `SeriesGlyph`'s data). A spec that does not re-validate, or an `error`/`denied` call, stays the generic row (`chartRowView === null`). Deliberately out (debt): scrub, tap-to-full-screen, appear animation.

**OD3 — Diagrams: the mermaid page in ONE hidden sandboxed frame, drawn as an inert `<img>`. Recommended, taken.** Same shape as the scene3d poster host (`Scene3dRow.tsx` `Scene3dPosterHost`): `transcript/DiagramRow.tsx` + a `DiagramRenderHost` (mounted once a drawing diagram row exists) holding `virtual:diagram-page` (a lazy chunk like `virtual:scene3d-page`, `vite.config.ts:35-48`) in `<iframe sandbox="allow-scripts" srcdoc>` and speaking to the phone's `createDiagramRenderService` (`diagram-render-service.ts:92`, memory cache only — the web persists nothing, `no-persist.test.ts`). The result SVG is shown as `<img src="data:image/svg+xml;…">`: scripts never run in an `<img>`, so a hostile SVG is inert (the phone's «scripts off» display, `diagram-display.ts:1-8`), and no `innerHTML` is used. Mermaid runs `securityLevel: "strict"` (`diagram-renderer-page.ts:62`). Box: `diagramInlineBox(render, columnWidth)` (never upscales, cap `DIAGRAM_INLINE_MAX_HEIGHT` 420, `diagram-display.ts:15,28`); a clipped diagram fades its bottom and a click «Show all» expands it IN PLACE (no overlay). A failed render shows the source in a `<pre>` (T6.2, `diagram-display.ts:60-64`); running/failed/forged → generic row (`diagramRowView === null`).
  - **Page + CSP.** The renderer page is already a committed generated file (`apps/mobile/assets/diagram/renderer.html`, header names mermaid 11.17.2). `harden.ts` generalises `scene3dCspHashes` to `pageCspHashes(page)` (still ONE bare `<script>` and ONE `<style>`, still fails on a hand-edited page) and `webCsp` takes both pages' exact hashes (`script-src 'self' 'wasm-unsafe-eval' <scene3d> <diagram>`; never `'unsafe-inline'`/`'unsafe-eval'`); `deploy/Caddyfile.web` repeats the line, pinned equal by the existing test.
  - **Bridge.** The page's driver posts via `window.ReactNativeWebView.postMessage` and is called through `window.__tentacleDiagram` (`diagram-renderer-page.ts:43-47,92-93`). The hash forbids a host shim, so the driver gets ONE additive change: `bridge = window.ReactNativeWebView || { postMessage: (m) => parent.postMessage(m, "*") }` and a `message` listener that calls the global with the parsed request when there is no RN bridge; the page is regenerated (`apps/mobile/scripts`' generator), and a phone test pins that the RN path is byte-identical in behaviour. The host accepts a reply ONLY from its own frame's `contentWindow` with its request id (`frameReply` pattern, `scene3d-web.ts`).

**OD4 — Images: presented image artifacts, inline, from `artifact/read`. Recommended, taken.** A tool row whose `artifact` meta is kind `image` (`artifactKindOf`, `artifact.ts:109`) and `png|jpeg|gif|webp` by SNIFFED BYTES (never the MIME the daemon says; the same `sniffImageType` the web attachments use) is read once (`RemoteSession.readArtifact(meta)`, verified against `meta`), turned into a `data:` URI and drawn as `<img>` at the column width, `max-height: 520px; object-fit: contain`, alt = the artifact title. Cap: 8 MiB of bytes (bigger → generic row, which keeps the download-less card text). `svg`/`html`/`pdf` artifacts are NOT inline (an SVG/HTML artifact is untrusted markup: stays the generic row). One read per `callId` (memory map, dropped with the page). The user's OWN attached images keep their `[image: name]` line in the bubble (no bytes come back from the daemon; nothing to draw).

**OD5 — Scene3d: the same viewer, widened to the column.** `WEB_SCENE3D_WIDTH` 600 → 720 so the poster is crisp at the column's full width (`scene3d-web.ts:22`, a new poster cache key, memory only); the box keeps 4:3 with `max-height: 70vh`; chips and glass buttons unchanged; the `⤢` full-window overlay stays (it is the viewer's own feature, not a card).

**Core user journey (AGENTS §8).** The model calls `chart` (and `diagram`, `scene3d`, presents an image) in a turn on the daemon → the web client (browser grant over the relay) receives the tool updates → the page draws each visual in the column where the call sits, between the surrounding prose; the phone attached to the same session shows the same rows. Cross-cutting rules crossed: the web grant (read-only vs chat — an image read refused), the CSP (no inline script), forward-compat (an unknown artifact kind → generic row), no persistence (caches in memory). One journey test in OD-Tests below.

### Files

In dependency order (all `apps/web` unless noted):
1. `block-lane.ts` — `VISUAL_LANE`, `rowLane` for visual rows; `laneCss` unchanged in shape.
2. `scene3d-web.ts` — `WEB_SCENE3D_WIDTH = 720`; `isWebBlockRow` also true for drawn diagrams and inline images (`isVisualRow`, pure: chart / diagram / scene / image → kind, `null` → generic).
3. `apps/mobile/src/diagram-renderer-page.ts` + generated `apps/mobile/assets/diagram/renderer.html` — the additive web bridge (OD3). The only non-web file.
4. `build/harden.ts`, `deploy/Caddyfile.web`, `vite.config.ts` (`virtual:diagram-page`), `src/virtual.d.ts`, `scripts/web-build.ts` — second page's hashes.
5. `src/visual-web.ts` (pure): `visualOf(row)` dispatch, column-width quantiser, image cap/sniff decision, diagram frame-reply acceptor, words.
6. `src/transcript/ChartRow.tsx`, `DiagramRow.tsx` (+ `DiagramRenderHost`), `ImageRow.tsx`; `Scene3dRow.tsx` (`TranscriptTool` dispatches through `visualOf`; lane class swap).
7. `src/screens/Session.tsx` — mount `DiagramRenderHost` like `Scene3dPosterHost` (`:194`).
8. `src/styles.css` — `.vis-*` rules; delete `.s3-row` `max-width`; `@media (max-width: 800px)` already shrinks the column.
9. `docs/feat/web-inline-visuals.md` (screenshots 1440/800 × light/dark), `changelog.d/web-inline-visuals.changed.md`.

### Failure modes

- **Spec forged / invalid / call failed or denied** → `*RowView === null` → the generic `ToolRow` with its text (never a blank row, never a silent drop).
- **Chart width 0 before layout** → `chartRowView` returns `null` for width ≤ 0 (`chart-row.ts:85`): the row renders its caption only until the first measure, then the chart (no flash of the generic row — the caption keeps the height reserved).
- **Mermaid page fails to load / times out** (`DIAGRAM_RENDER_TIMEOUT_MS` 8 s, `diagram-render-service.ts:25`) → the source in a `<pre>` under the caption (phone's T6.2); the next row retries the lazy import (`memoLoad`).
- **Hostile SVG from mermaid** → shown through `<img>`, inert; the frame is opaque-origin, replies accepted only from its own window with the request id.
- **Image: read refused (`artifact/read` outside the grant, `ArtifactUnavailable`, unknown kind from a newer daemon, over 8 MiB, bytes that sniff as non-image/SVG)** → generic row with the card text; one read per call, a failure is remembered for the page's life (no retry storm).
- **Disconnect mid-read / resync** → the read promise rejects → generic row; a reconnect re-renders the row from the same `callId` and re-reads once.
- **Resize / theme flip** → chart re-lays-out through the layout cache key (width+scheme); diagram re-renders under a new render key (`diagramCacheKey`); images unaffected (CSS).
- **Reduce Motion / dark** → no new animation is added; palettes come from the phone's light/dark tokens.
- **Version skew** → no wire change; an older daemon sends no `artifact` meta → no image row; an unknown artifact kind → `artifactKindOf` = `"other"` → generic.
- **CSP drift** → the generated page edited by hand fails the build (`pageCspHashes`) and `harden.test.ts`.

### Tests

Red on the current tree first (`TranscriptTool` renders `<details>` for chart/diagram/image rows; `.s3-row` is 600 px), green after; non-vacuity by mutation per line below. All with `renderToStaticMarkup` / pure unit tests; fakes: the existing `FakeWS`/daemon support in `apps/web/test/support/`.

- `visual-web.test.ts` (pure): `visualOf` classifies chart/diagram/scene/image/other; forged args, `error`/`denied`/running → `null`; image: sniffed type wins over claimed MIME, svg/html/oversize → `null`, cap boundary 8 MiB exact; width quantiser; frame-reply acceptor accepts only own window + id.
- `block-lane.test.ts`: every visual row is the prose lane, same left edge as prose (mutation: return `wide` → red).
- `chart-render.test.ts`: a `chart` tool row → an `<svg>` with the layout's marks, the title as caption, NO `<details>`, no border class; invalid spec → generic row; width ≥ 360 and ≤ 720 → svg `viewBox` width equals the column width (mutation: ignore width → red).
- `diagram-render.test.ts`: settled call → caption + placeholder until the (fake) renderer slot answers, then `<img src="data:image/svg+xml…">`, never `innerHTML`, no `<iframe>` inside the row; a failed render shows the source; a running call stays the generic row.
- `image-render.test.ts`: a fake `readArtifact` → `<img data:image/png…>` with `alt`, one read per call id across re-renders; refused read / SVG artifact → generic row.
- `scene3d-render.test.ts` (extend): poster requested at 720, `.s3-row` has no `max-width: 600px` (read from the CSS text), box ratio 4:3.
- `harden.test.ts` (extend): CSP has both pages' exact hashes, no `'unsafe-inline'`, Caddy line equal (existing test); a hand-edited diagram page throws.
- `apps/mobile` (diagram driver): the RN path is unchanged — with `window.ReactNativeWebView` set, replies go through it and `parent.postMessage` is never called; without it, through `parent.postMessage` (jsdom-free: the driver is a string run in a stub `window`).
- **Journey test `web-inline-visuals-journey.test.ts`** (real daemon support + the web client at its real boundary, `initialize` as the web declares it): a turn emits `chart`, `diagram`, `scene3d` and a presented PNG; the page's rendered rows, in order and interleaved with the assistant prose, contain an `<svg>`, a diagram `<img>`, a scene row, an image `<img>` — none inside a `<details>`, none in a panel/aside, all in the prose lane class; a second run with a read-only grant that refuses `artifact/read` shows the image row as the generic tool row and everything else unchanged. RED before the feature, kept running on later slices.
- Gate: `bun test apps/web` while iterating; before done `bun run check`.

Browser verification (executor, Chrome): screenshots at 1440 and 800 px, light and dark, of a conversation with prose → chart → diagram → scene → image, pasted as files under `docs/feat/web-inline-visuals/` and listed in Execution; the 800 px shots show full-width rows, the 1440 px ones the 720 px column with the shared left edge.

## Execution

*— claude-sonnet-5-5, 2026-12-10*

**Load-bearing check (re-run first): holds.** `bun test apps/web/test/forbid-native.test.ts` 2 pass; the `chart-row` / `diagram-row` / `chart-layout*` / `diagram-*` modules import no React Native.

**Repro (feature missing, before any edit).** On the branch's base, `TranscriptTool` sent every non-scene tool row to `ToolRow` (`transcript/Scene3dRow.tsx`), a `<details class="tool …">`. The red evidence is by mutation (below): with `visualKind` forced to `null`, the same tests that now pass fail (`chart-render` 4 red, journey 2 red, `visual-web` 1 red) — i.e. the pre-feature behaviour is the generic `<details>` row, no `<svg>`.

**As built, in order.**
1. `apps/mobile/src/diagram-renderer-page.ts`: the driver (OD3) — `bridge = window.ReactNativeWebView || parent.postMessage`, and, only without the RN bridge, a `message` listener (source must be `window.parent`, JSON with string `id`/`source` and `variables`). Page regenerated (`bun run apps/mobile/scripts/gen-diagram-renderer.ts`). Test `apps/mobile/test/diagram-driver-web.test.ts` (RN path untouched; web path).
2. CSP: `build/harden.ts` `diagramCspHashes`, `webCsp(scene3d, diagram)`; `scripts/web-build.ts`, `vite.config.ts` (`virtual:diagram-page`), `virtual.d.ts`, `deploy/Caddyfile.web` (line pasted from the pinned test); `harden.test.ts` extended.
3. `block-lane.ts` (`VISUAL_LANE`, `rowLane({visual})`), `scene3d-web.ts` (720, `visualKind`, `isWebBlockRow`), `visual-web.ts` (pure: image meta/cap/sniff/data URI, `createImageReader`, quantiser, `requestOfScript`, `svgDataUri`, words).
4. Rows: `transcript/ChartRow.tsx`, `DiagramRow.tsx` (+ `DiagramRenderHost`), `ImageRow.tsx`, `use-column-width.ts`; `Scene3dRow.tsx` (`TranscriptTool` dispatches by `visualKind`; scene lane class); `Session.tsx` (host + reader); `web-session.ts` (`readArtifact` on `WebSession`); `styles.css` (`.vis-*`, `.s3-row` max-width removed).
5. Tests: `visual-web`, `chart-render`, `diagram-render`, `image-render`, `web-inline-visuals-journey`, `block-lane`/`scene3d-web`/`scene3d-render`/`harden` extended; fixtures in `test/support/visual-fixtures.ts`. `changelog.d/web-inline-visuals.changed.md`.

**Drift from the Implementation (and why).**
- **The diagram page has TWO inline `<script>`s (mermaid, driver) and NO `<style>`**, not «ONE script and ONE style» (the plan's OD3 wording was wrong). `pageCspHashes` is therefore not a generalisation of the scene3d one: `diagramCspHashes` hashes both scripts, requires exactly two bare scripts, no `<style>`, and the second to be byte-equal to `DIAGRAM_DRIVER` (the hand-edit guard; the first is pinned by the existing mobile asset test). The CSP gains THREE script hashes in total (scene3d 1, diagram 2), no style hash.
- **`artifact/read` is NOT in `WEB_READ_METHODS` / `WEB_CHAT_METHODS`** (`daemon/src/web-allowlist.ts:25-47`): every web grant's image read is refused with `Unauthorized`, so on the real daemon the image row is the generic tool row today. Per the plan I added no method to any grant. The inline-image path is built and unit-proven through the reader's seam (`image-render.test.ts`), and the journey pins today's reality (image row generic on `chat` and `read`); it flips the day a grant admits the read. **Owner decision needed** (see Review hand-off): admit `artifact/read` (scoped to the granted session) in the web allowlist — a permission-surface change, so a separate task.
- A reconnect does not retry a failed image read (failure is remembered per reader, i.e. per page session); the plan's «re-reads once on reconnect» is not built.
- `DiagramRow` exports its page service (`diagramRenderService`) as the test seam, like the phone's.

**Mutations (each red, then reverted green).**
- `visualKind` never matches chart → `chart-render` 4 red, journey 2 red, `visual-web` 1 red.
- image sniff skipped → `visual-web` + `image-render` 2 red; cap `>` → `>=` → `visual-web` cap test red.
- `VISUAL_LANE = "wide"` → `block-lane` + `visual-web` + `chart-render` + journey 4 red.
- chart width ignored (fixed 600) → viewBox test red.
- `WEB_SCENE3D_WIDTH = 600` → `scene3d-web`/`scene3d-render` 3 red.
- diagram hashes dropped from `webCsp` → `harden` 3 red.
- driver always uses `parent.postMessage` → `diagram-renderer-page` (5 + asset) and `diagram-driver-web` red.

**Verified.** `bun test apps/web` + the three `apps/mobile` diagram test files: 248 pass / 0 fail. `tsc --noEmit -p apps/web` clean. `biome check` on the changed paths clean.

**Environment note.** This worktree had no `apps/mobile/node_modules`, so every `apps/web` test importing a phone module (e.g. the pre-existing `scene3d-web.test.ts`) failed to resolve `@tentacle/core`, `@noble/hashes`, `highlight.js`, `marked`, `zod`. I added gitignored symlinks under `apps/mobile/node_modules` (to the web app's / root `.bun` store) to run the tests. They are not tracked. `tsc -p apps/mobile` cannot be judged here (mobile's own deps absent).

**NOT verified (the task stays in `execution`).**
- **Browser verification and screenshots (1440/800 × light/dark) were not done**: no browser is reachable from this non-interactive session. The orchestrator/owner must do the one live use and add the shots to `docs/feat/web-inline-visuals/`.
- **Mermaid under the page's CSP is unproven in a real browser.** The sandboxed `srcdoc` frame inherits `style-src 'self' <scene3d style hash>`; mermaid injects `<style>` and style attributes while laying out, which that CSP blocks. If labels mis-measure, the fix is a style hash/`'unsafe-inline'` decision (a CSP change → owner). Foreign-object labels inside an `<img>` SVG (Safari/Firefox) is the same unverified point as scene3d OD1.
- `bun run check` was not run (the orchestrator's gate does); `protocol.json` untouched (no schema changed).

### Live browser check (10/12)

Headless Chrome (CDP driver), `bun run web:build` output, the REAL CSP meta from `dist/index.html`. Scratch harnesses under `.tentacle/tmp/web-inline-visuals/` (gitignored): `h.html` posts a real request (`flowchart LR`, 5 nodes) to the real diagram page in a `sandbox="allow-scripts"` `srcdoc` frame; `harness-visuals.html` is a temporary vite entry (built, then deleted from the tree) that mounts the real `Session` screen on a fake `WebSession` whose transcript holds user/assistant rows, `chartRow`, `diagramRow` (test fixtures) and a scene3d call.

**(a) Mermaid under the srcdoc CSP: labels do not clip, but the layout is wrong.** Chrome logs 13 `style-src` violations per drawing. The one that matters is the `<style>` element that mermaid inserts right before it measures (`createElement("style"); innerHTML=css; insertBefore; await draw`). Under the CSP the drawing came out **754.5×252.4** instead of **637.0×171.1** with no CSP: boxes are oversized and the labels sit off-centre (`diagram-csp-before.png` vs `diagram-nocsp-before.png`). The cause was isolated empirically: `style-src-elem 'unsafe-inline'` alone gives exactly 637.0×171.1, while `style-src-attr 'unsafe-inline'` alone keeps 754.5×252.4. The inline `style=` attributes are console noise only.
**Why no hash or nonce:** the CSS is per drawing (scoped to `#tentacle-dN`, built from the theme and the model's `classDef`s), so no build-time hash can match it. A srcdoc frame inherits the page's policy, so any nonce would be page-wide and static. **Fix, with NO CSP change:** on the web only (no RN bridge), the driver (`apps/mobile/src/diagram-renderer-page.ts`) reads mermaid's CSS out of the first render (`DOMParser`, `text/html`), puts it in a constructable `CSSStyleSheet` adopted by the frame's document (CSSOM, which `style-src` does not gate; only the two hashed scripts run there), draws again with the same id, and empties the sheet before the next drawing. The phone path is unchanged (one render, no sheet), pinned by the test. The page was regenerated; the driver hash moved, so the `Caddyfile.web` line was re-pasted from the pinned test.
**A second defect the screenshots showed:** the theme's `fontFamily` is the phone's `ui-monospace`, a Safari-only family, so Chrome drew every label in Times. Fix: `webDiagramVariables` (`apps/web/src/visual-web.ts`) gives the web the page's `--mono` stack (pinned equal to `styles.css`), used by `DiagramRow`.
After both fixes, the CSP render and the no-CSP render match exactly (**814.2×194.7** each) and the labels are centred, in mono (`diagram-csp-after.png`).
**Red → green.** `diagram-driver-web.test.ts` «web: mermaid's CSS is adopted through CSSOM…» was red (1 fail: one render, no sheet) before the driver change and is green after; «phone: one render, no adopted sheet» is green on both. `visual-web.test.ts` «webDiagramVariables» was red (missing export) and is now green.

**(b) Transcript screenshots** (real `Session`, real CSP; chart, diagram and scene3d inline): `web-inline-visuals-{1440,800}-{light,dark}.png`. Measured: chart lane 720 px and scene row 720 px at both widths (at 800 the sidebar collapses to the icon rail); the diagram stays at its natural 249 px (a TD flowchart); scene posters drew (SwiftShader). Nothing clips.

**Gate.** `bun run typecheck` 0, `bun run lint` clean (3603 files). `bun run test`: 26957 pass / 24 skip / 1 fail. The fail is `packages/providers/test/select-provider.test.ts` «a connection reset before any output is retried transparently»: it passes 3/3 when run alone, so it is a parallel-load flake outside this diff.
**Still not verified:** Safari/Firefox (constructable stylesheets need Safari ≥ 16.4; without them the driver falls back to the single render, i.e. the old layout); the owner's live use on web.tentacle.so after deploy. `artifact/read` stays `fix/web-artifact-read`.

*— claude-opus-5-5, 2026-12-10*

## Review

*— (reviewer)*

Debt carried deliberately: chart scrub and full-screen; diagram pinch-zoom/share; image full-size viewer; user-attached images echoed back; Safari/Firefox of the diagram page (same unverified point as scene3d OD1).

### Review round 1

**Verdict: REQUEST-CHANGES** (two MEDIUM, both are unproven or dead paths, not code defects)

1. MEDIUM `apps/web/build/harden.ts:102` — mermaid runs in a srcdoc frame under `style-src 'self' <scene3d style hash>`; the `<style>` mermaid injects is blocked, so text measures with default fonts and labels may clip. Unverified in a browser (Execution admits it). Needs one real Chrome render of a diagram, plus an owner CSP decision if it breaks.
2. MEDIUM `apps/web/src/visual-web.ts:35` — `artifact/read` is in no web grant (`daemon/src/web-allowlist.ts`), so the inline-image path is dead on the real daemon: the image row is always generic. The journey test pins that. Unit proofs go through a fake reader only. Feature is partial until a follow-up task admits the read.
3. Live use and the 1440/800 light/dark screenshots are not done (the task stays in `execution`).

Gate here: `bun test apps/web` + diagram-driver test 228 pass / 0 fail; `bun run lint` clean; `bun run typecheck` clean. Privacy grep of the diff: clean. Mutations not re-run (the executor's list is plausible and the tests are specific).
Attacks tried: frame reply spoofing (accepted only from own `contentWindow` with a string id: holds); hostile SVG (drawn via `<img>` data URI, no `innerHTML`: holds); CSP drift (the driver must be byte-equal to `DIAGRAM_DRIVER`: holds).

*— claude-opus-5-5, 2026-12-10*

### Fix round 1

No code changed. Finding 1 (mermaid under the srcdoc CSP) needs one real Chrome render, not reachable from this non-interactive session; if it breaks, a style hash / unsafe-inline CSP decision belongs to the owner. Finding 2 (`artifact/read` in no web grant) is a permission-surface change outside the approved Implementation, so it is a separate task and an owner decision. Finding 3 (live use, screenshots) is the same browser limit. Nothing was fixable inside the plan, so no red/green or mutations apply.

*— claude-sonnet-5-5, 2026-12-10*

### Round 2

**Verdict: REQUEST-CHANGES (unchanged; nothing left for the executor to code).** Round 1's fix commit changed no code: findings 1 (mermaid under the srcdoc CSP, unverified in a browser), 2 (`artifact/read` in no web grant, image path dead on the real daemon) and 3 (live use, screenshots) are open by decision, not fixed. The latest commit only raises a timeout in `packages/tui/test/clipboard.test.ts` (16 pass); no regression, no mutation applicable. `bun run lint` and `bun run typecheck` clean. To close: one real Chrome render of a diagram plus the screenshots, and an owner decision on `artifact/read` (separate task).

*— claude-opus-5-5, 2026-12-10*

### Fix round 2

No code changed. Round 2 lists no new HIGH/MEDIUM defect: findings 1 (mermaid under the srcdoc CSP), 2 (`artifact/read` in no web grant) and 3 (live use, screenshots) are open by decision. They need one real browser render and an owner decision on a permission-surface change (a separate task), and neither is fixable inside the approved Implementation. No red/green or mutations apply; no tests were run.

*— claude-sonnet-5-5, 2026-12-10*

### Round 3

**Verdict: REQUEST-CHANGES (unchanged; blocked on the owner, not on code).** The round 2 fix commit changed only the doc ("No code changed"): findings 1 (mermaid under the srcdoc CSP, no real browser render), 2 (`artifact/read` in no web grant, image path dead on the real daemon) and 3 (live use, screenshots) are still open. No code diff, so no mutation or regression applies. `bun run lint` and `bun run typecheck` clean. To close: one Chrome render of a diagram plus the 1440/800 screenshots, and an owner decision on `artifact/read` (separate task) — or the owner accepts both as debt and merges.

*— claude-opus-5-5, 2026-12-10*

### Fix round 3 (orchestrator findings: live Chrome check)

No production code changed. `bun run web:build` succeeded; I built a harness (scratch, not in the repo) that serves the built `dist` with its real CSP meta and posts a real diagram request (`diagramThemeVariables`, light/dark) to the real `diagram` page in a `sandbox="allow-scripts"` `srcdoc` frame. **The headless Chrome launch was denied by the session's permission layer** (the binary is outside the allowed directories and needs interactive approval), so there are NO screenshots and mermaid under the CSP is still unproven. Finding 2 (`artifact/read` for web) stays out of scope: separate task `fix/web-artifact-read`; the journey test keeps asserting the generic image row. Live use = the screenshots (still to take) + the owner's check on web.tentacle.so after deploy.
To finish: allow `/Applications/Google Chrome.app/.../Google Chrome --headless=new` for this session, then re-run the harness (`h.html?s=light|dark`, 900×500, `--virtual-time-budget`).

*— claude-sonnet-5-5, 2026-12-10*

### Round 2 (after fix round 3)

**Verdict: REQUEST-CHANGES (unchanged).** The latest commit (b94a31f7) is doc-only. The headless Chrome run was denied to the executor, so mermaid under the srcdoc CSP is still unproven and there are no screenshots; `artifact/read` is deferred to `fix/web-artifact-read`. No code diff, so no mutation or regression applies. `bun run lint` and `bun run typecheck` clean. To close: a session with Chrome headless allowed (harness `h.html?s=light|dark`, 900×500) or the owner's check on web.tentacle.so, plus the screenshots.

*— claude-opus-5-5, 2026-12-10*

### Fix round 2 (after round 2 of fix round 3)

No code changed. The latest review lists no new HIGH/MEDIUM defect; the open items are (1) mermaid under the srcdoc CSP plus the screenshots, which need one headless Chrome render, and (2) `artifact/read` for web (`fix/web-artifact-read`). I retried the headless Chrome run once with the scratch harness (`h.html?s=light`, 900x500) and the session blocked it again, so (1) stays unproven. No red/green or mutations apply; no tests, build or e2e gate were run.
To close: allow the Chrome headless command for the session, or the owner checks a diagram on web.tentacle.so after deploy.

*— claude-sonnet-5-5, 2026-12-10*

### Round 3 (after fix round 2)

**Verdict: REQUEST-CHANGES (unchanged; owner-blocked).** The latest commit (b297f51c) is doc-only; the executor's second headless Chrome attempt was blocked again. Mermaid under the srcdoc CSP stays unproven and there are no screenshots; `artifact/read` is deferred to `fix/web-artifact-read`. No code diff, so no mutation or regression applies. `bun run lint` and `bun run typecheck` clean. The loop cannot converge without the owner: allow headless Chrome for one run, or accept the CSP risk as debt and verify on web.tentacle.so after deploy.

*— claude-opus-5-5, 2026-12-10*

### Review round 3

**Verdict: PASS**

Earlier HIGH/MEDIUM, by evidence:
1. Mermaid under the srcdoc CSP: **closed.** `8b13002d` adopts mermaid's CSS through CSSOM and draws again, on the web only (`apps/mobile/src/diagram-renderer-page.ts:49-64,92-101`). Renders stay serialised by `queue` (`:115`), so two drawings never share the sheet. Screenshots: `diagram-csp-before.png` is 754×252 with off-centre serif labels; `diagram-csp-after.png` is 814×195, centred, mono, nothing clipped. Mutation: `if (!css) return out` → `return out` makes «web: mermaid's CSS is adopted through CSSOM…» red; reverted, tree clean.
2. `artifact/read`: the orchestrator says the owner moved it to `fix/web-artifact-read`. The journey test pins the generic image row.
3. Screenshots: done. I read all four `web-inline-visuals-*.png`. Chart and scene sit inline at the 720 px column (full width at 800), between the prose. The diagram is inline at its natural size. There is no side card, panel or border, and no label is clipped.

Gate (`bun run check`): typecheck 0, lint clean, **26958 pass / 24 skip / 0 fail**.

Nits (not blocking):
- Swapping `DiagramRow.tsx:59` back to the phone's `ui-monospace` keeps `bun test apps/web` green (227/0). Only the helper is pinned.
- `fix/web-artifact-read` is not in `TODO.md` yet.
- The chart's `€10k` axis label overlaps the first point of the series. That layout comes from the phone.
- Not done yet: Safari/Firefox, and the owner's live use on web.tentacle.so. Until that live use (AGENTS §10), the task stays out of `done`.

Executor: the live check found a second defect (the Safari-only font) and fixed it red→green. The drift is recorded honestly.

*— claude-opus-5-5, 2026-12-10 (same model family as the round-1/3 reviewers; fresh context)*
