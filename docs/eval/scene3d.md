# eval/scene3d — interactive 3D in the chat (physics evaluated)

> **Status:** context · review (eval — a decision record, no code)
> **Branch:** none — an `eval` is committed directly to `main` (AGENTS §10)
> Type: eval · Size: L (to split) · Blast: cross-module (new model tool + phone/TUI renderers; load-bearing if it touches the artifact store/protocol) · Suited: opus
> **Changelog:** none (an eval ships no code; each promoted slice names its own fragment)

## Context

*— claude-opus-5-5, 2026-12-08*

### The ask

Owner, 2026-12-08 (verbatim): «Possiamo creare un tool per rendere un modello
capace di creare 3d e permettere a tentacle di renderizzarlo nella chat?» — then
«Sarebbe top con la possibilità di fisica applicata ma valutiamo».

The reference the owner showed: an interactive 3D model of a balcony with real
measures, rendered **inline in the chat**, drag to rotate, pinch to zoom, a
full-screen button, and named variant buttons («Sera», «Tenda», «Dall'alto»,
«Insieme») that switch lighting, show/hide an awning, move the camera, or
combine them.

### The question this eval decides

Can a model (including a mid, text-only model such as Qwen4-35B) describe a 3D
scene that tentacle renders inline, interactively, on the iPhone and usefully on
the Mac — without ever running model-written code — and should physics be part of
it? Seven sub-decisions, each below with options and a recommendation: (1) the
model-facing format, (2) physics, (3) the phone renderer, (4) Mac/TUI, (5)
persistence, versioning, security, (6) slices, (7) the Italian copy to mock.

### What we already have (verified against the source)

- **A data-only tool drawn by trusted client code — the `chart` tool.**
  `packages/tools/src/chart.ts:5-11`: "What this module does NOT do is draw. The
  spec IS the tool call's arguments, so each client renders inline from the row it
  already has … nothing here needs the wire, an artifact read or a protocol bump."
  `permission: "none"` (`chart.ts:69`) because a chart is showing, never acting,
  and "a client re-validates before drawing, so the worst a forgery does is draw
  nothing" (`chart.ts:13-15`). Validation errors are returned all at once, each
  with its fix, so a small model repairs in one retry (`chart.ts:74-79`). The
  canonical spec is also `present`ed as a client-kind artifact (`chart.ts:98-116`).
  Design: `docs/feat/model-charts.md:145-157` (D1: the spec is the tool call, the
  artifact is the index; survives compaction via the artifact manifest), D7 (no
  `PROTOCOL_VERSION` bump: a new tool name and its arguments are data).
- **The client re-validates.** Phone: `apps/mobile/src/chart-row.ts:84-85`
  (`chartRowView` → `null` unless `drawsAsChart`), gallery tiles go through the
  same function so "a pod-forged or newer-than-this-build spec lays out nothing"
  (`chart-row.ts:135-137`). TUI: `packages/tui/src/chart-lines.ts:1084`
  (`validateChartSpec(raw)` before drawing), wired by one branch in
  `packages/tui/src/render-lines.ts:929` (`chartRow`) / `:1055`.
- **A trusted WebView running OUR bundled script on MODEL data — the `diagram`
  tool (the closest precedent).** `docs/feat/model-diagrams.md` D6:
  model-artifacts' viewer forbids a bridge and runs scripts off, "mermaid needs
  scripts. So:" one hidden renderer WebView loaded with OUR page (bundled
  `mermaid.min.js` + a driver) under `artifactCsp()` offline; the source enters
  "as a JSON string literal, never concatenated into code"; the reply is untrusted
  and accepted only through a pure shape check. As built:
  `apps/mobile/src/ui/diagram/DiagramRenderer.tsx:1-8` ("the only WebView in the
  app with an `onMessage`"), its props `apps/mobile/src/diagram-display.ts:99-101`
  (`htmlViewerProps({ body: page, network: false, scripts: true })`), the page an
  asset loaded at `apps/mobile/src/diagram-render-expo.ts:44-56`. Bundle size
  measured today: `apps/mobile/assets/diagram/renderer.html` = **3.4 MB** (`du -h`).
  Display is then an **inert** WebView (scripts off) showing the returned SVG.
- **Model HTML artifacts: scripts OFF, network OFF.**
  `apps/mobile/src/artifact-viewer.ts:30-45` (`scripts` is `false` for every kind
  today; `canRunScripts` only offers a per-open "Run scripts" tap) and `:76-80`
  (`viewerFor` → `scripts: false`). The rationale at `:70-74`: the escape suite
  has not run, and "WebRTC — which CSP does not govern — is a beacon a hostile
  page gets for free". Isolation flags as data at `:96-130` (incognito, no file
  access, no window.open, no bridge, `originWhitelist ["*"]` so the predicate
  sees every URL), navigation only to the initial source (`:180-183`).
- **One CSP for Mac and phone.** `packages/core/src/artifact-csp.ts:25-35`
  (offline: `default-src 'none'`, `script-src 'unsafe-inline'`, `connect-src
  'none'`, images `data:`/`blob:` only), prepended as the document's first bytes
  so a page's own `<meta>` can only tighten it (`:14-17`).
- **TUI artifact opening.** `packages/tui/src/artifact-open.ts:1-18`: temp file
  names are ours (`<sha8>.<ext>`), HTML/SVG CSP-wrapped with the phone's string,
  pod bytes always ask (AGENTS §7: a pod is not trusted), nothing remembered.
  The diagram's Mac path (`model-diagrams.md` D8) already opens a page built from
  `artifactCsp()` + the pinned bundle embedded with `import … with { type: "text" }`
  + the source as `<script type="application/json">`.
- **Artifact kinds.** `packages/protocol/src/artifact.ts:50-65`: `"chart"` is a
  CLIENT kind, "a build whose list predates it files the artifact as `other` — the
  same narrow, no special case, no protocol version". Artifact cap
  `MAX_ARTIFACT_BYTES = 20 MiB` (`artifact.ts:41`).
- **Session apps** (`packages/tools/src/app-publish.ts:1-6`) publish an HTML page
  the user was already shown as a public page, behind its own ask on the one
  broker — relevant only as "what this eval must NOT become": a 3D scene is shown
  in the chat, never published.
- **Persistence of tool results.** The transcript row is the tool call
  (`ChatMessage` tool call args + the result line) in the per-session log
  (AGENTS §7, persistence bullet); a reload redraws a chart from its args, and a
  compacted segment's row is gone unless `sessions.keepSuperseded`, which is why
  the chart is ALSO an artifact (`model-charts.md:150-157`).
- **Stack.** Phone: Expo 58.0.17, React 19.3.0, `react-native-webview` 14.0.1
  (`apps/mobile/package.json:14,35,40`). TUI: Ink 5 / React 18 (AGENTS §6).

### External facts (cited)

- **three.js**: MIT, current release r186 (September 2026: native Gaussian
  splatting, WebGPU work) — [github.com/mrdoob/three.js/releases](https://www.github.com/mrdoob/three.js/releases),
  [cgworld.jp r186](https://cgworld.jp/flashnews/01-202610-Threejs-r186.html).
  No authoritative minified size found; **to measure at S1** against the 3.4 MB
  mermaid page we already ship.
- **WebGL 2 on iOS**: default-on since Safari 15 on recent hardware
  ([Khronos wiki](https://wikis.khronos.org/webgl/Implementations/SafariiOS),
  WebKit [r267027](https://trac.webkit.org/r267027)); early-iOS-15 WKWebView
  crash reports existed ([WebKit bug 228904](https://bugs.webkit.org/show_bug.cgi?id=228904))
  — a WebGL-1 fallback costs nothing in three.js's WebGLRenderer and S2 checks it.
- **Rapier** (`@dimforge/rapier3d-compat`): Apache-2.0; the `-compat` build
  inlines the WASM as base64 (no separate `.wasm` fetch — matters under
  `connect-src 'none'`); JS release ~0.19 tracking the Rust crate (0.34)
  ([npm](https://npmjs.com/package/%40dimforge%2Frapier3d-compat),
  [docs.rs](https://docs.rs/crate/rapier3d/0.34.0/source/README.md)); size
  figures disagree (≈300–600 KB vs ≈1.4 MB —
  [skills.sh](https://skills.sh/openaec-foundation/three.js-claude-skill-package/threejs-impl-physics),
  [cinevva](https://app.cinevva.com/tutorials/2026-01-18-game-physics-libraries)) → measure.
- **cannon-es** (pmndrs): pure JS, ≈100–150 KB (same two sources); maintenance
  low (related repos last pushed 2023–2024 —
  [ecosyste.ms](https://issues.ecosyste.ms/hosts/GitHub/repositories/pmndrs%2Fcannon-es)).
- **Jolt** (`jolt-physics`, JoltPhysics.js): MIT, active (≈0.39 on
  [jsDelivr](https://www.jsdelivr.com/package/npm/jolt-physics)), large package
  (unpacked ≈12–20 MB across builds — [snyk](https://snyk.io/advisor/npm-package/jolt-physics)).
- **Native options**: `@react-three/native` (R3F v10 split) needs React ≥ 19 and
  `expo-gl` ([github.com/pmndrs/native](https://github.com/pmndrs/native),
  [expo gl-view](https://docs.expo.dev/versions/latest/sdk/gl-view.md)); `expo-three`
  warns simulators do not work well ([expo-three](https://github.com/expo/expo-three)).
  **SceneKit is soft-deprecated** (maintenance mode; RealityKit recommended) —
  [WWDC25 session 288](https://developer.apple.com/videos/play/wwdc2025/288/),
  [Apple forums](https://developer.apple.com/forums/thread/795520).

### Decisions

#### D1 — the model-facing format

| | Declarative scene JSON (ours) | glTF input | Model-written three.js code |
|---|---|---|---|
| Tokens (balcony, ~40 objects; estimate, S0 measures) | ~1.5–2.5k | vertex buffers: impractical to write by hand | ~3–5k + boilerplate |
| Mid model (Qwen4-35B, text-only) | within reach: the same skill as `chart` JSON (ids, numbers, enums) | cannot author meshes/accessors/base64 buffers | API drift between revisions, silent runtime errors, can't see the result |
| Validation | pure validator, every error with its fix (`chart.ts:74-79` pattern) | schema-valid ≠ sensible; external URIs/textures to strip | only by running it |
| Security | data, drawn by our code | data, but big binary input | **model code runs** — breaks the scripts-off rule (`artifact-viewer.ts:30-45`) |

**Recommendation: a declarative scene JSON, tool `scene3d`, chart-shaped.**
Units metres, y-up, right-handed, origin on the floor, rotations in degrees
(models write degrees more reliably than radians). Shape (illustrative, S1 pins it):

```json
{"v":1,"title":"Balcone","units":"m",
 "objects":[
  {"id":"soletta","type":"box","size":[4.2,0.15,1.3],"at":[0,0,0],"material":"cemento"},
  {"id":"ringhiera","type":"extrusion","profile":[[0,0],[4.2,0],[4.2,1.0],[0,1.0]],"depth":0.02,"at":[-2.1,0.15,0.64],"material":"vetro"},
  {"id":"vaso","type":"lathe","profile":[[0.12,0],[0.16,0.35],[0.15,0.36]],"at":[1.6,0.15,0.3]},
  {"id":"tenda","type":"box","size":[4.2,0.02,1.4],"at":[0,2.6,0.1],"rotate":[-12,0,0],"material":"tela","hidden":true},
  {"id":"tavolo","type":"group","at":[0,0.15,0],"children":[{"type":"cylinder","radius":0.35,"height":0.03,"at":[0,0.72,0]}]}],
 "materials":{"cemento":{"color":"#b9b4ab","roughness":0.9},"vetro":{"color":"#cfe8f0","opacity":0.3},"tela":{"color":"#c0392b"}},
 "lights":{"preset":"giorno"},
 "camera":{"position":[3,2.2,4],"target":[0,0.8,0]},
 "dimensions":[{"from":[-2.1,0.15,0.65],"to":[2.1,0.15,0.65],"label":"4,20 m"}],
 "labels":[{"at":[1.6,0.6,0.3],"text":"vaso"}],
 "variants":[
  {"name":"Sera","lights":{"preset":"sera"}},
  {"name":"Tenda","show":["tenda"]},
  {"name":"Dall'alto","camera":{"position":[0,6,0.01],"target":[0,0,0]}},
  {"name":"Insieme","show":["tenda"],"lights":{"preset":"sera"}}]}
```

Primitives v1: `box`, `cylinder` (incl. cone via two radii), `sphere`,
`plane`, `extrusion` (2D polygon + depth, optional holes — railings, irregular
slabs, walls with windows), `lathe` (profile revolved — pots, columns), `group`
(transforms compose). Materials: colour, roughness, metalness, opacity — **no
textures, no images in v1** (nothing to fetch, nothing to decode). Lights: named
presets (`giorno`, `sera`, `notte`, `studio`) plus up to a few explicit
directional/point lights. Variants are **exclusive buttons**, each a set of
overrides (show/hide ids, material overrides, light preset, camera); a scene with
no variants shows no button row. A `dimension` draws a measure line with its label
(the reference's «real measures» — the model writes the label, the client does not
compute units). Styling-free in the chart sense: fonts, label chips, grid, shadows
are the app's.

The tool's job (as `chart.ts`): validate, return ALL errors with fixes in one
message (`"objects[3].size: 3 numbers in metres, e.g. [1.2,0.1,0.6]"`), return
one summary line the model reads and old clients show
(`Scena "Balcone": 27 oggetti, 4 varianti, 4,2 × 1,3 × 2,6 m`), `present` the
canonical JSON as client kind `scene3d`. `permission: "none"`, `concurrency: () => []`.

glTF: **not v1**. A later, separate kind ("show the `.glb` in the workspace") is
plausible — it is data — but it is an import path for user files (external URIs
and textures to forbid), not a model-authoring format.

#### D2 — physics («valutiamo»)

What it would mean: rigid bodies under gravity that collide and rest, simple
joints (hinge for a door/awning, fixed, spherical), a play/pause/reset control,
**deterministic fixed-step** simulation (dt = 1/60, the same result on every
open, so "reset" really resets and a reload replays the same thing).

How the model would declare it (an additive `physics` block, schema `v:1`
unchanged for readers that ignore it):
`"physics":{"gravity":[0,-9.81,0],"bodies":{"palla":{"type":"dynamic","mass":0.4,"velocity":[2,3,0],"restitution":0.6},"soletta":{"type":"static"}},"joints":[{"type":"hinge","a":"tenda","b":"muro","anchor":[0,2.6,0.6],"axis":[1,0,0]}]}`.
Colliders derived from the primitive (box/sphere/cylinder exact; extrusion/lathe
as convex hull) — the model never writes collider geometry.

Engines:

| | Rapier (`rapier3d-compat`) | cannon-es | Jolt (`jolt-physics`) |
|---|---|---|---|
| Licence | Apache-2.0 | MIT | MIT |
| Form | WASM inlined as base64 (works offline, no `.wasm` fetch) | pure JS | WASM, several builds |
| Size | ≈0.3–1.4 MB (sources disagree; measure) | ≈100–150 KB | largest (unpacked 12–20 MB) |
| Status | active, tracks the Rust crate | low maintenance | active |
| Determinism | advertised cross-platform (verify in S5) | JS float, not guaranteed | strong, but size |

iPhone performance: a few hundred simple rigid bodies at 60 Hz is within the
range these engines target on mobile; the limits below (≤ 200 bodies, ≤ 4
substeps per frame, auto-pause at 30 s, pause on background/off-screen) keep it
bounded. Unmeasured on our device — S5's first check.

**Recommendation: physics is NOT v1.** It is a later slice (S5), engine
**Rapier** (licence, offline-friendly compat build, activity, determinism), added
to the same bundled page only when a scene declares `physics`. Reasons: the
owner's reference needs none of it; it multiplies the validator surface (mass,
joints, initial states), and v1's value (a model that draws a real-measure
object you can rotate) is complete without it. The schema reserves the `physics`
key now so S5 is additive.

#### D3 — the phone renderer

| | three.js in a TRUSTED WebView we ship | `expo-gl` + R3F native | SceneKit/RealityKit native module |
|---|---|---|---|
| Bundle | one HTML asset (three.js min + driver; size to measure; mermaid's is 3.4 MB) | `three` in the JS bundle + `expo-gl` | none in JS; a Swift module per platform |
| GL | WebGL 2 (iOS 15+), WebGL 1 fallback | GLES via expo-gl; known gaps (textures, controls; simulator poor) | Metal |
| Gestures | inside the page (pointer events), one well-known orbit control | RN gesture handler, ours to write | native, ours to bridge |
| Parity | **the same page** runs on the Mac browser and a future web client (`docs/eval/web-client.md`) | phone only | iOS only; SceneKit soft-deprecated; Android none |
| Precedent | `diagram` D6 exactly | none in repo | none in repo |

**Recommendation: three.js in a trusted WebView we ship**, the `diagram`
pattern. Does it keep the owner's scripts-off rule for MODEL code? **Yes, and
here is the exact line:** the rule (`artifact-viewer.ts:30-45`, `:76-80`) is about
model-supplied HTML/JS; this WebView is not `viewerFor`'s, it is a separate,
`DiagramRenderer`-shaped viewer whose page is OUR pinned bundle under
`artifactCsp()` offline (`artifact-csp.ts:25-35`: no fetch, no remote script, no
frames). Model input enters only as **data**: the client re-validates it with the
same pure validator (`chart-row.ts:84` pattern), then injects it as a JSON string
literal parsed by `JSON.parse` (never concatenated into code, never `eval`, never
`innerHTML` — labels are canvas textures). Scripts run, but none of them is the
model's. What it does NOT buy, stated honestly: the display WebView must stay
interactive, so unlike the diagram's inert display it keeps scripts on — a
hostile scene's only lever is a bug in our validator or three.js's geometry code,
bounded by the limits in D5. The bridge, if any (a poster PNG back, an error),
goes through a pure acceptor (`diagram-bridge.ts` rule: exact shape, size cap, an
id we asked for).

Inline vs card: **inline**, like the reference — a 4:3 live view in the
transcript, variant chips under it, a ⤢ for full screen. Two constraints decide
the details: (a) a one-finger drag inside a WebView inside the transcript's list
fights vertical scrolling → the inline view is **activated by a tap** (then drag
rotates, pinch zooms; scrolling the row away or a tap outside deactivates); full
screen has no such conflict; (b) WebGL contexts cost memory → **one live view at
a time**; every other scene row shows its cached **poster** (a PNG the renderer
produced, cached by `sha256(canonical)` like the diagram cache). Reduce Motion: no
auto-turn, variant switches cut instead of animate.

#### D4 — Mac / TUI

Options: (a) a still thumbnail rendered server-side (a headless GL renderer in
the daemon — heavy dependency, and a picture is not interactive); (b) a card +
open in the browser with the same bundled page; (c) a braille wireframe in the
terminal + (b).

**Recommendation: (c).** Compact row: caption `Balcone · 3D · 27 oggetti ·
^X^O apri` then a small **braille wireframe** (pure projection of each
primitive's edges at the scene's camera, the `chart-lines.ts` braille machinery
— `render-lines.ts:929` gets a `scene3dRow` branch beside `chartRow`/`diagramRow`).
Expanded (Ctrl+O): bigger wireframe, the dimension labels, the variant names
listed. `Ctrl+X Ctrl+O` opens the full interactive view in the browser: the
diagram D8 recipe — `artifactCsp()` + the pinned three.js page embedded in the
binary + the scene as `<script type="application/json">`, written by
`artifact-open.ts`'s own rules (our temp name, pod origin ⇒ confirm, never with
network). Mac/iPhone parity is then real: same page, same variants, same
camera, same lights; only the terminal's preview is a wireframe.

#### D5 — persistence, versioning, security

- **Persistence:** chart D1 unchanged — the scene is the tool call's args
  (reload redraws from the log, on every runtime, pods included) and also a
  client-kind `scene3d` artifact (gallery, hub, survives compaction). No new
  persisted format, no new wire method → **no `PROTOCOL_VERSION` bump, no
  `protocol.d/` note** (chart D7). Blast stays cross-module unless a slice ever
  needs a new artifact *wire* kind or a server-side render (then load-bearing,
  and its own eval).
- **Size cap:** canonical scene ≤ 64 KiB (≈16k tokens; the balcony is ~5 KB).
  Over the cap the tool refuses with the count to cut. Far under
  `MAX_ARTIFACT_BYTES`.
- **Versioning:** `"v":1` required. A client reading `v` greater than it knows
  draws nothing and shows the generic row + the summary line (the chart rule,
  `chart-row.ts:135-137`). Within `v:1`, new optional keys are additive; an
  unknown primitive `type` is **skipped and counted** by the client
  («2 oggetti non mostrati: aggiorna l'app»), while the tool (the newest
  validator) refuses it with the list of valid types. Light presets unknown to
  an older client fall back to `giorno`.
- **Security limits (validator, both ends):** ≤ 500 objects, group depth ≤ 8,
  ≤ 200k triangles (computed from segment counts, which the validator clamps),
  ≤ 64 profile points per extrusion/lathe, ≤ 8 lights, ≤ 12 variants, ≤ 50
  labels and 50 dimensions, label text ≤ 80 chars, every number finite and
  within ±10 km. No textures, images, fonts or URLs anywhere in the schema; CSP
  offline; no network toggle for this viewer. Physics (S5): ≤ 200 bodies, ≤ 20
  joints, fixed dt, ≤ 4 substeps per frame, auto-pause at 30 s.
- **Pod origin (AGENTS §7):** a pod can forge the args; the client re-validates,
  and the worst outcome is "draws nothing" or a bounded scene. No laptop effect
  is requested, so no ask.

#### D6 — slices

| Slice | What | Size | Blast |
|---|---|---|---|
| **S0** | HTML mockups (phone inline/active/full screen/variants; TUI row) per `docs/MOCKUP-BRIEF.md` + a **format bench**: 10 prompts (balcony, room, shelf, staircase…) × Qwen4-35B and a strong model, first-try validity, validity after one retry, tokens | S | contained |
| **S1** | `packages/core/src/scene3d/` (spec, validator with fixes, canonical, summary, limits) + `packages/tools/src/scene3d.ts` + label; old clients see the generic row | M | contained |
| **S2** | Phone: `gen-scene3d-renderer.ts` (bundled three.js page), viewer props via `htmlViewerProps({scripts:true, network:false})`, inline tap-to-activate view + variant chips + full screen + poster cache, one live view | L → split S2a (full screen + variants, inline poster) / S2b (inline live) | cross-module |
| **S3** | TUI: braille wireframe row + `^X^O` browser open with the same page | M | contained |
| **S4** | Client artifact kind `scene3d` + gallery thumbnail (the poster) | S | cross-module |
| **S5** | Physics (Rapier) — its own promotion after S2 has shipped and been used | L | cross-module |

**Smallest useful first slice:** S1 + S2a — the model can draw a real-measure
scene, the phone shows it in the chat (poster inline) and a tap opens it full
screen, rotatable, zoomable, with the variants. S2b (live inline) follows once
the scroll/gesture behaviour is seen on a device.

#### D7 — what the user sees (Italian, to mock in S0)

- Inline row: caption `Balcone · 3D`; under the view the chips `Sera · Tenda ·
  Dall'alto · Insieme` (the model's names); hint on an inactive view «tocca per
  ruotare»; on an active view «trascina per ruotare · pizzica per lo zoom».
- Buttons: «Schermo intero», «Reimposta vista», «Chiudi»; with physics (S5)
  «Avvia», «Pausa», «Ricomincia».
- While loading: «Preparo la scena…»; failure: «Non riesco a mostrare questa
  scena» + «Mostra descrizione» (the canonical JSON).
- Newer-than-the-app scene: «Questa scena richiede una versione più recente
  dell'app»; skipped objects: «2 oggetti non mostrati: aggiorna l'app».
- VoiceOver: «Scena 3D, Balcone, 27 oggetti, 4,2 per 1,3 per 2,6 metri», actions
  per variant.
- TUI caption: `Balcone · 3D · 27 oggetti · ^X^O apri nel browser`.

### Open questions for the owner

- **Q1** Inline activation: tap-to-activate (recommended, no scroll conflict) or
  always-live drag like the reference (risks hijacking the scroll)?
- **Q2** Variants exclusive (recommended) or combinable toggles («Tenda» on top
  of «Sera»)? The reference's «Insieme» suggests exclusive presets.
- **Q3** Physics: confirm "later slice (S5), Rapier", or drop it until a concrete
  use case appears?
- **Q4** Scene cap 64 KiB and no textures in v1 — acceptable?
- **Q5** glTF/`.glb` viewing of workspace files: a separate future eval, or out?

## Implementation

*(empty until promoted — AGENTS §10)*

## Execution

*(empty until promoted — AGENTS §10)*

## Review

*— claude-opus-5-5, 2026-12-08*

**Verdict: feasible, worth building, chart + diagram shaped.** Every hard part
has an in-repo precedent: the data-only tool and client re-validation
(`chart.ts`, `chart-row.ts:84`), the trusted bundled-script WebView under the
offline CSP (`DiagramRenderer.tsx`, `diagram-display.ts:99-101`), the Mac browser
open (`artifact-open.ts`, diagram D8), the client artifact kind with no protocol
bump (`artifact.ts:50-55`). Nothing here touches a §7 invariant if the slices
stay as written.

Adversarial notes against this eval's own recommendation:

- **The scripts-off claim is narrower than it sounds.** The diagram keeps its
  *display* inert; a 3D display cannot be. The honest guarantee is "no model
  code runs", not "no scripts run on model input". The residual risk is a parser
  or geometry bug in our page; the limits in D5 and the JSON-only entry bound it.
  S2's Review must attack exactly this (oversized segment counts, NaN smuggled
  through a profile, a label that tries markup).
- **Token and size figures are estimates.** The format table's token counts and
  every bundle size (three.js, Rapier) are unmeasured; S0's bench and S1/S2's
  build step must replace them with numbers before the slice docs are approved.
- **Gesture conflict is predicted, not observed.** The tap-to-activate choice
  rests on the expectation that a WebView in the transcript list fights the
  vertical scroll; S2a ships full screen first precisely so this is decided on a
  device, not argued (Q1).
- **Mid-model capability is unproven.** The claim that Qwen4-35B can write the
  scene rests on its `chart` performance; S0's bench is the falsifiable test
  (target: ≥ 80 % valid after one retry on the 10 prompts). If it fails, the
  answer is a smaller primitive set, not model-written code.
- **Physics is deferred, not designed.** D2 picks an engine on licence/offline
  form/activity; determinism and iPhone performance are vendor claims until S5
  measures them.

### Owner decision (2026-12-08)

- **Inline, not a page:** «Inoltre non come pagina a parte ma proprio nella chat» — the scene renders INLINE in the transcript (rotate/zoom in place); full screen is only an option from the inline view. Any option above that renders as a card + separate page is out.

*— claude-opus-5-5, 2026-12-08 (orchestrator, recording the owner)*

### Owner decisions — open questions (2026-12-09, «tutto come consigli»)

- **Q1:** tap-to-activate inline view (no scroll conflict).
- **Q2:** variants are exclusive presets (one at a time).
- **Q3:** physics later, its own slice (S5), Rapier; v1 is the scene only.
- **Q4:** scene cap 64 KiB, no textures in v1.
- **Q5:** glTF/`.glb` viewing of workspace files = a separate future eval.

Next: S0 — HTML mockups (≥2 variants each, `docs/MOCKUP-BRIEF.md`) + the format bench.

*— claude-opus-5-5, 2026-12-09 (orchestrator, recording the owner's answers)*
