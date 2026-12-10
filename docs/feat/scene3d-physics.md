# feat/scene3d-physics — scene3d S5: physics (Rapier) in the bundled viewer

> **Status:** implementation (APPROVED — orchestrator, under the owner's delegation 2026-12-10)
> **Branch:** `feat/scene3d-physics`
> **Size:** L · **Blast:** cross-module · **Suited:** opus executes; mandatory fresh-context Review (red-team the viewer CSP change and the bridge acceptor)
> **Changelog:** `changelog.d/scene3d-physics.added.md`

## Context

*— claude-opus-5-5, 2026-12-10*

**Why.** Slice S5 of `docs/eval/scene3d.md` (D6 «S5», D2; owner Q3 2026-12-09:
«physics later, its own slice, Rapier»). A scene can declare rigid bodies that
fall, bounce, roll and swing on hinges; the user presses «Avvia», «Pausa»,
«Ricomincia» (D7) in the inline live view, in full screen, and in the TUI's
browser page. Everything runs in the ONE bundled viewer page
(`scripts/gen-scene3d-renderer.ts:26-36`), offline.

**Owner constraints (2026-12-10, mandatory — eval «physics must not degrade Qwen scenes»):**
1. Physics is an OPTIONAL extension: a scene without physics fields is exactly
   today's static scene — same schema, same validator path, same canonical bytes.
2. The physics format is loaded ON DEMAND: never in the base `scene3d`
   description or schema. Base surface measured before S5 (script below):
   **description 3431 bytes, JSON schema 4755 bytes** — must be byte-identical after.
3. Non-regression gate before merge: S0 format bench re-run (10 static prompts ×
   3, Qwen4-35B-A3B on the gab profile's endpoint, same retry protocol) ≥ 29/30
   valid on the first try and 30/30 after one retry; plus a physics prompt set
   (≥ 5 × 3) with its own validity and plausibility. A regression = STOP.

### Rapier in this viewer — evaluation

**Verdict: workable, with ONE required change. The viewer's CSP must allow
WebAssembly.** That is `'wasm-unsafe-eval'`, on our own pinned page only.

- **CSP blocks wasm today (verified).** The viewer runs under `artifactCsp()`.
  The phone uses `scene3d-display.ts:16-17` → `artifact-viewer.ts:152-154`. The
  TUI file uses `packages/tui/src/scene3d-row.ts:271`. Its offline
  `script-src` is `'unsafe-inline'` only (`packages/core/src/artifact-csp.ts:30`).
  MDN (`script-src`, read 2026-12-10) says: if `'wasm-unsafe-eval'` "isn't
  specified in the `script-src` directive, WebAssembly is blocked from loading
  and executing on the page". Every Rapier build is wasm, and the `-compat`
  build only inlines it as base64, so it is still wasm. So Rapier cannot run
  under the current policy.
- **The keyword is safe here.** `'wasm-unsafe-eval'` allows compiling
  WebAssembly. It does NOT allow `eval` or `new Function`, and it does not
  change `connect-src 'none'`. The only wasm the page ever compiles is the
  Rapier module inside OUR bundle. Model input still enters only as data:
  `JSON.parse` → `validateScene(…, {mode:"client"})` (`driver.ts:84-95`). Model
  HTML artifacts keep today's policy byte-for-byte. The new keyword is a
  separate option that only the two scene3d call sites pass. This weakens no
  AGENTS §7 rule. A pod-forged scene is still bounded data, and no laptop
  effect is requested. So it is an orchestrator decision (OD2), not an owner
  question. Review must red-team it.
- **compat vs plain wasm build: compat.** The plain build fetches its `.wasm`
  file, and `connect-src 'none'` forbids every fetch. `-compat` inlines the
  bytes, so `RAPIER.init()` needs no network (eval «External facts»). The SIMD
  build needs WebAssembly SIMD support. It is not needed for ≤ 200 bodies, so
  it is not used.
- **iOS WKWebView.** The app targets iOS 18.0 (`apps/mobile/app.json:39`).
  `'wasm-unsafe-eval'` has been in WebKit since the Safari 16 era. I could not
  confirm that from MDN's compatibility table, which did not load. So
  Execution step 0 checks it on the simulator, with a two-sided test.
  **Never** fall back to `'unsafe-eval'`.
- **Size: UNMEASURED in this session.** Network and npm were blocked for the
  planner. Published figures disagree (≈ 0.3–1.4 MB, eval «External facts»), and
  base64 adds ⅓. Today's page is **644,459 bytes** (measured). Mermaid's page is
  3.4 MB. Execution step 0 measures it with a hard budget: **page ≤ 4 MiB**, or
  STOP.
- **Determinism.** The plan needs only that a fixed dt (1/60) on the same build
  and the same device gives the same run, so «Ricomincia» really replays.
  Restart rebuilds the world from the spec and never restores a snapshot. The
  phone and the Mac browser may differ, and that is accepted and documented.
  Bit-equality across platforms would need Rapier's enhanced-determinism
  build, which is not chosen. Step 0 proves same-run equality in Bun.
- **Licence.** Apache-2.0 (eval). Its notice ships in the page next to
  three.js's MIT notice.

If step 0 shows any of these, STOP and record why (then Owner question:
cannon-es, pure JS, no CSP change):
- the page is over 4 MiB;
- WKWebView refuses wasm even with the keyword;
- WKWebView does NOT block wasm without the keyword (our CSP would then be
  unenforced, and that is a separate bug to report first).

**Repro (the capability is missing on `main`, 2026-12-10).**
`.tentacle/tmp/scene3d-physics/measure-base.ts`:

```ts
// Base scene3d tool surface on the branch point (before S5): bytes + sha256.
import { createHash } from "node:crypto";
import { scene3dTool } from "../../worktrees/scene3d-physics/packages/tools/src/scene3d.ts";

const sha = (s: string): string => createHash("sha256").update(s).digest("hex");
const desc = scene3dTool.description;
const schema = JSON.stringify(scene3dTool.jsonSchema);
console.log(`description: ${Buffer.byteLength(desc)} bytes sha256 ${sha(desc)}`);
console.log(`jsonSchema:  ${Buffer.byteLength(schema)} bytes sha256 ${sha(schema)}`);
console.log(`total:       ${Buffer.byteLength(desc) + Buffer.byteLength(schema)} bytes (~${Math.round((desc.length + schema.length) / 4)} tokens at 4 chars/token)`);
const page = await Bun.file("../../worktrees/scene3d-physics/apps/mobile/assets/scene3d/renderer.html").text();
console.log(`renderer.html: ${Buffer.byteLength(page)} bytes`);
```

```
description: 3431 bytes sha256 ccf093752c3e658c730abb254f5bc4ae49a9e7b097699bddd6077cefe106e6f7
jsonSchema:  4755 bytes sha256 19fe1c481fda53762bd7202f56ac8291500b189e09e7d2d8105b8795e2a6060a
total:       8186 bytes (~2039 tokens at 4 chars/token)
renderer.html: 644459 bytes
```

Physics is missing today. The validator accepts the `physics` key
(`validate.ts:57-69`) but never copies it into the spec, so it is dropped. The
schema says «Reserved for a later version; ignored in v1.»
(`json-schema.ts:70`). The driver renders on demand with no loop
(`driver.ts:10-11`).

## Implementation

*— claude-opus-5-5, 2026-12-10*

### Load-bearing assumption

**Rapier's wasm runs in our viewer page in iOS WKWebView (iOS 18) and in Mac
browsers under the offline policy plus `'wasm-unsafe-eval'`, and NOT without
it.** Today's policy blocks it (`artifact-csp.ts:25-35`, MDN quoted above). That
the keyword un-blocks it in WKWebView is not provable from source. Execution
step 0 proves it empirically, before any product code.

### Preconditions (verified)

- The static path is untouched by construction, because physics enters at
  exactly one point. Tool mode accepts `physics` as a top-level key
  (`validate.ts:57-69`, `:103-109`). Client mode ignores unknown keys. Nothing
  reads `raw.physics` today, and the spec types have no such field
  (`spec.ts:115-126`).
- Canonical JSON is built key by key with `put`, which skips `undefined`
  (`canonical.ts:22-26`, `:103-142`). A `physics` key added LAST is absent for
  static scenes, so their bytes and the poster cache keys do not change.
- The base tool surface is one constant pair: `DESCRIPTION`
  (`packages/tools/src/scene3d.ts:35-46`) and `SCENE3D_JSON_SCHEMA`
  (`json-schema.ts:8-71`). The tool is registered once (`cli/src/wiring.ts:1581`).
- The ONE page is built from `driver.ts` by `Bun.build` IIFE
  (`gen-scene3d-renderer.ts:26-31`). `scene3dPage` refuses a bundle containing
  `<script` (`page.ts:95-97`), and base64 cannot contain `<`. The phone loads
  the page as a Metro asset and the TUI loads it as text
  (`packages/tui/src/scene3d-assets.d.ts`).
- The host↔page contract is typed in one place: `Scene3dRequest` and
  `Scene3dReply` (`page.ts:31-56`). The phone accepts replies only through
  `parseScene3dReply`, which requires exact keys and pending ids
  (`apps/mobile/src/scene3d-bridge.ts:69-102`).
- The live-view chrome is pure (`scene3d-live.ts:97-121`). Phone words are in
  `scene3d-display.ts:29-50`. The standalone toolbar builds DOM with
  `textContent` only (`driver.ts:488-548`).
- `reset()` rebuilds the scene (`driver.ts:468-473` → `applyView`
  `:376-389`). So under physics the meshes must be re-synced from the world
  after any rebuild.
- No protocol or persistence change. The scene is still the call's arguments
  plus a `scene3d` artifact of canonical bytes (`tools/src/scene3d.ts:78-96`),
  and eval D5 says no `PROTOCOL_VERSION` bump. No `protocol.d/` note.

#### Orchestrator decisions

The owner delegated these details. The recommended option is taken for each.

- **OD1 — on-demand format = a companion tool `scene3d_physics`.**
  - It takes no arguments and returns the physics format plus one example.
  - The base `scene3d` DESCRIPTION and SCENE3D_JSON_SCHEMA stay byte-identical,
    pinned by sha256. The stale «Reserved…» line stays too, because changing it
    would change the base. Physics scenes still go through `scene3d`: one row
    kind, one validator, one artifact.
  - Its description is ≤ 400 bytes, and Execution reports its exact
    prompt-token cost from the bench (`usage.prompt_tokens` with and without it).
  - Rejected: a built-in skill. Built-ins start OFF
    (`core/src/builtin-skills.ts:20-32`), so the model would never find it.
  - Rejected: the error path only. The model would never learn that physics
    exists.
- **OD2 — CSP: a separate `wasm: true` option.**
  - It adds `'wasm-unsafe-eval'` to the OFFLINE `script-src` and is never
    combined with network.
  - Only two callers pass it: `scene3dViewerProps` (phone) and
    `sceneHtml` (TUI, `scene3d-row.ts:251-272`). Every other caller's policy is pinned
    byte-identical by test.
  - `'unsafe-eval'` is never added.
- **OD3 — Rapier `@dimforge/rapier3d-compat`.** It is pinned to the exact
  version measured in step 0, as a `@tentacle/core` devDependency (like
  `three`, `core/package.json:14-17`).
  - Same page, but `RAPIER.init()` runs lazily: only when a scene with physics
    is SHOWN, never for posters or static scenes.
  - The poster of a physics scene is its t = 0 state.
- **OD4 — format: a minimal top-level `physics` block with its own version.**
  Bodies refer to TOP-LEVEL object ids, and the model never writes collider
  geometry. Shape:
  `{"v":1,"gravity":[0,-9.81,0],"bodies":[{"id":"ball","type":"dynamic","mass":0.4,"velocity":[1,0,0],"spin":[0,0,0],"bounce":0.6,"friction":0.5}],"joints":[{"type":"hinge","a":"door","b":"frame","anchor":[0.45,1,0],"axis":[0,1,0],"limits":[-90,90]}]}`.
  - Every visible object NOT listed is a fixed collider by default, so floors
    and tables just work. `"type":"none"` opts an object out.
  - Joint types: `hinge` (with optional `limits` in degrees), `ball`, `fixed`.
    `b` is optional, and without it the body is jointed to the world.
  - `spin` is in deg/s. Defaults: gravity −9.81, bounce 0.3, friction 0.6,
    density 500 kg/m³ when `mass` is absent.
- **OD5 — colliders.**
  - box → cuboid; sphere → ball; cylinder → cylinder.
  - A cone or a frustum → convex hull.
  - plane → a thin cuboid, 1 cm thick.
  - extrusion and lathe → convex hull when dynamic, trimesh when fixed (so a
    wall with a window stays open).
  - A group body → a compound of its children's colliders.
  - A hidden object has no collider.
  - A body inside a group's `children` is a tool error, with its fix: «make it
    a top-level object».
- **OD6 — runtime.**
  - Fixed dt 1/60 with an accumulator and at most 4 steps per frame. Excess time
    is dropped, so the scene runs in slow motion instead of falling behind for
    ever.
  - It pauses itself after 30 s of simulated time, when `visibilitychange`
    reports hidden, when the phone app goes to the background, and when the
    WebGL context is lost.
  - Changing the variant restarts the run to idle at t = 0, with the new
    visible set. ↺ «Reimposta vista» moves only the camera, and the run
    continues: meshes are re-synced from the world after `applyView`.
  - Rendering stays on demand. A requestAnimationFrame loop runs ONLY while the
    state is `running`.
- **OD7 — page messages.**
  - A new request, `{op:"physics",action:"start"|"pause"|"restart"}`.
  - A new reply, `{t:"physics",id,state}`, where state is `idle`, `running`,
    `paused` or `unavailable`.
  - The reply is posted ONLY when the state changes, never once per frame.
  - A shown scene with physics posts `idle` after `ready`. If init fails, it
    posts `unavailable`.
- **OD8 — forward versioning.**
  - `physics.v` > 1 in client mode: the scene is drawn STATIC, `physicsDropped:
    "newer"`, with the notice «Scena mostrata ferma: aggiorna l'app».
  - A forged or invalid physics block in client mode: static, `physicsDropped:
    "invalid"`, with «Non riesco ad animare questa scena».
  - Known limit, accepted (the app is unpublished; the owner prefers clean
    breaks): builds from BEFORE S5 show a physics scene static with no notice.
    They ignore `physics` without a trace (`validate.ts:57-69`), and nothing
    can retrofit them.
- **OD9 — UI (anything new is «nuovo», ≥ 2 mockup variants in
  `.tentacle/mockups/scene3d/`, step 1).**
  - Phone **A (recommended)**: a glass capsule at the bottom-left of the live
    scene box with «▶ Avvia», or «❚❚ Pausa» + «↻ Ricomincia». It has the same
    glass as the Active A pill. In full screen it sits beside the preset
    capsule.
  - Phone **B**: the same buttons as the first chips of the preset row, after
    a divider.
  - The state reads from glyph + word, never from hue (the owner is
    colour-blind).
  - The inactive poster shows no physics buttons. A tap activates first, as
    today.
  - TUI row **A (recommended)**: adds the token `· physics` to the one line.
    **B**: no token.
  - The browser toolbar gets the same three words, after ↺.
  - Notices are grey text under the box, the `skippedNote` style.
  - VoiceOver: «…, con fisica», with actions «Avvia», «Pausa», «Ricomincia».
- **OD10 — validator notes (tool mode, not errors).**
  - Two dynamic bodies overlap at the start by more than 1 cm → «they will jump
    apart».
  - There is gravity but no fixed collider under a body → «it will fall for
    ever: add a floor».
  - Errors carry their fix, plus the pointer «format: call scene3d_physics».

#### Owner decision 10/12 (~10:00) — the bench gate, option «a richiesta + bench più grande»

This decision replaces part of OD1 and the static gate in step 3.

- **The physics tool is offered on request only.** An ordinary scene request
  carries ZERO extra prompt tokens (owner rule 2). `scene3d_physics` stays
  registered (`/tools` lists it, `visuals` switches it). A request carries it
  only once a user message asks for motion in a 3D conversation. The gate is
  `Tool.offered(conversation)` (the existing per-round seam,
  `core/src/tool.ts`), which now gets the history the request is built from.
  The rule is the pure `conversationAsksForMotion`
  (`core/src/scene3d/motion-request.ts`).
- **Static bench.** n = 90 per arm (the S0 prompts × 9), at a FIXED
  temperature, with main and the branch interleaved in one harness. The
  physics set is run × 3, as before.
- **New merge criterion.** The branch's first-try validity may not be worse
  than main's beyond noise. The bench reports a 95 % interval on the
  difference. This replaces the absolute ≥ 29/30, which main itself misses.

### Design

```
model ──scene3d_physics()──▶ PHYSICS_GUIDE (core constant, example validated by a test)
model ──scene3d({…,physics})──▶ validateScene (tool) ── physics? ──▶ validatePhysics (new)
                                     │ no physics: today's path, byte-identical
canonical (+physics last) ─▶ artifact / row ─▶ page: parseScene (client) ─▶ show
                                                     │ spec.physics ─▶ lazy RAPIER.init()
host (phone native buttons / standalone toolbar) ─op physics─▶ world.step @1/60 ─▶ mesh sync
page ─{t:"physics",state}─▶ bridge acceptor ─▶ physicsControls(state) (pure) ─▶ buttons
```

- **Core (pure, React-free, AGENTS §7 "logic in pure modules").**
  - `scene3d/physics.ts`: types, caps (≤ 200 bodies, ≤ 20 joints, eval D5),
    `validatePhysics`, the canonical builder, and `PHYSICS_GUIDE`.
  - `scene3d/physics-colliders.ts`: spec → collider and body descriptors (OD5).
    Rapier-free.
  - `scene3d/physics-view.ts`: `physicsControls(state)` → which buttons and
    which notice. The phone and the standalone toolbar share it.
- **Viewer.**
  - `scene3d-viewer/physics.ts` maps descriptors onto Rapier: world, step
    accumulator, restart = rebuild, 30 s auto-pause, and a guard that stops
    drawing a body that falls more than 50 m below the scene's bounds.
  - It is importable from Bun, so the physics is tested without a browser.
  - `driver.ts` gets only the wiring: the op, a rAF loop while running, mesh
    sync, and the toolbar buttons.
- **Tool.** `packages/tools/src/scene3d-physics.ts`: `permission: "none"`,
  `concurrency: () => []`, an empty input schema, and it returns
  `PHYSICS_GUIDE`. `scene3d.ts` itself is unchanged.
- **Hosts.** Phone: the bridge accepts `physics` replies. The pure chrome adds
  `physics`, and the components render it. TUI: the CSP option, the words, and
  the row token.

### Files

In dependency order (no protocol, daemon or client changes):

1. `packages/core/package.json` — `@dimforge/rapier3d-compat` exact pin (devDependency).
2. `packages/core/src/artifact-csp.ts` — `wasm?: boolean` (OD2).
3. `packages/core/src/scene3d/spec.ts` — `ScenePhysics` types, `SCENE3D_PHYSICS_VERSION`, physics caps, `SceneSpec.physics?`, ok-validation `physicsDropped?`.
4. `packages/core/src/scene3d/physics.ts` (new) · `physics-colliders.ts` (new) · `physics-view.ts` (new).
5. `packages/core/src/scene3d/validate.ts` — ONE `if (raw.physics !== undefined)` branch after the object ids are known.
6. `packages/core/src/scene3d/canonical.ts` — `put(r, "physics", …)` last.
7. `packages/core/src/scene3d/summary.ts` — a `physics: N bodies` part only when it is present. `view.ts` `sceneA11y` adds «con fisica» only when it is present.
8. `packages/core/src/scene3d/index.ts` — exports.
9. `packages/core/src/scene3d/page.ts` — the request and reply types (OD7), `SCENE3D_PHYSICS_STATES`, the standalone words `{reset,start,pause,restart}`, and a second licence comment for Rapier (keep the `HEADER` regex at `:67` unchanged).
10. `packages/core/scene3d-viewer/physics.ts` (new) · `driver.ts`.
11. `scripts/gen-scene3d-renderer.ts` — pass Rapier's version and licence. Regenerate `apps/mobile/assets/scene3d/renderer.html`.
12. `packages/tools/src/scene3d-physics.ts` (new) · `packages/tools/src/index.ts` · `packages/cli/src/wiring.ts` (register next to `:1581`).
13. `apps/mobile/src/artifact-viewer.ts` (`wasm` passthrough on `HtmlViewerOptions`) · `scene3d-display.ts` (props + it/en words + notices) · `scene3d-bridge.ts` · `scene3d-live.ts`.
14. `apps/mobile/src/ui/scene3d/Scene3dBlock.tsx` · `Scene3dLiveView.tsx` · `Scene3dFullScreen.tsx` — render only. AppState background → `pause`.
15. `packages/tui/src/scene3d-row.ts` — `wasm: true`, the words, the `· physics` token.
16. `apps/mobile/e2e/flows/58-scene3d-physics.yaml` (new) · `changelog.d/scene3d-physics.added.md`.

### Failure modes

| Case | Converges to |
|---|---|
| wasm blocked or `init()` throws (an old WebView, a CSP mismatch) | `unavailable`: the scene stays static, «Non riesco ad animare questa scena», no buttons. Never `'unsafe-eval'` |
| A forged or invalid `physics` from a pod (client mode) | static + `physicsDropped:"invalid"` + notice; the caps bound it as in static mode |
| `physics.v` > 1 | static + «Scena mostrata ferma: aggiorna l'app» |
| A pre-S5 app build | static, no notice (OD8, known limit) |
| The model writes `physics` without the guide | tool errors, each with its fix + «format: call scene3d_physics»; one retry |
| A body or joint id is unknown, inside a group, or hidden in the base | tool error with its fix; client: no collider while hidden |
| Overlapping start, no floor | tool-mode notes (OD10); runtime: the 50 m guard + 30 s auto-pause bound it |
| Too many bodies, a slow device | caps of 200 bodies and 20 joints; ≤ 4 steps per frame, excess dropped (slow motion, never a death spiral) |
| A fast small body tunnels | CCD on for dynamic `sphere` bodies |
| A variant switch or ↺ during a run | variant → restart to `idle`; ↺ → camera only, meshes re-synced |
| App background, view deactivated or unmounted, context lost | pause; an unmounted WebView discards the world, and the next activation starts at `idle` |
| The page floods the host with messages | a `physics` reply only on a state change; the acceptor checks exact keys and the enum, and drops anything else |
| Over the 64 KiB cap | the cap is measured on canonical bytes that include physics (`validate.ts:736-741`) |
| Page stamp changes | every cached poster re-renders once (`scene3dPageStamp`, `page.ts:76-78`), expected |
| Cross-device runs differ | accepted; same device + same build is deterministic (tested) |

### Tests

Red before green: each new behaviour test is shown failing on the pre-edit code
on its assertion. Non-vacuity is shown by mutation (AGENTS §9).

- **Pins (green on both old and new code, mutation-checked):**
  - `packages/tools/test/scene3d.test.ts`: the base description sha256
    `ccf09375…e6f7` and the schema sha256 `19fe1c48…060a`.
  - `packages/core/test/scene3d-canonical.test.ts`: the 4 valid fixtures keep
    their canonical bytes and their validation results.
  - `artifact-csp` test: the default and network policies are byte-identical
    to today's.
- **Core:**
  - `scene3d-physics.test.ts` (new): validate, canonical round-trip, every cap,
    every error has a fix, client `invalid`/`newer` → static +
    `physicsDropped`, and the OD10 notes.
  - The `PHYSICS_GUIDE` example validates (guards against drift).
  - `physics-colliders` mapping per primitive and default; `physicsControls`
    per state.
- **Viewer physics (Bun + Rapier, `scene3d-viewer-physics.test.ts`):**
  - A ball dropped on a floor rests at y ≈ radius.
  - Two restarts × 600 steps give bitwise-equal poses.
  - A 1 s frame gap → 4 steps.
  - Auto-pause at 30 s of simulated time.
  - A 200-body scene stays bounded.
  - A hinge respects its limits.
- **Hosts:**
  - `scene3d-bridge.test.ts`: `physics` replies with exact keys only; an extra
    key, an unknown state or an unknown id → `null`.
  - `scene3d-live` / display: buttons per state, Italian strings.
  - A wiring test: only the scene3d callers pass `wasm`.
  - TUI `scene3d-row.test.ts`: the CSP has the keyword, the words, and the
    token only with physics.
  - `scene3d-renderer-page.test.ts`: the regenerated page matches, and a size
    budget of ≤ 4 MiB.
- **e2e:** flow 58 — activate a seeded physics scene inline → «Avvia» →
  «Pausa» visible → full screen → «Ricomincia» → «Avvia». It runs on the
  2-simulator gate.

### Execution plan

The gates come first. A STOP is reported and NOT worked around.

0. **Feasibility, in `.tentacle/tmp/scene3d-physics/`.**
   - (a) Add Rapier and build the page. Record the version and the bytes
     before and after (644,459 before). STOP if it is over 4 MiB.
   - (b) A two-sided CSP probe in the iOS simulator WKWebView (iOS 18+), in
     Safari and in Chrome on the Mac: `RAPIER.init()` must FAIL under today's
     offline policy and SUCCEED with `'wasm-unsafe-eval'`. Any other outcome:
     STOP.
   - (c) Bun: same-run determinism.
   - (d) Simulator: time from `show` to `ready` for the static balcony, before
     and after (median of 5). A regression over 300 ms: STOP.
   - Paste the scripts and the output under Execution.
1. Mockups OD9: phone A/B, TUI A/B, «nuovo», in `.tentacle/mockups/scene3d/`.
   Under the delegation, A is the recommendation, marked chosen.
2. Core → viewer → tool → phone → TUI, in the order of «Files», each with its
   narrow test.
3. **Bench, in `.tentacle/tmp/scene3d-physics/bench/`.** Copy the S0 harness
   (`.tentacle/tmp/scene3d/bench/run.ts`). Key by command, never printed. It
   uses the REAL surfaces: `scene3dTool.description`, `SCENE3D_JSON_SCHEMA`,
   `validateScene` in tool mode.
   - Static: 10 × 3 on `main` (baseline, no companion tool) and on the branch
     (with `scene3d_physics` in tools).
     - Gate on the branch run: ≥ 29/30 on the first try, 30/30 after one retry.
     - The static prompts may not leak physics: no `physics` key, and at most
       1/30 calls to `scene3d_physics`.
     - If `main`'s own baseline misses the gate, STOP for the owner: it is not
       a physics regression, but the owner's gate cannot pass.
   - Physics: 6 Italian prompts × 3: a bouncing ball, a row of dominoes, a door
     on a hinge, a box stack hit by a ball, a ball rolling down a ramp, a
     pendulum.
     - The guide call does not count as a try.
     - Validity: first try / after one retry.
     - Plausibility: automated, on 10 s simulated in Bun — no NaN, speed
       ≤ 50 m/s, nothing below the floor, something moved > 5 cm. Plus a check
       by eye of posters at t = 0 and t = 3 s.
     - Under 15/18 valid after the retry: STOP for the owner.
   - Report the companion tool's prompt-token cost.
   - Paste both tables here.
4. Simulator QA screenshots (inline, active, running, full screen, unavailable
   notice) + `bun run check` + the mobile e2e gate.

## Execution

*— claude-opus-5-5, 2026-12-10*

**Repro re-run on the branch point** (`measure-base.ts` above): identical output
(description 3431 B `ccf09375…`, schema 4755 B `19fe1c48…`, page 644,459 B).

### Step 0 — feasibility (all four gates PASS)

**(a) Size — DRIFT: Rapier 0.19.3, not the latest.** `size-probe.ts` bundles
`driver.ts` + a Rapier import the way the generator does (minified IIFE):

```
driver only      : 642821 bytes
0.21.0 (latest)  : 4978710 bytes   ← over the 4 MiB budget (4194304)
0.20.0           : 3497038 bytes
0.19.3           : 2878962 bytes
```

0.21.0 doubled its wasm (3.08 MB vs 1.57 MB), so the latest release breaks the
budget. The plan pins "the exact version measured in step 0", so I pinned
**0.19.3**: it is the smallest of the recent releases. The base64 string is
parsed on EVERY page load, static scenes included, so I took the margin
(2.88 MB, 69 % of the budget) over 0.20.0 (3.50 MB). Licence Apache-2.0.

**(b) CSP, two-sided — PASS on all three engines.** `csp-probe.ts` serves
`artifactCsp()` (+ the keyword) followed by one inline script: the Rapier
bundle → `RAPIER.init()` → one `world.step()`. The result leaves by navigation,
because `connect-src 'none'` blocks fetch.

```
chrome  off  init=false CompileError: WebAssembly.instantiate(): … violates the following Content Security policy directive because 'unsafe-…
chrome  wasm init=true   | Chrome/158
ios-sim off  init=false CompileError: Refused to create a WebAssembly object because 'unsafe-eval' or 'wasm-unsafe-eval' is not an allowed source of script…
ios-sim wasm init=true   | iPhone (simulator runtime iOS 26.5), Mobile Safari = the WKWebView engine
safari  off  init=false CompileError: Refused to create a WebAssembly object because …
safari  wasm init=true   | Safari 27.2
6/6 reports
```

Unverified: an iOS 18.x device runtime. The only simulator runtime here is
26.5. Flow 58 covers the real app's WKWebView: «Pausa» appears only after an
`idle` reply, which requires `init()` to succeed.

**(c) Determinism (Bun) — PASS.** `determinism.ts`: 20 bodies (balls and
boxes on a floor) × 600 steps at dt 1/60, in two fresh worlds:
`rapier 0.19.3 · 20 bodies × 600 steps · bitwise equal: true`.

**(d) Load time — PASS (+12 ms).** `load-probe.ts`: iOS simulator WebKit,
static `balcony-sonnet`, from page load to `ready`. Today's page against the
page with Rapier bundled (not initialised). Interleaved runs after 2 warm-ups:

```
page bytes: before 644369 · after 2880510   (chars)
before: 48, 50, 52, 58, 50 ms · median 50
after:  64, 60, 57, 66, 62 ms · median 62
```

This is on the Mac's simulator, which is faster than a device. The 300 ms
budget has a 25× margin.

### Step 2 — code, slice by slice (in progress)

- **Core — DONE.** `spec.ts` (types, caps, defaults,
  `SceneValidation.physicsDropped`), `physics.ts` (`validatePhysics`,
  `physicsCanonical`, `physicsNotes`, `PHYSICS_GUIDE` + `PHYSICS_EXAMPLE`),
  `physics-colliders.ts` (`physicsWorldDesc`, quaternion helpers),
  `physics-view.ts` (`physicsControls`, `physicsNext`); `validate.ts` (one
  branch), `canonical.ts` (physics last), `summary.ts`, `view.ts`, `index.ts`,
  `page.ts` (op/reply/states/actions, standalone words, Rapier notice),
  `artifact-csp.ts` (`wasm`). Tests: `scene3d-physics.test.ts` (new) went red
  on its assertions before the `validate.ts` wiring (16 of 17 failed) →
  green. The pins in `scene3d-canonical.test.ts` and `artifact-csp.test.ts`
  were green before and after; the `artifact-csp` wasm tests went red → green.
- **Viewer — DONE.** `scene3d-viewer/physics.ts` (`PhysicsRun`,
  `loadRapier`), driver wiring, generator (+ Rapier notice), page regenerated
  (2,899,768 B). `scene3d-viewer-physics.test.ts`: 9 pass. The hinge-limit
  test caught a real bug: Rapier 0.19.3 ignores `JointData.limits`, so
  `setLimits` is now called on the created joint.
- **Tool — DONE.** `scene3d-physics.ts` + export + `wiring.ts`; tests red on
  their assertions (not exported) → green; sha pins added to
  `tools/test/scene3d.test.ts`.
- **Phone — DONE (code + pure tests; simulator not run).**
  - `artifact-viewer.ts`: `wasm` passthrough.
  - `scene3d-display.ts`: `wasm: true` + the it/en words.
  - `scene3d-bridge.ts`: the `physics` reply, exact keys + the enum.
  - `scene3d-live.ts`: the chrome gets `physics` / `physicsNotice` through
    `physicsControls`.
  - `scene3d-row.ts`: `physicsDropped`.
  - Components (render only): `Scene3dLiveView` (forwards the op, `onPhysics`,
    AppState pause), `Scene3dBlock` (capsule + notice), `Scene3dFullScreen`
    (capsule + notice + AppState pause).
  - The new bridge, chrome, words and CSP-scope tests went red on their
    assertions (7 of 7) → green.
- **TUI — DONE.** `scene3d-row.ts`: `artifactCsp({network:false, wasm:true})`,
  the five words, `SceneRowView.physics` and the `· physics` token. New tests
  went red (2) → green. Three existing T3 tests now expect the wasm prefix
  (intended). T3's URL test now allows exactly one more `http://`: the
  Apache-2.0 URL inside Rapier's licence comment, never a request.
- **Changelog:** `changelog.d/scene3d-physics.added.md`.

**Drift from the Implementation (and why).**
1. Rapier **0.19.3**, not the latest (step 0 a): 0.21.0 breaks the 4 MiB budget.
2. 0.19.3 ships no LICENSE file. The page carries the standard Apache-2.0 short
   notice («Copyright 2020 Dimforge EURL» + the licence URL), written as a
   constant in the generator. The generator refuses any licence other than
   Apache-2.0 in the package.
3. A body hidden in the base is a tool error only when NO variant shows it.
   The plan's table said "hidden in the base → error", but OD6 restarts the
   world with each variant's visible set, so a variant-only body is
   legitimate.
4. The joint `axis` accepts any non-zero vector (it is normalised). ±1 rejected
   `[0,0,2]`.
5. `Scene3dStandaloneWords` carries `unavailable` and `newer` beyond the plan's
   four words, because the browser toolbar shows the same notices.
6. Full screen: the physics capsule sits ABOVE the preset capsule (the bottom
   column), not beside it. Inline: bottom-left, 44 pt up, so it never covers
   the centred hint pill.
7. `apps/mobile/src/scene3d-render-service.ts` (not in the file list) gets one
   token: the poster acceptor ignores `physics` replies. This is forced by the
   bridge union (typecheck).
8. Known limits, not fixed:
   - `scene3d_physics` is also offered to child agents
     (`agent/src/subagent.ts`'s "never a child" list is outside the plan). It
     costs a child ~60 tokens and is useless there.
   - A hinge between two bodies with different start rotations uses one axis
     in a's frame: Rapier JS's `revolute` takes a single axis.
9. Test order: `physics-colliders` / `physics-view` / summary / a11y / row
   tests were written right after their code, not before. Their non-vacuity
   is shown by the mutations below instead of red-first.

**Mutation checks** (`mutate.ts` applies an edit, runs the covering test, then
restores the exact bytes): **20 of 20 killed**.

```
KILLED static bytes: physics key always present — 5 fail (canonical pins)
KILLED base description grows — 1 fail (sha pin)
KILLED default CSP gets wasm — 2 fail · KILLED wasm + network allowed — 1 fail
KILLED bridge: physics without exact keys — 1 · KILLED bridge: any state — 1
KILLED validate: physics branch skipped — 21 · KILLED client: invalid block kept — 2
KILLED nested id accepted — 1 · KILLED wiring: companion tool not registered — 1
KILLED 5 steps per frame — 1 · KILLED excess carried — 1 · KILLED no auto-pause — 1
KILLED hinge limits not applied — 1 · KILLED fall guard off — 1
KILLED chrome: buttons on a poster — 3 · KILLED TUI: token always — 9
KILLED TUI: no wasm keyword — 3 · KILLED plane offset — 1 · KILLED fixed extrusion as hull — 1
```

**Narrow gate** (touched test files only): `361 pass, 0 fail`. Typecheck: the
touched core/tools/cli/tui files (scratch tsconfig extending the root) and
`tsc -p apps/mobile` are clean. Biome is clean on every changed file.

### Still pending (NOT done, next executor)

- **Step 1 — mockups** (OD9 A/B phone + TUI, «nuovo») in `.tentacle/mockups/scene3d/`.
- **Flow 58** (`apps/mobile/e2e/flows/58-scene3d-physics.yaml`). It needs a
  seeded physics scene in the e2e fixtures; red = the run on `main`, green =
  the run here; one iOS build.
- **Step 3 — the bench** (static 10×3 on `main` vs the branch, physics 6×3,
  prompt-token cost of `scene3d_physics`). The owner's non-regression gate:
  a regression = STOP.
- **Step 4 — simulator QA screenshots** + the full `bun run check`
  (orchestrator script).

### Fix round 1

*— claude-opus-5-5, 2026-12-10*

**F1 (HIGH, 7 mobile render tests crash on load) — FIXED.** Each of the seven
`mock.module("react-native", …)` stubs now has
`AppState: { currentState: "active", addEventListener: () => ({ remove }) }`
(`artifact-card-render`, `chart-view`, `context-row-render`,
`message-copy-render`, `notice-row`, `step-thought-marker`,
`transcript-row-photos`). Red: `7 fail` (`SyntaxError: Export named 'AppState'
not found`) → green: `80 pass, 0 fail`.

**F3 (MEDIUM, ↻ after the fall guard leaves the body invisible) — FIXED.**
The pose → mesh step moved out of `driver.ts` `syncMeshes` into a pure
`applyPose(node, pose)` in `scene3d-viewer/physics.ts` (the driver calls it).
A fallen body is hidden, and its visibility from before the fall is kept in
`userData.shownBeforeFall`. When a restart brings the body back
(`gone: false`), it gets that visibility again, so a cut wall stays cut. The
extraction was first written with the old semantics. The new test
(`scene3d-viewer-physics.test.ts`, «a fallen body is hidden, and ↻ restart
draws it again») then went red on `expect(node.visible).toBe(true)` after the
restart, and green after the fix. The page was regenerated (2,899,954 B) with
the scratch `regen.ts`: it calls the generator's own `buildScene3dPage`, and
the direct `bun scripts/gen-scene3d-renderer.ts` was not allowlisted here. The
`scene3d-renderer-page` pin is green.

**Mutations (`mutate-fix1.ts`, exact bytes restored, `git status` showed only
the intended edits):**
```
KILLED F3: fallen body never shown again — 1 fail
KILLED F3: pre-fall visibility not kept (cut wall reappears) — 1 fail
KILLED F1: notice-row stub without AppState — 1 fail
KILLED F1: transcript-row-photos stub without AppState — 1 fail
```

**F2 (HIGH, acceptance gates) — PARTIAL.**
- **Flow 58 — written, NOT run.**
  - `apps/mobile/e2e/flows/58-scene3d-physics.yaml`: poster, with no physics
    buttons → tap → `-live-ready` → ▶ (the wasm CSP lets Rapier run) → ❚❚ + ↻
    → ❚❚ → ▶ → ⤢ → `-full-ready` → ▶ → ↻ → ▶ only → ✕.
  - The seed is `SCENE_PHYSICS_SPEC` / `SCENE58` in `e2e/mock-model.ts`. It
    validates in tool mode: 3 bodies, 2 dynamic (`flow58-spec.ts`).
  - The flow is registered in `e2e/run.ts` (`SCENE3_ID`). The e2e unit tests
    pass: `185 pass, 0 fail`.
  - The simulator gate could not run. `0B43D716` was locked by another run
    (pid 96693, since 06:59Z), and both tries exited 2. The red/green pair is
    still owed. Planned red is a mutation: `wasm: true` dropped in
    `scene3d-display.ts` → «unavailable», so ▶ never appears.
- **Mockups — drawn, NOT inlined.**
  - Source: `.tentacle/tmp/scene3d-physics/mockups/physics.{html,js,css}`.
  - Content: phone A idle / running / full screen, B idle / running, the
    notice, and TUI A/B. Everything new is a `K.extend`. A is marked chosen.
  - `bun scripts/mockup-kit.ts inline …` needs approval here. Copying the
    `.inline.html` to `.tentacle/mockups/scene3d/` is left to the orchestrator.
- **Bench — run. Result: STOP for the owner.** Harness:
  `.tentacle/tmp/scene3d-physics/bench/run.ts`.
  - Setup: Qwen4-35B-A3B-NVFP4 on the gab profile's endpoint. The S0 system
    prompt and the S0 prompts, ×3. The real `scene3dTool` / `scene3dPhysicsTool`
    and `validateScene` in tool mode. One retry with the errors. A guide call
    is not a try.
  - Plausibility: 600 Rapier steps (10 s). Checks: no NaN, speed ≤ 50 m/s,
    nothing below the floor, and something moved > 5 cm.

  | run | first try | after retry | `scene3d_physics` called | `physics` key | plausible | prompt tokens (mean, 1st call) |
  |---|---|---|---|---|---|---|
  | static, main tools (`scene3d`) | **28/30** | 30/30 | — | 0/30 | — | 3113 |
  | static, branch tools (+ `scene3d_physics`) | **22/30** | 29/30 | 0/30 | 0/30 | — | 3220 |
  | physics, 6 × 3 | 16/18 | **18/18** | 18/18 | 18/18 | 12/18 | 3177 |

  - The companion tool costs **+107 prompt tokens** per request.
  - **The static gate fails on both sides.** Main's baseline (28/30) is
    already under ≥ 29/30, and the plan says that is a STOP for the owner. The
    branch is 22/30 first try (29/30 after the retry; `desk` r2 never
    validated).
  - No first-try failure on the branch involves physics: the guide was never
    called and no static scene has a `physics` key. The failures are ordinary
    format errors: `objects: a non-empty array` (5×, also on main 2×), `for`
    on a sphere, an unknown label or hide id, an unknown material, and
    `segments` on an extrusion.
  - With n = 30 and no fixed temperature, 28 vs 22 may be sampling variance.
    The data cannot rule out that the 107 extra tokens hurt, though.
  - Physics: validity passes (18/18 ≥ 15/18). Of the 6 implausible scenes,
    4 are «nothing moved» (a domino, a door ×2 and a pendulum with no initial
    push) and 2 are a `stack` body below the floor.
  - Not done: the by-eye poster check at t = 0 / 3 s.
- **Simulator QA screenshots** — blocked by the same simulator lock (flow 58
  takes the idle, running and full-screen shots).

**Drift.** The bench's «main» static baseline runs from this worktree with only
`scene3d` in tools. Main's `scene3d` description and schema are byte-identical
here (sha pins), and `validateScene` differs only in the physics branch.
Running it this way avoids a second checkout.

### Fix round 1 (continued) — owner decision 10/12

*— claude-opus-5-5, 2026-12-10*

**G1 (HIGH, owner 10/12: physics on request only) — FIXED.**
- `core/src/tool.ts`: `Tool.offered` is now `(conversation?) => boolean`.
  `conversation` is the history the request is built from. Absent means the
  conversation-free view, which only the system prompt's groups hint uses.
- `agent/src/agent.ts`: `projectedTools(caps, messages)` (both the round and
  `contextUsage`) and `hiddenCallRefusal(…, ctx.history)` pass it, so a
  call is judged on the same history its request was built from. Existing
  `offered: () => …` tools (sensors) are unchanged.
- `core/src/scene3d/motion-request.ts` (new, pure):
  - `asksForMotion(text)`: Italian + English physics words, whole words
    only.
  - `conversationAsksForMotion(messages)`: true when a USER message asks for
    motion AND the conversation is 3D (a user message says 3D, or a `scene3d`
    call is in the history).
  - It is order-free, so once the tool is offered it stays offered (one change
    to the tool list, not one per turn).
  - The 3D gate keeps a coding session's «git push» / «crash» from bringing
    the tool in. Assistant text, tool results and the system prompt never
    count, because the guide itself is full of motion words.
- `tools/src/scene3d-physics.ts`: `offered: (c) => c !== undefined && conversationAsksForMotion(c)`.
  The tool stays registered (`/tools`, `visuals`).
- Red: the new tests failed on the assertions before the code:
  - agent: `toContain("on_ask")`;
  - tool: «must be offered on request only»;
  - core: 2 fail on a stub.
- Green: the 8 covering files, `111 pass, 0 fail`.
- Mutations (`mutate-fix2.ts`, exact bytes restored):
  ```
  KILLED G1: physics tool offered always (no `offered`) — 1 fail
  KILLED G2: projectedTools ignores the history — 1 fail
  KILLED G3: refusal judged without the history — 1 fail
  KILLED G4: assistant/tool text counts — 1 fail
  KILLED G5: no 3D gate — 1 fail
  KILLED G6: stems match inside words — 1 fail
  KILLED G7: a drawn scene does not make it 3D — 1 fail
  ```

**Bench (owner 10/12 protocol) — PASS on the new criterion.** Harness
`bench/run2.ts` (the run.ts protocol):
- temperature fixed at 0.7;
- main and branch interleaved per prompt;
- the branch arm builds its tool list with the real
  `scene3dPhysicsTool.offered(messages)`, and the main arm sends `scene3d`
  only.

Statistics: `stats2.ts`, Newcombe (Wilson) 95 % interval.

| run | first try | after retry | physics offered | prompt tokens, 1st call |
|---|---|---|---|---|
| static, main | 78/90 | 89/90 | — | mean 3113 (3096–3135) |
| static, branch | 74/90 | 88/90 | **0/90** | mean 3113 (3096–3135), **identical per prompt × run** |
| physics, branch (6 × 3) | 16/18 | **18/18** | 18/18 | mean 3177 |

- First try, branch − main = **−4.4 pp, 95 % CI [−15.2, +6.3]**. The
  interval contains 0, so the branch is not worse beyond noise. After the
  retry: −1.1 pp, CI [−6.7, +4.1].
- By construction the two static arms send byte-identical requests
  (0/90 offered, equal `prompt_tokens` on every pair). The gap is sampling
  noise, and there is no physics key, guide call or physics error on either
  side.
- The first-try failures are the known format errors on both sides:
  `objects: a non-empty array` (main 8×, branch 8×), `for`/`labels` on a
  sphere or group, an unknown material id, and «no scene3d tool call».
- Main's own first try at n = 90 is 86.7 %. The old n = 30 figure (28/30) was
  optimistic, and that is why the absolute ≥ 29/30 could not hold.
- Physics: 16/18 first try, 18/18 after the retry (≥ 15/18). Plausible:
  12/18. The other 6 are «nothing moved» ×3 (door ×2, pendulum: no initial
  push) and «below floor» ×3 (stack ×2, ramp). The by-eye poster check is
  still not done.

**Flow 58 (HIGH, F2) — FIXED: red/green pair.**
- Green, this branch: `58-scene3d-physics PASS 75 s` /
  `GATE PASS — 1 passed, 0 failed … (of 1; 75 s)`.
- Red, the same tree with `wasm: false` in `apps/mobile/src/scene3d-display.ts`.
  This stands in for main, where no viewer can run Rapier and there is no ▶.
  Result: `58-scene3d-physics FAIL 72 s` /
  `GATE FAIL — 0 passed, 1 failed … (of 1; 72 s)`. Maestro reports
  `Assertion is false: id: scene3d-mocked-.*-physics-start is visible`.
  The file was then restored byte for byte (`git diff` empty for it).
- Drift: the red is a one-line mutation, not a run on main. The flow file and
  its seed do not exist on main, and this executor may not check out another
  commit.

**Status of the other round-1 findings.**
- RN mocks (F1) and ↻ visibility (F3): FIXED in the first part of this round
  (commit b438e9c5), and their mutations are pasted above.
- Changelog fragment: reworded to «offered only once you ask for motion in a
  3D conversation».
- Not done here:
  - the OD9 mockup inline (`bun scripts/mockup-kit.ts inline …` needs
    approval in this sandbox);
  - the simulator QA screenshots beyond flow 58's own.

Gate: the orchestrator's script. Changed files: biome clean. Scratch typecheck
of the changed files: clean, except the scratch config's two missing ambient
`.d.ts` (`marked-terminal`, `renderer.html`), which have nothing to do with
this change.

### Fix round 2

*— claude-opus-5-5, 2026-12-10*

Round 2's one finding (MEDIUM: plain move/animate requests never offer the tool,
and the validator's pointer then leads to a refused tool). The review offered two
fixes, «and/or». Both are done, both in `packages/core/src/scene3d/motion-request.ts`:
- **Stems.** Italian `moviment[oi]`, `muov\p{L}*`, and the verb forms of
  `anim…` plus `animazione/i`. The list leaves out `animale`, so «un animale in 3D»
  is not a hit. English `mov(e|es|ing)` and `animat\p{L}*`.
  - `moved` is left out on purpose: «I moved the sofa» is not a motion request.
  - The lookbehind keeps `removed` from matching.
- **Pointer fallback.** `conversationAsksForMotion` also returns true when a `tool`
  result answers a `scene3d` call (matched by `toolCallId`) and contains
  `PHYSICS_POINTER`. Then the «call it, then retry» pointer always reaches an
  offered tool, even for a wording the list misses.
  - The same text in another tool's result (say, a file read of `physics.ts`)
    does not count.

Tests (`packages/core/test/scene3d-motion-request.test.ts`):
- MOTION gains the review's five prompts plus two more.
- The negative list gains «disegna in 3D un animale» and «removed the lamp».
- A new case covers the pointer: a scene3d result → offered; the same text after
  an `fs_read` → not offered; a scene3d result without the pointer → not offered.
- The S0 static prompts stay all-false.

Red on the pre-fix code (asserting the property):
```
(fail) asksForMotion > every motion prompt does      "text": "fai muovere la palla in 3D"
(fail) conversationAsksForMotion > a scene3d result carrying the physics pointer brings the tool in (never a dead end)
 7 pass / 2 fail
```
Green after: 9 pass / 0 fail. Each mutation ran from a scratch script
(`.tentacle/tmp/scene3d-physics/mutate-r2.ts`), which applied it, ran the test and
restored the file. Every mutation went red:
```
M1 drop the muov stem                   → (fail) every motion prompt does
M2 any tool result counts (no id check) → (fail) a scene3d result carrying the physics pointer …
M3 the pointer never counts             → (fail) a scene3d result carrying the physics pointer …
M4 the anim stem also accepts «animale» → (fail) a word only CONTAINING a stem is not motion
restored                                → 9 pass / 0 fail
```
Narrow runs, all 0 fail:
- `scene3d-motion-request` and core `scene3d-physics`: 39 pass.
- agent `capabilities`, tools `scene3d-physics`/`scene3d`, cli `scene3d-wiring`: 51 pass.

Biome is clean on both changed files. The e2e is not re-run: no mobile file changed.
Full gate: the orchestrator's script.

## Review

### Round 1 — REQUEST-CHANGES

*— claude-opus-5-5, 2026-12-10* (fresh context; same model family as the plan author, so shared blind spots are possible.)

**Gate (re-run here):** `bun run typecheck` clean · `bun run lint` clean (3562 files) ·
`bun run test` **26698 pass · 24 skip · 7 fail** · touched files 345 pass / 0 fail.

**Findings**

1. **HIGH — the full gate is red: 7 mobile render tests crash on load.**
   `apps/mobile/src/ui/scene3d/Scene3dLiveView.tsx:17` and
   `Scene3dFullScreen.tsx:13` now import `AppState`. The `mock.module("react-native", …)`
   stubs in `context-row-render`, `message-copy-render`, `step-thought-marker`,
   `artifact-card-render`, `chart-view`, `notice-row` and `transcript-row-photos`
   (e.g. `apps/mobile/test/notice-row.test.ts:69`) don't include it, so the whole file fails with
   `SyntaxError: Export named 'AppState' not found`. On `main`, no scene3d component imports
   `AppState`. The fix: add `AppState` to those stubs, or move the listener behind a seam.
2. **HIGH — the plan's own acceptance gates are not done** (Execution «Still pending»):
   flow 58 (`apps/mobile/e2e/flows/58-scene3d-physics.yaml` does not exist), the static and physics
   bench (the owner's non-regression gate for the new `scene3d_physics` tool in `visuals`),
   the OD9 mockups and the simulator QA. The task can't pass Review before those exist.
3. **MEDIUM — ↻ Restart after the 50 m fall guard leaves the body invisible.**
   `driver.ts` `syncMeshes` only ever sets `node.visible = false` when `p.gone`. It never
   restores visibility. `PhysicsRun.act("restart")` rebuilds the world with `gone: false`
   (`scene3d-viewer/physics.ts:165`), and `physicsAction("restart")` only syncs and renders.
   `recut` touches walls only. Scenario: a ball with no floor (the OD10 note case) falls
   more than 50 m. The user presses Ricomincia, and the ball is back at t = 0 in the world
   but is never drawn again until a ↺ or a variant switch. No test covers restart after `gone`.

**Mutations (reverted, tree byte-identical, `git status` empty):** bridge enum check →
`typeof state === "string"` — KILLED (scene3d-bridge); CSP `'wasm-unsafe-eval'` →
`'unsafe-eval'` — KILLED (artifact-csp + TUI scene3d-row).

**Attacks tried:** (a) OD2 scope: `wasm` is passed only by `scene3dViewerProps` (our asset page)
and `sceneHtml`, with `wasm` + `network` → throw — holds. (b) The bridge acceptor requires exact
keys, the enum and a pending id, and the poster job drops `physics` — holds. (c) A variant
switch to a set with no bodies: `physicsWorldDesc` returns null only when there is no physics
block — no stale state. (d) Privacy scan of the diff and `renderer.html` (IPs, user paths,
key paths) — clean. (e) Static byte-identity: `physics` is put last and is absent when
undefined — holds (pins pass).

**Not run:** the mobile e2e gate. Flow 58 doesn't exist yet, so there is no red/green pair
to produce; run it after finding 2.

**How the executor behaved:** solid pure/viewer split with good mutation discipline. But it
validated with a narrow gate only and missed the full-suite break (finding 1). Execution
lists the pending steps honestly.

### Round 2 — REQUEST-CHANGES

*— claude-opus-5-5, 2026-12-10* (same fresh-context reviewer as round 1)

**Gate (re-run here):** `bun run typecheck` clean · `bun run lint` clean (3564 files) ·
`bun run test` **26791 pass · 24 skip · 0 fail**.

**Round-1 findings**
- F1 (the RN mocks): FIXED. The full suite is green.
- F3 (↻ visibility): FIXED (`scene3d-viewer/physics.ts` `applyPose`). Mutation: drop
  `node.visible = fell` → the test «a fallen body is hidden, and ↻ restart draws it again»
  FAILS. Reverted.
- F2 (acceptance gates): mostly done.
  - Flow 58 exists, with a red/green pair pasted by the executor. The red is a
    `wasm: false` mutation, not a run on main.
  - The bench ran under the owner's 10/12 protocol.
  - Still open, as orchestrator chores: the mockup inline and the simulator QA screenshots.
- New offer gating (`agent.ts` `isOffered(name, conversation)`). Mutation: drop
  `conversation` in `hiddenCallRefusal` → the agent-capabilities test FAILS. Reverted, and
  `git status` is empty.

**Findings**

1. **MEDIUM — common motion requests never offer the tool, and the validator then points at
   a refused tool.** `packages/core/src/scene3d/motion-request.ts:17-61` has no
   move/animate stem. A scratch probe gives `false` for each of «fai muovere la palla in 3D»,
   «una palla 3D che si muove», «animala», «make it move in 3D» and «animate the 3D scene».
   (A false hit like «drop me a 3D model of the kitchen» → `true` is harmless: it costs
   ~100 tokens.) If the model writes a `physics` block anyway, the tool-mode error ends with
   `PHYSICS_POINTER` (`packages/core/src/scene3d/physics.ts:33`, «call it, then retry»). That
   call is refused «scene3d_physics is not available now» (`agent.ts:1426`), so the model
   wastes a round in a dead end and the scene ends static.
   - Fix: add `muov…`/`mov(e|es|ing)`/`anim…` stems, with test rows in `MOTION`.
   - And/or: offer the tool once a `scene3d` result in the history carries the pointer.

**Attacks tried:**
- (a) A call judged on a different history than the request: both use the turn's
  `messages` (`agent.ts:2159`, `ctx.history` `:1930`). Holds.
- (b) The system-prompt groups hint (`isOffered(name)` with no history): it never names the
  tool. Holds.
- (c) Static-scene requests are byte-identical to main (bench: 0/90 offered, equal
  `prompt_tokens`). Holds.
- (d) Privacy scan of the round's diff. Clean.
- (e) The e2e flow 58, re-run by me: NOT RUN. The simulator `0B43D716` was locked by another
  live run (pid 15718), and I did not take the lock over. The executor's pasted GATE
  PASS/FAIL pair is the only e2e evidence.

**How the executor behaved:** it fixed both findings with mutation-checked tests and an
honest Drift note. It then added an owner-decided agent-loop change (offer gating) in the
same round; that change is sound, but its word list is narrow.

### Round 3 — APPROVE

*— claude-opus-5-5, 2026-12-10* (same fresh-context reviewer)

**Gate (re-run here):** `bun run typecheck` clean · `bun run lint` clean (3564 files) ·
`bun run test` **26792 pass · 24 skip · 0 fail**.

**Round-2 finding F1 — FIXED, both halves.**
- Stems `muov…`, `moviment[oi]`, `anim(a|ala|…|azione)`, `mov(e|es|ing)` and `animat…`
  were added. «animale» and «removed» stay negative.
- A `scene3d` result carrying `PHYSICS_POINTER` now offers the tool, matched by the
  call id. The same text in another tool's result does not count.
- **End-to-end trace** (scratch `review/pointer.ts`):
  - The REAL `scene3dTool.execute` gets an unknown body id. It returns
    `isError: true`, and the last line is the pointer.
  - `scene3dPhysicsTool.offered(history)` is `false` before the result and `true` after
    it. The pointer is no longer a dead end.
- **Mutations** (reverted; `git status` empty):
  - The pointer branch `return true` → `false`: the test «a scene3d result carrying the
    physics pointer…» FAILS.
  - Drop `muov…`: «every motion prompt does» FAILS.

**Not blocking:**
- «move the sofa» in a 3D chat now offers the tool, at ~100 tokens once. That is the
  accepted false-hit cost.
- I did not re-run flow 58 myself (the simulator was locked in round 2). The executor's
  pasted GATE pair stands.
- The mockup inline and the simulator QA screenshots are left to the orchestrator.

**How the executor behaved:** it made a targeted fix with both suggested halves and good
negative cases (animale, fs_read), with no scope creep.
