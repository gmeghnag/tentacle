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

*(pending)*

## Review

*(pending — mandatory fresh-context; focus: OD2 CSP scope, bridge acceptor, static byte-identity pins, bench honesty)*
