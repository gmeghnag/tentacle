# feat/scene3d-gallery — a 3D scene is also an artifact: gallery tile = its poster

> **Status:** implementation (APPROVED — owner delegated the details, 2026-12-10; no choice below weakens an AGENTS §7 trust rule)
> **Branch:** `feat/scene3d-gallery`
> Type: feat · Size: M · Blast: cross-module · Suited: strong model executes (touches the S2a poster service + three clients); fresh-context Review recommended
> **Changelog:** `changelog.d/scene3d-gallery.added.md` — `- **3D scenes in the artifacts gallery.** Every scene the model draws is also kept as an artifact: on the phone the gallery shows its picture and opens it full screen; on the Mac the artifacts panel lists it and opens it in the browser.`

## Context

*— claude-opus-5-5, 2026-12-10*

Slice **S4** of `docs/eval/scene3d.md` (D6 table, row S4: «Client artifact kind
`scene3d` + gallery thumbnail (the poster)», S · cross-module). D5 already decided
the shape: the scene is the tool call's args AND «a client-kind `scene3d` artifact
(gallery, hub, survives compaction). No new persisted format, no new wire method →
no `PROTOCOL_VERSION` bump, no `protocol.d/` note (chart D7)». S1 deferred the
`present` here (`docs/feat/scene3d-core.md` D-S1.2); S2a (merged) built the phone
poster renderer this slice reuses for the tile.

Why: a scene row disappears from the transcript when its segment is compacted, and
the gallery (phone) / artifacts panel (Mac) is where a person finds an old scene
again. Today a scene never reaches either.

Constraints carried in: owner decisions 2026-12-08 (inline, never a separate page —
untouched here: the transcript row stays the S2a block), 2026-12-09 Q1–Q5 (exclusive
presets → the tile shows the base preset; 64 KiB cap → the tile's fetch cap) and S0
mockups (phone A set; TUI row A + `^X^O` browser viewer, S3). D7 Italian strings are
reused from `scene3d-display.ts` (`failed` / `newer`), no new sentence. Colour-blind
owner: the tile's states are a picture or the kind's thin symbol + the card's words
(`3D scene · 5 KB`), never a hue.

**Repro (capability missing)** — 2026-12-10, this branch, script
`.tentacle/tmp/scene3d-gallery/repro.ts` (run from the worktree root with `bun <path>`):

```ts
const W = "<worktree root>";
const { artifactKindOf } = await import(`${W}/packages/protocol/src/artifact.ts`);
const { scene3dTool } = await import(`${W}/packages/tools/src/scene3d.ts`);
const presented: unknown[] = [];
const scene = { v: 1, title: "Box", units: "m",
  objects: [{ id: "b", type: "box", size: [1, 1, 1], at: [0, 0.5, 0] }] };
const ctx = { toolCallId: "call-1",
  artifacts: { present: async (i: unknown) => { presented.push(i); return {}; } } };
const r = await scene3dTool.execute(scene, ctx);
console.log("result:", r.content);
console.log("presented:", presented.length);
console.log('artifactKindOf({kind:"scene3d"}):', artifactKindOf({ kind: "scene3d" }));
```

```
result: Scene "Box": 1 object, 1 × 1 × 1 m
presented: 0
artifactKindOf({kind:"scene3d"}): other
```

The tool presents nothing, and a client would file a `scene3d` artifact as `other`.

## Implementation

*— claude-opus-5-5, 2026-12-10*

### Load-bearing assumption

**`scene3d` is a CLIENT kind: adding it changes no wire schema and no persisted
format, so no `PROTOCOL_VERSION` bump and no `protocol.d/` note.** Proof:
- the wire `kind` is a free string, `z.string().min(1).max(32)`
  (`packages/protocol/src/artifact.ts:86-87`); `ARTIFACT_KINDS` (`:56-65`) is the
  client's closed list, narrowed only by `artifactKindOf` (`:107-111`, `includes`
  over the list, unknown → `"other"`);
- the generated `packages/protocol/schema/protocol.json` carries no kind list
  (`grep '"chart"'` on it: no hit), so `protocol:bump`'s drift test is unaffected;
- precedent: `chart` joined the same list as a client kind with no version
  (`artifact.ts:51-54`; pinned by `packages/protocol/test/artifact.test.ts:168-184`);
- the stored meta keeps `kind` as the string it was given
  (`packages/daemon/src/artifact-store.ts:185`), so a laptop's or `serve`'s manifest
  needs no new field; an older client reads it as `other` (Share only).

### Preconditions

- **P1 — the present seam exists on every runtime.** Each hosted session hands its
  own `ArtifactStore` to the agent as `ctx.artifacts`
  (`packages/daemon/src/session-host.ts:2550`; a store per session,
  `hosted-session.ts:1461`), the same seam `chart` uses on the in-process worker and
  on `serve` (`packages/tools/src/chart.ts:98-116`). Phone/Mac parity therefore holds
  by construction: a laptop session and a `serve` session list the artifact through
  the same `artifact/list`. A sub-agent never gets visual tools
  (`packages/agent/src/subagent.ts`, scene3d added there by S2a), so `ctx.artifacts`
  `undefined` is the one-shot/older-daemon case only.
- **P2 — the store mints a fresh id per present** (`artifact-store.ts:179`, no
  `input.id`), and validates the meta (`:192-196`: title must have no control
  character, ≤120; mime regex `artifact.ts:81-85` accepts
  `application/vnd.tentacle.scene3d+json`, `SCENE3D_MIME_TYPE`,
  `packages/core/src/scene3d/spec.ts:13`).
- **P3 — the canonical form is S1's** `canonicalSceneJson`
  (`packages/core/src/scene3d/canonical.ts:103`), byte-stable; the cap
  `SCENE3D_CAPS.maxBytes = 65536` (`spec.ts:33`).
- **P4 — the phone transcript dispatches by tool NAME before the generic row**
  (`apps/mobile/src/screens/transcript/TranscriptRow.tsx:1383-1385`), so a
  scene row that also has an artifact keeps the S2a block, never the present card.
  TUI: `chartRow`/`diagramRow` draw before any body (`packages/tui/src/render-lines.ts:1051-1066`);
  the artifact card body is only reached later (`:628`). S3 adds `sceneRow` at the
  same seam.
- **P5 — the TUI attaches a session's artifacts to rows by `callId` on resume**
  (`packages/tui/src/artifacts-panel.ts:166-186`), and `^X^O` today opens
  `newestArtifact` (`packages/tui/src/artifact-open.ts:215-226`). So after S4 a
  resumed scene row carries an artifact detail: S3's `^X^O` scene path must still win
  (design T2).
- **P6 — the poster service is app-wide, the renderer is per session screen.**
  `scene3dRenderService` is one instance (`apps/mobile/src/scene3d-render-expo.ts:25-28`);
  the hidden `<Scene3dPosterRenderer />` is mounted by `SessionScreen`
  (`SessionScreen.tsx:2072-2073`). `attach` replaces the port and its detach only
  nulls it (`scene3d-render-service.ts:202-218`). The gallery is a pushed stack
  screen over the session (`App.tsx:4070`, entries `routes.ts:76`), so while it is on
  top the only renderer is in a COVERED screen (off-window WKWebView).
  A poster is a synchronous render + `toDataURL`
  (`packages/core/scene3d-viewer/driver.ts:335-355`, `preserveDrawingBuffer` `:103`).
- **P7 — the gallery's per-kind seams** (all `Record<ArtifactKind, …>`, so `tsc`
  forces each): core card `GLYPH`/`KIND_LABEL` (`packages/core/src/artifact-card.ts:43-61`),
  phone `VIEWER` (`apps/mobile/src/artifact-viewer.ts:48-60`), `KIND_SYMBOL`
  (`apps/mobile/src/gallery-layout.ts:59-72`), TUI `KIND_EXT`
  (`packages/tui/src/artifact-open.ts:64-74`). Chart thumbnail precedent:
  `wantsChartThumbnail`/`chartThumbView` (`apps/mobile/src/chart-row.ts:127-149`),
  the screen effect (`ArtifactGallery.tsx:149-198`) and `GalleryTile` (`:459-483`);
  chart viewer body (`ArtifactViewerModal.tsx:189-213`, `artifact-open.ts:81-115`).
- **P8 — S3 (`feat/scene3d-tui-browser`) is merged before this executes.** Both
  slices touch the TUI `^X^O` path; S4's TUI step uses S3's `newestOpenable`,
  `runScene`, `sceneRowView` (S3 doc, Design). The executor merges `main` first and
  verifies those symbols; if S3 is not merged or its shape differs → STOP, fix this
  plan's TUI step.
- No §7 invariant changes: no protocol/persistence format, no broker, no pod→laptop
  effect beyond S3's existing confirm (a pod-forged artifact is re-validated, drawn
  by OUR page only).

### Design

**1. The kind (protocol + core).** `ARTIFACT_KINDS` gains `"scene3d"` (before
`"other"`). Core card: `GLYPH.scene3d = "◰"` (Geometric Shapes block like its
neighbours, distinct from chart's `◱`), `KIND_LABEL.scene3d = "3D scene"`. Fix the
comment at `artifact.ts:51-54` to name both client kinds.

**2. The tool presents (tools).** `scene3dTool.execute`, after a valid validation,
calls `presentScene(spec, ctx)` — a copy of `presentChart`'s shape
(`chart.ts:98-116`): `{ title: spec.title, bytes: utf8(canonicalSceneJson(spec)),
mimeType: SCENE3D_MIME_TYPE, kind: "scene3d", callId: ctx.toolCallId ??
SCENE3D_TOOL_NAME }`. CANONICAL bytes, never the model's text (the bytes are what a
client re-validates). No sink → nothing; a throw → one NOTE appended via
`summarizeScene(spec, { notes })` (`not added to the gallery (the scene is still
shown): <why>`), never `isError` — the line keeps its `Scene "` prefix, which the
phone row's gate requires (`apps/mobile/src/scene3d-row.ts:87`). Header comment
(`scene3d.ts:5-10`) updated (it says it presents nothing).

**3. Phone — pure (`apps/mobile/src/scene3d-thumb.ts`, new; `scene3d-row.ts`).**
- In `scene3d-row.ts`, extract two pure helpers without behaviour change:
  `scene3dBackground(palette, scheme)` (today's `:141-145`) and
  `scene3dSceneView(args, options)` = everything after the `drawsAsScene` gate
  (`:125-183`); `scene3dRowView` = gate + `scene3dSceneView`. The artifact viewer
  needs the view without a tool result line.
- `wantsScene3dThumbnail(meta)`: `artifactKindOf(meta) === "scene3d" && meta.size
  <= SCENE3D_CAPS.maxBytes` (no fetch of bytes it could not draw).
- `scene3dThumbJob(meta, bytes, { box, pixelRatio, palette, background })` →
  `Scene3dPosterJob | null`: kind check, UTF-8 decode, `JSON.parse` in try,
  `validateScene(raw, { mode: "client" })` → `null` on any failure or
  `reason:"newer"`; else the BASE preset (`variant: null`) at the box's own size
  (`width = round(box.width × min(ratio,3))`, same clamp as `:146-149`), key from
  `scene3dPosterKey` (`scene3d-cache.ts:26`). `background` is the tile's colour
  through the same HEX guard.
- `artifact-viewer.ts`: `ViewerKind` += `"scene3d"`, `VIEWER.scene3d = "scene3d"`;
  `artifact-open.ts`: `ViewerBody` += `"scene3d"`, `viewerBody` returns it for that
  viewer (Share target still wins). `gallery-layout.ts`: `KIND_SYMBOL.scene3d =
  "cube"`; `ui/Icon.tsx`: `IconName` += `"cube"` (SF Symbol, thin weight).

**4. Phone — the poster renderer while the gallery is on top
(`scene3d-render-service.ts`).** The service keeps a STACK of attached ports
instead of one: `attach` pushes and makes it active; a detach removes THAT entry
(wherever it is) and, if it was active, re-activates the one below (same stamp
rule: `lookup` waiting jobs against it, requeue the in-flight job first — today's
`:211-215` behaviour, now onto the next port instead of nowhere). The internal
"drop the port and reload" sites (timeout `:118-125`, `webgl` `:230-236`,
`terminated`) remove the active entry the same way. `<Scene3dPosterRenderer />`
is unchanged and is ALSO mounted by `ArtifactGalleryScreen`, only while its list
holds a `wantsScene3dThumbnail` artifact. Effect: the gallery's own (in-window)
renderer draws the tiles; closing the gallery hands the queue back to the session's
renderer. This also fixes the latent single-port hole (a top renderer's unmount
today leaves `port = null` and later requests wait forever).

**5. Phone — the gallery and the viewer (render only).**
- `ArtifactGallery.tsx`: a second effect beside the chart one (`:172-198`): for the
  32 newest `wantsScene3dThumbnail` metas (32 = `SCENE3D_CACHE_MAX`, the memory
  LRU), `readBytes` → `scene3dThumbJob` → store the job by `${layout}:${scheme}:${sha256}`;
  `GalleryTile` gets an optional `poster` job: it subscribes to
  `scene3dRenderService` by key, requests on mount (the `Scene3dBlock` pattern,
  `ui/scene3d/Scene3dBlock.tsx:44-56`), and shows `<Image>` filling the art box when
  `done`, else the `cube` symbol (loading, failed, invalid, newer — never a blank box,
  never a spinner in a 52 pt tile). `testID` `artifact-gallery-thumb-<key>` as charts.
- `ArtifactViewerModal.tsx`: body `"scene3d"` → `scene3dSceneView(text, …)`; a
  `scene` view → `Scene3dFullScreen` (`variant: null`, `onClose` closes the modal),
  inside the same `RowGuard` as the chart body; `newer` → its message
  (`scene3dUiWords(locale).newer`); `null` → `words.failed`. Opening a scene3d
  artifact = the SAME full screen a scene row's tap opens (chart precedent D6/C8).

**6. TUI (after S3 merged).**
> **Plan fix (executor, 2026-12-10):** P8 failed at execution — `feat/scene3d-tui-browser`
> holds only its plan (`723b7589`), not merged; `newestOpenable` / `runScene` /
> `sceneRowView` do not exist. So S4 ships **T1 only** (forced by `tsc`: `KIND_EXT`
> is a `Record` over the kinds). Until S3 lands, a `scene3d` artifact on the Mac
> behaves like a chart's before its viewer: listed, saved/opened as its `.json`
> (pod ⇒ confirm, `openPlan`). **T2 and T3 move to S3** (S3 executes after this
> merges and must add them; they are listed here unchanged as S3's input).
- T1 `KIND_EXT.scene3d = "json"` (a SAVED copy is the canonical scene, the chart rule).
- T2 `newestOpenable` (S3, `packages/tui/src/scene3d-row.ts`): a `scene3d` tool row is
  a SCENE even when it carries an artifact detail (P5) — the row and its artifact
  are one thing.
- T3 `runArtifact` (`App.tsx:2368`) for a `scene3d`-kind artifact (panel Enter, or a
  row compacted away): read the bytes as today, then hand them to S3's `runScene`
  path as `args` (re-validated by `sceneRowView`; pod origin ⇒ S3's y/N confirm, not
  remembered). Decision in S3's pure module (`sceneOpenStep`-style), not in App.
  Mac result = the same interactive viewer as the phone (parity).

#### Orchestrator decisions

- **OD1 No protocol change** (client kind, load-bearing assumption). *Chosen.* No
  `protocol.d/` note. *Rejected:* a wire kind enum (would make a newer daemon's kind
  malformed, `artifact.ts:22-23`).
- **OD2 Present the canonical JSON; a failed present is a note** (chart pattern).
  *Chosen.*
- **OD3 Tiles drawn by a gallery-owned hidden renderer + a port stack in the
  service.** *Chosen:* deterministic, unit-testable, and independent of WebKit's
  behaviour for an off-window WKWebView. Cost: a second hidden WebGL page only while
  the gallery is open and lists a scene. *Rejected:* (a) rely on the covered session
  screen's renderer (P6) — unverified off-window behaviour, would fail silently on a
  timeout; (b) one renderer at the app root — a WebGL page alive all the time.
- **OD4 Tile = the base preset rendered at the tile's own box** (no crop, no
  letterbox), on the tile's background. Mocked as variant A vs B (the 4:3 transcript
  poster letterboxed) — see Files step 0. *Chosen: A.*
- **OD5 Opening a scene3d artifact = the existing full screen** (phone) / S3's
  browser page (Mac). *Chosen.* No new screen.
- **OD6 No «3D» filter chip in S4** (the Charts chip, `ArtifactGallery.tsx:288-310`,
  stays charts-only): a new control would need its own mockups and the gallery is
  usable without it. *Chosen;* a later item if asked.
- **OD7 Glyphs:** TUI `◰`, phone `cube` (thin). *Chosen.*

None weakens an AGENTS §7 rule → **APPROVED**.

### Files

0. Mockup (gitignored, before code): `.tentacle/mockups/scene3d/galleria.inline.html`
   + light/dark PNGs, per `docs/MOCKUP-BRIEF.md`: list tile and grid cell with a
   scene poster, variant **A** (chosen, OD4) and **B**, both marked «nuovo»; the
   `cube` symbol fallback shown once.
1. `packages/protocol/src/artifact.ts` (+ `test/artifact.test.ts`).
2. `packages/core/src/artifact-card.ts` (+ its test).
3. `packages/tools/src/scene3d.ts` (+ `test/scene3d.test.ts`).
4. `apps/mobile/src/scene3d-row.ts` (extract), `scene3d-thumb.ts` (new),
   `scene3d-render-service.ts` (port stack), `artifact-viewer.ts`,
   `artifact-open.ts`, `gallery-layout.ts`, `ui/Icon.tsx`,
   `screens/ArtifactGallery.tsx`, `screens/artifacts/ArtifactViewerModal.tsx`
   (+ tests: `test/scene3d-thumb.test.ts` new, `scene3d-render-service.test.ts`,
   `scene3d-row.test.ts`, the viewer/open tests, `artifact-viewers-wiring.test.ts`).
5. `packages/tui/src/artifact-open.ts`, S3's `packages/tui/src/scene3d-row.ts`,
   `packages/tui/src/App.tsx` (runArtifact branch only) (+ tests).
6. `changelog.d/scene3d-gallery.added.md` (text in the header).

### Failure modes

| Case | Converges to |
|---|---|
| Invalid scene call | `isError`, NO present (only a valid scene becomes an artifact); the retry presents once. |
| Present throws (store full, title with a control char, P2) | Result still `Scene "…"` + note; the row draws; no artifact. |
| No sink (one-shot, older daemon) | Today's behaviour exactly. |
| Pod-forged artifact bytes | > 64 KiB: never fetched; invalid/forged: `scene3dThumbJob` null → symbol; viewer → `failed` words; TUI → S3 re-validation + pod confirm. Only OUR page ever draws, with re-validated canonical data. |
| Newer spec (`v` > 1) | Tile symbol; viewer shows the `newer` sentence. |
| Older app build + new daemon | Kind reads `other`: a `doc` tile, Share only (chart precedent). |
| Renderer unavailable / timeout / WebGL lost | Retryable `failed` → tile keeps the symbol; the next gallery open re-requests. |
| Gallery closed mid-render | Its detach requeues the in-flight job onto the session's renderer (stack); transcript posters keep flowing. |
| Session screen gone / archived session | `readBytes` rejects (`ArtifactGallery.tsx:126-133`) → symbol; «Reopen to view» unchanged. |
| Many scenes | 32 newest get posters (serial queue, LRU 32); older keep the symbol. |
| Same bytes twice / dark↔light switch | Same key → one render / scheme+background in the key → a new poster. |
| Resumed TUI row with artifact detail | T2: the scene path wins, not a JSON open. |
| Compaction | The artifact survives in the manifest: the gallery still lists and opens it. |

### Tests

Red first on the property, each run narrow (`bun test <file>`); mutation-check the
starred ones.
- **tools ★** `scene3d.test.ts`: a valid call presents ONCE with `kind:"scene3d"`,
  `SCENE3D_MIME_TYPE`, `callId` = toolCallId, `title` = spec.title, and bytes ===
  `canonicalSceneJson(validated)` (mutation: present the raw args → fails); invalid
  call → zero presents; a throwing sink → not `isError`, starts with `Scene "`, has
  the note; no sink → identical line. (Red today: `presented: 0`.)
- **protocol** `artifact.test.ts`: pinned list with `"scene3d"`; `artifactKindOf`
  `scene3d` → `scene3d`, `Scene3d` → `other`; meta with `kind:"scene3d"` parses;
  every old kind still maps to itself.
- **core** card test: `3D scene` label, glyph distinct from every other kind.
- **phone ★** `scene3d-thumb.test.ts`: cap boundary (65536 wants, 65537 not); junk
  bytes / non-JSON / `v:2` / wrong kind → null; key equal for equal bytes+box+scheme,
  different on scheme or box; base preset; background HEX guard.
- **phone ★** `scene3d-render-service.test.ts`: two attaches; detach top → a pending
  and the in-flight job are injected on the lower port (red today: they stay
  `rendering`); detach the lower while the top is active → no change; timeout on top
  removes it and the queue moves down; a stale detach is a no-op.
- **phone** `scene3d-row.test.ts` stays green unchanged (the extract is behaviour-free);
  viewer tests: `viewerFor({kind:"scene3d"})` → `scene3d`; `viewerBody` ready →
  `scene3d`, Share target → `share`; wiring test: the gallery mounts
  `Scene3dPosterRenderer` only when a scene3d artifact is listed, and the modal's
  scene3d body is wired.
- **TUI** (after S3): `newestOpenable` on a scene row WITH an artifact detail → scene;
  the scene3d-artifact open step → scene path (pod → confirm); `KIND_EXT` save name
  `.json`.
- **Device (not a gate):** simulator sweep (iPhone 17 Pro sim) — gallery list + grid,
  light/dark, a fresh (uncached) scene tile arrives, open → full screen, back →
  transcript posters still render; screenshots in the Execution section.

### Notes for the orchestrator

- No `PROTOCOL_VERSION` move → no ordering hazard for the owner's assistant; the
  tile itself needs the next iOS build (an older app shows a `doc` tile).
- Merge order: after `feat/scene3d-tui-browser` (P8). Overlap with
  `feat/scene3d-phone-live` (S2b) on `scene3d-row.ts` / `scene3d-render-service.ts`:
  whichever merges second resolves.
- `docs/feat/scene3d-core.md:51` calls artifact kinds «a protocol enum»; they are
  the client list in the protocol package (load-bearing assumption). Not edited here.

## Execution

*— claude-opus-5-5, 2026-12-10*

**Load-bearing check re-run:** holds — `ArtifactMetaSchema.kind` is `z.string().min(1).max(32)`
(`artifact.ts:87`), `grep -c '"chart"' packages/protocol/schema/protocol.json` → `0`, the
store keeps `kind: input.kind` (`artifact-store.ts:185`). No schema change → no
`protocol.json` regen, no `protocol.d/` note.

**P8 failed → TUI T2/T3 STOPPED** (plan fixed in Design 6): S3 is a plan only
(`git log main..feat/scene3d-tui-browser` = `723b7589 docs(...): plan`), not merged.

**Repro (before any edit):** the Context repro, unchanged output (`presented: 0`,
`artifactKindOf({kind:"scene3d"}): other`).

As built, in plan order:
1. **protocol** `ARTIFACT_KINDS` += `"scene3d"` before `other`, comment names both client kinds.
2. **core** `GLYPH.scene3d = "◰"`, `KIND_LABEL.scene3d = "3D scene"`.
3. **tools** `scene3dTool.execute` → `presentScene` (the `presentChart` shape, canonical
   bytes, `callId ?? "scene3d"`); a throwing sink → note via `summarizeScene(..., { notes })`.
   The S1 test «no artifact is presented» is replaced by the S4 contract tests.
4. **phone** `scene3d-row.ts`: `scene3dBackground` + `scene3dSceneView` extracted
   (`scene3d-row.test.ts` 7/7 unchanged). `scene3d-thumb.ts` (new): `wantsScene3dThumbnail`,
   `scene3dThumbJob`, plus **`scene3dThumbMetas`** (drift, below). Render service: a port
   stack. Viewer/open/layout/Icon seams. Gallery: own `<Scene3dPosterRenderer />` while it
   lists a scene, `ScenePosterTile` (poster `<Image>` or `cube`). Viewer modal: `scene3d`
   body → `Scene3dFullScreen` in a `RowGuard`, `newer` / `failed` words otherwise.
5. **TUI** T1 only: `KIND_EXT.scene3d = "json"`.
6. `changelog.d/scene3d-gallery.added.md`.

**Drift from Implementation (and why):**
- **D1 `scene3dThumbMetas(list, max = 32)`** (pure, tested): «the 32 newest» = newest
  VERSION per `artifactId`, by `createdAt` — a decision, so it lives in the module, not the
  component (§7).
- **D2 The poster key also carries the box** (`${layout}:${w}x${h}:${scheme}:${sha}`), not
  only `${layout}:${scheme}:${sha}`: a rotation changes the grid box.
- **D3 The in-flight job remembers its page**: a timeout or `webgl` drops and reloads the
  page that was ASKED (wherever it sits), not «the active entry» — with a stack the
  active page may be a newer one (pinned by «a job in flight on the lower port times out
  on THAT port»). `terminated()` (no page identity in the callback) keeps the active one.
- **D4 Changelog text** drops «opens it in the browser» on the Mac: that is S3's viewer
  (unmerged); the fragment says the panel lists it and saves/opens its `.json`.
- **D5** The wiring test went into `artifact-gallery-wiring.test.ts` (where the chart's
  open/thumbnail wiring is pinned), not `artifact-viewers-wiring.test.ts`.
- **D6** `bun install` in this worktree (mobile deps were absent; tree unchanged after).
- **Not done:** step 0 mockup (`galleria.inline.html`, gitignored; OD4 already chosen
  by delegation) and the simulator sweep («Device, not a gate»): **tile pixels are
  unverified** — verify on the iPhone 17 Pro sim: gallery list + grid, light/dark, a fresh
  scene tile arrives, open → full screen, back → transcript posters still render.

**Known debt:** `Scene3dPosterRenderer` hands the service a new port object per
attach, so a LOWER renderer that reloads (its own timeout/webgl while the gallery is
open) re-attaches on TOP; the gallery's tiles then go to the covered page until it
fails (retryable, symbol) or the gallery closes. Converges, never hangs; a fix needs a
renderer identity in `attach` (component change, out of this plan).

**Red → green (narrow files):**

| Test file | Red (before code) | Green |
|---|---|---|
| `protocol/test/artifact.test.ts` + `core/test/artifact-card.test.ts` | 3 fail (list, scene3d kind, card) | 32 pass |
| `tools/test/scene3d.test.ts` | 3 fail (presents once, callId fallback, sink note) | 13 pass |
| `mobile/test/scene3d-render-service.test.ts` | 4 fail (hand-off, waiting lookup, timeout moves down, in-flight on lower) | 15 pass |
| `mobile/test/scene3d-thumb.test.ts` | module missing | 8 pass |
| `mobile/test/{artifact-viewer,artifact-open,gallery-layout}.test.ts` | 3 fail (viewer, cube, distinct symbols) | 46 pass |
| `tui/test/artifact-open.test.ts` | 1 fail (`.json` save name) | 26 pass (+ render-lines: 176) |

Wider narrow runs: mobile artifact/gallery/scene3d/icon tests **346 pass 0 fail**; tools +
agent capabilities + daemon tool-toggles + core scene3d-canonical **1128 pass 0 fail**;
`tsc -p apps/mobile` clean; `biome check` on every changed path clean.

**Mutations (each reverted, suite green after):**
- tools: present `JSON.stringify(spec)` instead of `canonicalSceneJson(spec)` → «presents ONCE … CANONICAL bytes» fails.
- service M1: detach without `activate()` → «detaching the top moves the in-flight AND the pending jobs» fails.
- service M2: timeout reloads the ACTIVE page → «a job in flight on the lower port times out on THAT port» fails.
- thumb: cap `<` instead of `<=` → «up to the 64 KiB cap» fails.
- thumb: job canonical = raw `JSON.stringify(raw)` → «re-validated canonical bytes» fails.

### Fix round 1

*— claude-opus-5-5, 2026-12-10*

**Root cause (both MEDIUMs):** the service knew pages, not renderers: a reloaded page
re-attached as a NEW entry on top, and `terminated()` / `unavailable()` had no page identity
(they hit `active()` / every port).

**Fix:** a renderer SLOT per mounted renderer (`scene3d-render-service.ts`):
- `open()` → `Scene3dRendererSlot { attach, terminated, unavailable, close }`; slots in mount
  order; the active page = the topmost slot with a loaded page. A timeout / `webgl` / kill
  empties the slot (`unload`, in-flight job → queue head) and reloads it; the fresh page
  `attach`es into the SAME slot, so it never lands over a later renderer (finding 1).
- `terminated` requeues only a job in flight on ITS page and reloads ITS page; `unavailable`
  empties only its slot — the queue moves to the page below, and only with no loaded page
  left does it fail everything + `down` (finding 2). The global `terminated()` /
  `unavailable()` are removed; `attach(port, stamp)` stays as `open()` + `attach`.
- `Scene3dPosterRenderer.tsx`: opens its slot at mount, closes it at unmount; `onLoadEnd` →
  `slot.attach`, `onContentProcessDidTerminate` → `slot.terminated`, `onError` /
  load failure → `slot.unavailable`; `reload` only bumps the generation. This also clears
  the Execution's «Known debt» (that debt was finding 1).

**Red (base code `621b2e40`, the Review's repro `.tentacle/tmp/scene3d-gallery/stack.test.ts`,
a port that re-attaches on reload like the component):**
```
A: Received: "session:…\"title\\\":\\\"tile1\\\"…"   (the gallery's tile went to the session page)
B: reloaded: [ "gallery" ]                            (the session page was killed)
 0 pass  2 fail
```
The new tests use `open()`, absent on the base code, so the repro above is the property-level
red; each fix is pinned by a mutation below.

**Green:** `scene3d-render-service.test.ts` +5 tests (`mounted()` = the component's slot
use): covered page times out → reloads into its slot, tiles stay on the gallery's page and
return to the session page on close; same for `webgl`; covered page killed → THAT page
reloads, gallery job untouched, no dead page left; gallery page unavailable → its job moves
down, nothing fails; late attach after close ignored. The kill / unavailable tests moved to
the slot API. `scene3d-render-service` + `scene3d-wiring` + `artifact-gallery-wiring`:
**35 pass 0 fail**; `biome check` (3 files) clean; `tsc -p apps/mobile` clean.

**Mutations (each reverted, 35 pass after):**
- M1 `slot.attach` moves the slot to the top (the old push) → «times out reloads into ITS
  slot» and «webgl … into ITS slot» fail (2 fail).
- M2 `terminated` reloads `active()` instead of its slot → «covered page's process killed»
  fails.
- M3 `unavailable` empties every slot → «gallery's page unavailable … nothing fails» fails.

**Mobile e2e (smoke of the rewired component, not a red/green: the stack bugs are WebView
lifecycle timing a sim flow cannot trigger):** `scripts/e2e-gate.sh <Pro Max sim> --only
56-scene3d` → `GATE PASS — 1 passed, 0 failed, 0 known-bug, 0 quarantined (of 1; 93 s)`.
Full suite / typecheck / lint: left to the orchestrator's gate.

## Review

*— claude-opus-5-5, 2026-12-10* (fresh context; same model family as the plan author, different from the executor, DeepSeek)

**Verdict: REQUEST-CHANGES** (2 MEDIUM, both in the OD3 port stack).

**Findings**
1. **MEDIUM — a reloaded page re-attaches on TOP of the stack, so the covered session renderer can take the gallery's tiles back.**
   `scene3d-render-service.ts:160-167` (timeout) / `:264-273` (`webgl`) drop the page and `reload()` it;
   `Scene3dPosterRenderer.tsx` `reload` → new WebView → `onLoadEnd` → `attach` → `ports.push` (`scene3d-render-service.ts:246-247`).
   Scenario: a transcript poster is in flight on the session page, the gallery opens, the covered page does not answer
   (the very case OD3 says it designs out) → timeout → reload → the session page is now ABOVE the gallery's → every
   tile job goes to the off-window page, times out, reloads, re-attaches on top again: tiles never draw.
   Repro (scratch `.tentacle/tmp/scene3d-gallery/stack.test.ts`, a port that re-attaches on reload like the component):
   `inject order: [session:"row", session:"tile1"]` — the tile went to the session page, not the gallery's.
   Fix idea: a reloaded page re-attaches in its OLD slot (attach returns a handle whose re-attach replaces the entry in place).
2. **MEDIUM — `terminated()` / `unavailable()` are not per page, so the stack reloads or wipes the WRONG one.**
   `scene3d-render-service.ts:287-303` takes `active()` as the killed page; the component calls it from EACH WebView's
   `onContentProcessDidTerminate` (`Scene3dPosterRenderer.tsx`, `onContentProcessDidTerminate`). iOS kills an off-window
   page's process first, i.e. the covered session page: the service reloads the GALLERY's page, and the dead session
   entry stays in the stack → after the gallery closes the queue goes to a dead page and each transcript poster waits
   out the timeout. Repro (same file, test B): `reloaded: ["gallery"]` for the session page's termination.
   Same class: `unavailable()` (`:305-309`, `ports.length = 0`) from the gallery page's `onError` drops the session's
   port too, and nothing re-attaches it (no reload) → transcript posters fail until the session screen remounts.
   Fix idea: route terminated/unavailable through the attach handle (per entry), with a regression test per path.

**Gate:** touched files 158 pass / 0 fail (11 files); `bun run lint` clean; `bun run typecheck` clean;
`bun run test` 26618 pass / 24 skip / 0 fail (a first run under machine load showed 24 fails + 11 errors, a re-run 0;
the diff adds no skip). Mobile e2e not run (the defects are WebView-lifecycle timing a sim flow does not exercise).

**Mutation (all reverted, `git status` clean):** tools present `JSON.stringify(spec)` → «CANONICAL bytes» fails;
thumb cap `<` → «up to the 64 KiB cap» fails; detach without `activate()` → «detaching the top moves the in-flight
AND the pending jobs» fails. Non-vacuous.

**Premises:** load-bearing (client kind, no wire change) TRUE — `ARTIFACT_KINDS` only, no `protocol.d/`, json-schema
test green; P7 seams forced by `tsc` TRUE; P8 FALSE as recorded by the executor (S3 unmerged → T1 only, documented).

**Attacks tried:** (a) wrong-page reload/terminate under the stack → findings 1–2; (b) pod-forged bytes → re-validated
in `client` mode in both `scene3dThumbJob` and `scene3dSceneView`, >64 KiB never fetched — holds; (c) present failure
→ note, `Scene "` prefix kept, not `isError` — holds; (d) privacy scan of the diff (IPs, user/host names, key paths) — none.

**Executor:** honest about the P8 drift; tests are real and mutation-backed; the stack tests cover only `detach`, not
the reload/terminate paths a real page takes.

### Round 2

*— claude-opus-5-5, 2026-12-10* (fresh context, reviewing `7678bd03`)

**Verdict: APPROVE.** Both round-1 MEDIUMs are fixed by per-renderer slots (`scene3d-render-service.ts` `open()`:
mount-order slots, a reload re-attaches in its own slot, `terminated`/`unavailable`/`close` act on that slot only).
- Round-1 repro rewritten on slots (scratch `.tentacle/tmp/scene3d-gallery/slots.test.ts`): timeout of the covered
  page → `["session:row","gallery:tile1"]` (tile stays on the gallery's page); session page killed → `reloaded:
  ["session"]`, and after the gallery closes rows go to the session page; gallery page unavailable → session keeps
  serving, nothing fails. 3/3 pass.
- **Mutation (all reverted, `git status` clean):** re-attach moves the slot to the top → 2 new tests fail (timeout,
  `webgl`); `terminated` reloads `active()` instead of its slot → «covered page's process killed» fails; `unavailable`
  unloads every slot → «gallery's page unavailable» fails.
- **Gate:** `bun test apps/mobile/test` 6832 pass / 0 fail; `bun run lint` clean; `bun run typecheck` clean.
- **Regression attacks:** stale attach after close (guarded by `slots.includes`), `terminated` on an unloaded slot
  (no-op), inFlight carrying its own port + stamp (the poster path uses the stamp it was asked with) — all hold.
  LOW, not blocking: tile jobs asked before the gallery's page has loaded still go to the covered session page (as
  in round 1); a stall there leaves those tiles on the cube until the gallery is reopened.
