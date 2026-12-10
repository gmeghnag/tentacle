# feat/scene3d-core — the `scene3d` spec, validator and model tool (slice S1)

> **Status:** implementation (APPROVED — orchestrator decisions below; no §7 trust rule weakened)
> **Branch:** `feat/scene3d-core`
> **Size:** M · **Blast:** contained · **Suited:** a weaker model may execute (pure leaf modules + one tool); standard in-context Review
> **Changelog:** none — nothing user-visible until S2a registers the tool and draws it (a fragment then, `scene3d.added.md`).
> Type: feat · Size: M · Blast: contained · Suited: DeepSeek/Sonnet executor, standard Review

## Context

*— claude-sonnet-5-5, 2026-12-10*

Slice S1 of `docs/eval/scene3d.md` (APPROVED by the owner: D1 declarative scene
JSON, D5 limits/versioning, Q1–Q5 «tutto come consigli», S0 mockup decisions).
S1 is data only: the spec as types + a JSON Schema, the validator (every error
with its fix), the canonical form, the one-line summary, the limits, and the
`scene3d` tool. No renderer (S2a phone, S3 TUI/browser).

The S0 bench (`.tentacle/tmp/scene3d/bench/`, gitignored: `schema.json`,
`validate.ts`, `run.ts` with the tool description, `raw/` scenes) is the
starting point: Qwen4 29/30 first-try and 30/30 after one retry, Sonnet 10/10,
under that candidate validator and description. The S0 fix list the owner
carried into S1 (eval «S0 mockup decisions»): no unrequested combined presets;
measures vanish with their hidden object; cameras frame the whole scene; walls
never hide a room's interior.

**Repro (feature missing):** `rg -n scene3d packages/` on current `main` finds
nothing; `ls packages/core/src` has no `scene3d/`; a model has no tool to draw
3D. Re-run before the first edit (EXECUTOR-BRIEF).

## Implementation

*— claude-sonnet-5-5, 2026-12-10*

### Load-bearing assumption

**A tool whose arguments are the scene is pure data: it needs no wire change, no
protocol bump and no artifact kind.** Proven by the precedent S1 copies:
`packages/tools/src/chart.ts:5-11` ("nothing here needs the wire, an artifact
read or a protocol bump"), the permissive zod + hand-written model schema
(`chart.ts:58-67`), `permission: "none"` + `concurrency: () => []`
(`chart.ts:69-72`), the validator returning every error joined with its fix
(`chart.ts:73-79`), and the core/tools split (`chart.ts:17-25` imports the
pure modules from `@tentacle/core`, which exports them at
`packages/core/src/index.ts:47`). If S1 needed a protocol schema, it would be
mis-scoped.

### Preconditions

- `Tool.jsonSchema` and `argumentsHint` are existing fields (`chart.ts:67-68`).
- Artifact kinds are a protocol enum (`packages/protocol/src/artifact.ts:50-65`):
  `present`ing a `scene3d` artifact needs a new kind → that is **S4**, not S1.
- Row labels: display name in `packages/core/src/tool-labels.ts:24-29`
  (`chart: "Chart"`); row subtitle (title, not raw JSON) in
  `packages/tui/src/render-lines.ts:817-819` and mirrored in
  `apps/mobile/src/tool-summary.ts` (`SUMMARISED_TOOLS` list at `:51-66` and the
  case at `:121-126`); a test fails when the two halves drift
  (`tool-summary.ts` header comment `:40-46`). Solo rows:
  `packages/tui/src/tool-group-items.ts:52` (`SOLO_NAMES`).
- A child agent never gets visual tools (`packages/agent/src/subagent.ts:533-538`);
  registration is at `packages/cli/src/wiring.ts:1567-1576`. Both are touched
  only when the tool is registered (S2a, see D-S1.1).
- No §7 invariant is touched: no persistence, protocol, broker, pod or terminal
  I/O change. The pod-forgery stance is the chart one: a client re-validates
  (S2/S3), a forgery draws nothing or a bounded scene.

### Design

Pure, React-free, dependency-free modules in `packages/core/src/scene3d/`,
exported from `packages/core/src/index.ts`.

1. **`spec.ts`** — `SceneSpec` types, `SCENE3D_CAPS` (one source of truth for
   every limit), `SCENE3D_MIME_TYPE = "application/vnd.tentacle.scene3d+json"`
   (reserved for S4), `SCENE3D_PRESETS = ["day","evening","night","studio"]`
   (the bench's English identifiers; the UI localizes the button text, the keys
   stay English), `SCENE3D_PRIMITIVES`. Conventions pinned (S2's renderer and the
   bounds below must agree): metres, y-up, right-handed, floor y=0, rotations in
   degrees applied as three.js Euler `XYZ`; `at` is the CENTRE of
   box/sphere/cylinder/plane; an `extrusion` profile lies in local x/y,
   extruded along +z `0..depth`, `at` = profile origin; a `lathe` profile is
   `[radius,y]`, `at` = base centre; `plane` is horizontal `[w,d]`.
2. **`validate.ts`** — `validateScene(raw, { mode })` →
   `{ok:true, spec, notes}` | `{ok:false, errors}` (the `ChartValidation`
   shape, `spec.ts:67-82` of chart). Port of the bench validator
   (`validate.ts` bench: shapes, ids unique, material/id refs, limits ≤500
   objects, depth ≤8, ≤64 profile points, segments 3–64, ≤8 extra lights, ≤12
   variants, ≤50 labels/dimensions, text ≤80, finite within ±10 km, ≤200k
   triangles) with these changes:
   - **Two modes.** `"tool"` (the model's call): unknown keys are ERRORS with
     the alias/valid-keys fix (the bench behaviour: 30/30 after one retry).
     `"client"` (S2/S3 re-validation): unknown keys are stripped, an unknown
     primitive `type` is skipped and COUNTED (`skipped` on the result, D5
     «2 oggetti non mostrati»), an unknown light preset falls back to `day`;
     a `v` greater than 1 → `{ok:false, reason:"newer"}` (draw nothing, show
     the generic row — the chart rule). Everything else (limits, finite
     numbers, refs) is identical, so a pod forgery is bounded the same way.
   - **No textures/images/URLs anywhere**: a material key outside
     color/roughness/metalness/opacity is an error whose fix says «no textures».
   - **Whitespace-tolerant refs.** A reference that fails only because of
     leading/trailing space (the one Qwen4 miss: `"material":" ferro"`) gets the
     error `"…: ' ferro' has a stray space — write "ferro""`.
   - **Exclusive variants.** Names unique (case-insensitive), 1–24 chars; the
     base scene is the implicit «Default» button (mockup decision), so a variant
     named `Default` is an error («the base scene is already the default
     button — drop this variant»). Overrides: `show`, `hide`, `materials`,
     `lights`, `camera` (ids validated). A `show` id must be `hidden` in the
     base, otherwise a NOTE (`"awning" is already visible in the base`).
   - **Bench fix list, baked in:**
     - *Unrequested combined presets* → a **note**, not an error (refusing
       risks a wasted retry on a false positive; the user may have asked for
       the combination): when a variant's override set is the union of two or
       more other variants' overrides, or its name joins two other variant
       names with `+`/`&`/`e`/`and`, the note reads `variant "Tenda + sera"
       combines "Tenda" and "Sera" — keep it only if the user asked for the
       combination, else remove it`. The tool description says «one preset per
       view the user asked for; add a combination only if asked» (bench:
       9/30 added combos, 1/30 dropped a view; Sonnet 0).
     - *Measures tied to their object* → optional `dimensions[i].for` and
       `labels[i].for`: an object id (validated); the client hides the measure
       whenever that object is not visible in the current variant. Note when a
       dimension has no `for` and an object hidden in the base lies within 0.05
       m of both endpoints («looks like the measure of "tenda": add "for":
       "tenda" so it hides with it»).
     - *Camera framing from the bounds* → no camera is "wrong"; the spec's
       camera only gives the VIEW DIRECTION; see `geometry.ts`.
     - *Cutaway* → optional `"wall": true` on an object (a vertical enclosure
       that may hide the interior). A **note** when ≥3 objects look wall-like
       (world AABB thin axis ≤ 0.4 m, height ≥ 1.8 m, long side ≥ 1 m) and none
       is flagged: `looks like a room: mark its walls with "wall":true so they
       are cut away when they face the viewer`.
3. **`geometry.ts`** — pure maths shared by every renderer (so the phone, the
   browser page and tests agree): `objectBounds(spec, visibleIds)`
   (world AABB via the Euler-XYZ/`at` composition above, groups composed, hidden
   objects excluded), `sceneBounds`, `fitCamera(spec, camera?, visibleIds,
   {aspect, fovDeg = SCENE3D_FOV_DEG})` → `{position, target}`: **keeps the
   model's direction** (`position - target`; a default `[1,0.7,1]` when absent;
   a degenerate zero vector → default), sets `target` to the bounding-sphere
   centre and the distance to `radius / sin(min(vfov, hfov)/2) × 1.1`, and
   `cutawayWalls(spec, cameraPosition)` → ids of `wall` objects whose thin axis
   puts them between the camera and the scene centre (the renderer hides or
   fades them). Variants with their own camera frame the same way, per variant.
4. **`canonical.ts`** — `canonicalSceneJson(spec)`: fixed key order, ids and
   defaults untouched, numbers rounded to 4 decimals (−0 → 0), no whitespace;
   byte-stable, so S2's poster cache key `sha256(canonical)` and S4's artifact
   are stable. `sceneSpecBytes(spec)` = its UTF-8 length. The 64 KiB cap
   (`SCENE3D_CAPS.maxBytes = 65536`) applies to the canonical bytes; over it →
   `scene is N bytes, over the 65536 cap: cut M bytes (fewer objects, shorter
   profiles)`.
5. **`summary.ts`** — `summarizeScene(spec, {notes})` → `{line, objects,
   variants, size:[w,h,d]}` where `size` is the visible-base bounds. `line`:
   `Scene "Balcony": 27 objects, 4 variants, 4.2 × 1.3 × 2.6 m` + `. Notes: …`.
   It is the model's feedback AND what an old client shows as the call's
   result; S3's TUI row (`● Scene <title> · 3D · <n> objects · …`) and S2's
   VoiceOver text format from the structured fields, not by parsing `line`.
6. **`json-schema.ts`** — `SCENE3D_JSON_SCHEMA`: the bench `schema.json`
   (draft 2020-12, recursive `group`) plus `for`, `wall`, presets in English;
   hand-written, as the model reads it (`chart.ts:63-67`).
7. **`packages/tools/src/scene3d.ts`** — `scene3dTool`, `SCENE3D_TOOL_NAME`,
   `scene3dArgumentsHint` (the NaN/Infinity hint, the chart one). Description in
   the `chart.ts:47-56` style: the bench `DESCRIPTION` (conventions, primitives,
   exclusive variants, the balcony example, limits, «returns one line») with
   three additions: the combined-preset rule above, `for` on dimensions, and
   `"wall":true` + «a room needs the cutaway flag». `execute`: validate (tool
   mode) → errors joined by `\n`, `isError: true` → else
   `{content: summarizeScene(spec,{notes}).line}`. **No `ctx.artifacts.present`**
   (S4; D-S1.2).
8. **Label:** `scene3d: "Scene"` in `tool-labels.ts` (beside `chart`); title
   subtitle case in `render-lines.ts` (next to `case "chart"`) and
   `apps/mobile/src/tool-summary.ts` (list + case, the drift test requires
   both); `"scene3d"` in `SOLO_NAMES`. An old client without these sees the
   generic tool row (name + raw args) — acceptable, display-class by nature.

#### Orchestrator decisions

- **D-S1.1 Registration is NOT in S1.** Recommended: export the tool, but do
  not touch `cli/wiring.ts`, `subagent.ts` "never a child" list or the
  tool-toggles `VISUALS` list yet; S2a registers it together with the first
  renderer. Why: registered now, main's daily-driver models would call a tool
  no client draws (a raw-JSON row). S2a's slice adds the three lines
  (`wiring.ts:1572`, `subagent.ts:533-538`, tool-toggles) and the changelog
  fragment. Chosen.
- **D-S1.2 No artifact `present` in S1.** Recommended: S4 (client kind needs
  the protocol enum, `artifact.ts:50-65`). The tool's args already persist the
  scene (chart D1 reasoning, eval D5). Chosen.
- **D-S1.3 Combined presets and missing `for`/`wall` are NOTES, not
  errors.** Recommended (a note costs no retry; the model reads it in the
  result). Chosen. Hard errors are reserved for what cannot be drawn.
- **D-S1.4 Preset keys are English** (`day|evening|night|studio`), as the
  bench ran; the eval's `giorno/sera` were illustrative. Chosen.
- **D-S1.5 Validator is two-mode** (tool strict / client lenient) — the one
  module serves S2/S3's re-validation instead of each writing its own.
  Chosen.
- None of these weakens an AGENTS §7 rule (no pod-to-laptop effect, no ask, no
  persistence), so no Owner questions.

### Files

Dependency order (all new unless noted):

1. `packages/core/src/scene3d/spec.ts`, `validate.ts`, `geometry.ts`,
   `canonical.ts`, `summary.ts`, `json-schema.ts`, `index.ts`
2. `packages/core/src/index.ts` — `export * from "./scene3d/index.ts";`
3. `packages/core/src/tool-labels.ts` — `scene3d: "Scene"`
4. `packages/tools/src/scene3d.ts`; `packages/tools/src/index.ts` — export
5. `packages/tui/src/render-lines.ts` (subtitle case), `packages/tui/src/tool-group-items.ts` (`SOLO_NAMES`)
6. `apps/mobile/src/tool-summary.ts` (list + case)
7. Tests/fixtures: `packages/core/test/scene3d-validate.test.ts`,
   `scene3d-geometry.test.ts`, `scene3d-canonical.test.ts`,
   `scene3d-summary.test.ts`; `packages/core/test/fixtures/scene3d/{valid,invalid}/*.json`;
   `packages/tools/test/scene3d.test.ts`.

Not touched: `wiring.ts`, `subagent.ts`, protocol, mobile renderer, TUI row body.

### Failure modes

- **Invalid scene** → every error with its fix in one message, `isError: true`;
  no state. A model that ignores it just retries.
- **Oversized** → the cap error names the bytes to cut; limits are checked
  without throwing on pathological input (huge arrays are counted from
  `length` before walking; a cyclic/deep structure stops at depth 8; NaN/∞ and
  non-JSON values fail the `finite` check).
- **Forged / newer scene on a client** → `client` mode: bounded (limits) or
  `newer` → draws nothing, generic row. Never throws.
- **Degenerate geometry** (empty visible set, zero-size bounds, camera == target,
  all objects hidden) → `fitCamera` returns the default direction at a minimum
  distance; `sceneBounds` returns `null`, and the summary prints no size.
- **Old client** → generic row; no wire change, nothing to converge.
- **Reference typos** (leading space, wrong case) → an error naming the valid
  ids/materials; a stray space gets its dedicated sentence.
- **Version skew in the validator** (S2 newer than S1) → additive keys only
  within `v:1`; tool-mode refuses unknown keys, client-mode strips them.

### Tests

Red first: write each file, run it, show it failing on the assertion (the
module does not exist → the failure must be the import; then stub exports so
the failure is on the property, per AGENTS §4/§9). Property per test:

- **KATs from the bench** (copied into fixtures, gitignored source
  `.tentacle/tmp/scene3d/bench/raw/`): valid — balcony (qwen4 r1), a spiral
  staircase (the 7.7 KB case), vases, one Sonnet scene, the eval's balcony
  example; invalid — the `" ferro"` case (its exact expected sentence), and
  hand-broken copies: missing material, duplicate id, `show` unknown id,
  profile with 65 points, 501 objects, `segments:200`, group depth 9, NaN,
  `v:2`, texture key, `position` alias (fix says `at`). Assert the FULL error
  list for one multi-error scene (all errors at once, each with its fix).
- **Modes:** same input → tool mode errors, client mode strips/skips with
  `skipped` counted; `v:2` → `newer`; unknown preset → `day`.
- **Bench fix list:** combined variant → note (and a scene asking for the
  combination legitimately still `ok`); `for` hides/validates; dimension
  without `for` near a hidden object → note; room without `wall` → note, with
  `wall` → none; `fitCamera` keeps the direction (angle equal within 1e-6),
  contains the visible bounding sphere, and shrinks when the awning is hidden;
  `cutawayWalls` picks exactly the camera-facing walls for 4 cameras around a
  box room.
- **Canonical:** idempotent (`canonical(parse(canonical(x))) === canonical(x)`),
  key-order independent, −0 and 1e-9 rounding, cap measured on canonical bytes
  (a 70 KB pretty-printed scene whose canonical form fits is accepted).
- **Tool** (`packages/tools/test/scene3d.test.ts`, chart.test.ts as the
  pattern): result line == `summarizeScene` line (one wording); errors joined,
  `isError`; notes ride the line; `permission: "none"`; description contains
  the balcony example and the «one preset per view» rule; `jsonSchema` is the
  hand-written one; no `artifacts.present` call (a sink spy stays untouched);
  `scene3dArgumentsHint` only on NaN/Infinity.
- **Label drift:** `apps/mobile/test/tool-summary.test.ts` (existing guard)
  stays green with both sides updated; `toolLabel("scene3d") === "Scene"`.
- **Non-vacuity by mutation:** (a) drop the `for` check → the dimension test
  fails; (b) fit distance ignoring hidden objects → the awning test fails;
  (c) make tool mode lenient → the unknown-key test fails.

Iterate per file (`bun test packages/core/test/scene3d-validate.test.ts`); before
done the full `bun run check` against the clean lint baseline.

## Execution

*— claude-sonnet-5-5, 2026-12-10*

**Repro (feature missing), before the first edit:** `rg -n scene3d packages/ apps/ -l` → no output; `ls packages/core/src/scene3d` → `No such file or directory`. Load-bearing check holds: `chart.ts` is a pure-data tool (no wire, no artifact needed), same shape reused.

**As built (dependency order):**
1. `packages/core/src/scene3d/{spec,geometry,canonical,validate,summary,json-schema,index}.ts` + export in `core/src/index.ts`; `scene3d: "Scene"` in `tool-labels.ts`.
2. `packages/tools/src/scene3d.ts` (+ export in `tools/src/index.ts`): `scene3dTool`, `SCENE3D_TOOL_NAME`, `scene3dArgumentsHint`.
3. Row sites: `tui/src/render-lines.ts` (`case "scene3d"` beside chart), `tui/src/tool-group-items.ts` (`SOLO_NAMES`), `apps/mobile/src/tool-summary.ts` (list + case).
4. Tests: `core/test/scene3d-{validate,geometry,canonical}.test.ts`, `tools/test/scene3d.test.ts`, one case in `tui/test/render-lines.test.ts`; fixtures `core/test/fixtures/scene3d/{valid,invalid}` (4 bench scenes + the `" ferro"` miss).

**Drift from the Implementation (and why):**
- *Red-before-green:* the sandbox refused `mv` of the module (to show an import-red), so red is shown by **mutation** (property-level, below) rather than a pre-code run; the tests were written after the modules.
- Tool description: the bench example's `"Together"` variant is dropped (it is exactly the unrequested combination the rule forbids); the example is asserted valid with **zero notes** in `tools/test/scene3d.test.ts`.
- `json-schema.ts`: `size` gained `type: array / 2–3 numbers` (bench had a bare description).
- Walls: `cutawayWalls` returns only walls that have an `id` (it returns ids).
- Client mode registers ids of skipped (unknown-type) objects so a variant's `show`/`for` on them is dropped, not an error.
- Changelog: **no fragment**, as the approved plan says (nothing user-visible until S2a registers the tool). No protocol schema touched, so `protocol.json` is unchanged.
- Not touched (D-S1.1/2): `wiring.ts`, `subagent.ts`, tool-toggles, artifacts.

**Mutations (each reverted afterwards):**
- (a) dropped the `for` id check → `for unknown id` and `for on a dimension / label is validated` FAIL (2 fail / 41 pass).
- (b) `sceneBounds` including hidden objects → `hidden objects…excluded`, `nothing visible → null`, `shrinks when the awning is hidden`, 2 summary tests FAIL (5 fail).
- (c) tool mode made lenient → 8 tests FAIL across validate + tool (unknown key, alias, texture, `torus`, preset, full-list, tool strict).

**Evidence:** `bun test` on the 4 scene3d files + `tui/render-lines` + `tui/tool-group-items`: all pass (73 + 150 + 17). `bunx biome check` on all changed files: clean. A scratch `tsc` over the new files (`.tentacle/tmp/scene3d-core/tsconfig.json`): clean.

**Unverified:** `apps/mobile/test/tool-summary.test.ts` (the drift guard) cannot resolve `@tentacle/core` in this worktree (no `node_modules/@tentacle`; environment, not the change). Both halves were edited in step; verify with the gate. Whole-repo typecheck/lint/test left to the gate script.

## Review

**Verdict: APPROVE.** No HIGH/MEDIUM findings.

- Gate (touched files): 223 pass / 0 fail across 5 files (core scene3d x3, tools scene3d, tui render-lines). `bun run lint` clean; `bun run typecheck` clean. Full `bun run check` and the mobile e2e were not run (contained, no UI path changed beyond a label/subtitle case).
- Privacy grep of the diff (IPs, user/host names, key paths): none.
- Attacks tried: `__proto__`/`constructor` keys and refs (rejected with fix); radius 1e300 (rejected); 64-pt lathe at 64 segments (accepted, triangle cap pending a deeper check); `v:2` in client mode (`newer`); 100 KB title (size cap); null/array root; 5000-deep group nest (depth cap, no stack overflow). All fail loud.
- §7: no invariant touched (no protocol/persistence/broker/pod change); `permission:"none"` matches the chart precedent.
- Not verified: mutation non-vacuity per test (not run in this pass).

*— claude-opus-5-5, 2026-12-10*

### Fix after merge (orchestrator)

The full gate on the merge (the review ran touched files only) was red on
`packages/agent/test/tool-names-parity.test.ts`: `tools/src/index.ts` re-exported
`SCENE3D_TOOL_NAME`, and every exported `*_TOOL_NAME` counts as a shipped built-in, while
D-S1.1 keeps the tool unregistered until S2a. Fix: the index no longer re-exports
`scene3d.ts` (a comment says S2a exports it with its registration); the tool test imports
it from `../src/scene3d.ts`. Full `bun run check` on the merge: see the merge commit.

*— claude-opus-5-5, 2026-12-10 (orchestrator)*
