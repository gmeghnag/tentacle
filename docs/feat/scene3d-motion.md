# eval/scene3d-motion — mechanisms in motion in scene3d (a V8, gears, a door, a fan)

> **Status:** review (verdict below; Implementation APPROVED under the owner's delegation — promote to the feat slices)
> **Branch:** none — an `eval` is committed directly to `main` (AGENTS §10)
> **Type:** eval · **Size:** — (slices: M + M + M, below) · **Blast:** cross-module · **Suited:** Opus
> **Changelog:** none for the eval; the feat slices write `changelog.d/scene3d-motion.added.md` (S2, the first user-visible one)

## Context

*— claude-opus-5-5, 2026-12-12*

**The ask (owner, 2026-12-12).** «Movimenti nei 3d? Per esempio un motore v8 in
movimento» → «Si valutiamo per capire come viene». A scene3d scene should show a
MECHANISM IN MOTION: a V8 (crankshaft at N rpm, 8 con-rods and pistons sliding in
two banks at 90°, a firing order), and simpler things: meshing gears, a door that
opens and closes, a fan.

**The question this eval decides.**
1. How the motion is driven: kinematic drivers, Rapier motors/joints, keyframe
   tracks, or expressions.
2. The format the model writes (the smallest vocabulary that does a V8, gears and
   a door), how it composes with physics, validation and canonical bytes.
3. Whether Qwen4-35B-A3B (the gab profile's endpoint) can write it: a format bench.
4. Controls (start/pause/restart, speed, Reduce Motion, poster, parity).
5. The feat slices.

**Owner constraints (the physics ones, mandatory).** Motion is an OPTIONAL
extension loaded ON DEMAND; the base `scene3d` description and JSON schema stay
byte-identical (sha256 pinned at `packages/tools/test/scene3d.test.ts:197` and
`:203`); Qwen's static-scene validity must not regress.

### What exists today (verified)

- **The viewer already has a per-frame mover, used only by physics.** The scene
  graph keeps the top-level nodes by `spec.objects` index (`Built.tops`,
  `packages/core/scene3d-viewer/driver.ts:310-311`, filled at `:369`). A
  requestAnimationFrame loop runs only while a run is `running`
  (`driver.ts:608-626`) and writes each pose with `applyPose`
  (`driver.ts:572-578` → `packages/core/scene3d-viewer/physics.ts:61-70`, a
  position + quaternion). The run's state machine (`idle/running/paused/
  unavailable`) and the buttons it shows are pure and shared by the phone and the
  standalone toolbar (`packages/core/src/scene3d/physics-view.ts:29-61`). The
  page↔host messages are `{op:"physics",action}` and `{t:"physics",id,state}`
  (`packages/core/src/scene3d/page.ts:59-79`). Everything else renders on demand.
- **Transforms.** `at` is the centre, `rotate` is degrees as three.js Euler
  `XYZ` (`packages/core/src/scene3d/spec.ts:5-10`, applied at `driver.ts:366-368`).
  A group's children move with it (`driver.ts:355-358`).
- **Physics enters at ONE point, so the static path is untouched.** Tool mode
  rejects an unknown top-level key (`packages/core/src/scene3d/validate.ts:105-111`,
  the list at `:59-71`); client mode ignores it. The physics block is validated in
  one branch (`validate.ts:737-745`) and canonicalised last
  (`packages/core/src/scene3d/canonical.ts:144`, `put` skips `undefined`), so a
  scene without it keeps its bytes.
- **The base JSON schema is closed** (`additionalProperties: false`,
  `packages/core/src/scene3d/json-schema.ts:13`) and only names `physics` as
  «Reserved…» (`:70`). No provider sends tools in strict mode (no `strict` in
  `packages/providers/src`), so a top-level key the schema does not list still
  reaches the validator, exactly as `physics` did before S5.
- **The on-demand seam.** `scene3d_physics` (`packages/tools/src/scene3d-physics.ts:20-38`)
  is offered only when `conversationAsksForMotion` says so
  (`packages/core/src/scene3d/motion-request.ts:93-113`: a motion word in a user
  message + a 3D word or a `scene3d` call in the history). Registered at
  `packages/cli/src/wiring.ts:1586`. The word list (`motion-request.ts:17-70`)
  has «in movimento», «muov…», «anim…», but NOT «gira/girano», «rpm», «giri al
  minuto» — so today's gate misses a gear or a fan request (bench: 2 of 6 prompts).
- **Reduce Motion.** The phone reads it (`apps/mobile/src/ui/scene3d/Scene3dBlock.tsx:76`)
  but only to skip the full-screen fade (`Scene3dFullScreen.tsx:182`). Physics
  never auto-starts: the user presses «Avvia».

### Q1 — how motion is driven

| Option | V8 exact? | Deterministic / restart | Cost | Verdict |
|---|---|---|---|---|
| **A. Kinematic drivers + closed-form constraints** (spin at rpm, gear `follow`/`ratio`, slider-crank, swing, slide) | **yes, by construction** | pose = f(t), no state | 6 µs/frame for 17 V8 parts; no wasm | **recommended** |
| B. Rapier motors + revolute/prismatic joints | no (measured below) | needs a world rebuild; drifts | lazy wasm, closed loops solved iteratively | refuted for mechanisms |
| C. Keyframe tracks (t → pose) | only if the model writes the maths per frame | yes | huge for a V8 (8 pistons × N keys); the model must compute `x(θ)` by hand | rejected |
| D. Expressions (`"y":"0.043*cos(t*314)+…"`) | yes if written right | yes | a parser/evaluator in the page = an interpreter for model input (we keep model input DATA: `JSON.parse` → `validateScene` client mode, `driver.ts:106-119`) | rejected |

**The V8 maths (why A is exact).** For a crank of throw *r* (half the stroke),
con-rod *L*, crank angle θ (= rpm · 6°/s · t + the pin's phase) and bank angle β,
the piston pin sits on the bank line at
`x(θ) = r·cos(θ−β) + √(L² − r²·sin²(θ−β))` from the crank axis, and the rod runs
from the crank pin `C + r·(cos θ, sin θ)` to that point. Both ends are closed-form,
so the stroke is exactly 2r and the rod length is exactly L at every frame. A
cross-plane V8 is: banks β = ±45°, four throws at 0°, 90°, 270°, 180°, two rods per
throw (one per bank); the firing order (e.g. 1-8-4-3-6-5-7-2, 90° apart) follows
from those phases, it is not a separate input.

**Repro — the prototype is exact** (`.tentacle/tmp/scene3d-motion/selftest.ts`
over `motion.ts`, 2026-12-12; a two-cylinder example, throw 30 mm, rod 110 mm):

```
base valid true
motion errors []
0 p1:0.000,0.140,-0.060 r1:0.000,0.085,-0.060 p2:0.000,0.080,0.060 r2:-0.000,0.025,0.060
0.025 p1:0.000,0.106,-0.060 r1:-0.015,0.053,-0.060 p2:0.000,0.106,0.060 r2:0.015,0.053,0.060
0.05 p1:0.000,0.080,-0.060 r1:-0.000,0.025,-0.060 p2:0.000,0.140,0.060 r2:0.000,0.085,0.060
stroke 0.060000 expected 0.06 rod length max error 2.78e-17
V8 poses: 6.1 µs/frame (17 meshes)
```

**Repro — Rapier is not** (`.tentacle/tmp/scene3d-motion/rapier-crank.ts`: one
slider-crank, throw 43 mm, rod 150 mm, motorised revolute crank + two revolutes +
a prismatic piston, the viewer's dt 1/60, the repo's pinned
`@dimforge/rapier3d-compat`, 2026-12-12):

```
rpm 60: crank deg/step 6 · measured rpm (wrapped, aliasing-blind) 60 · stroke 86.6 mm (exact 86.0) · rod-length drift 0.4 mm · piston off-axis 0.00 mm
rpm 600: crank deg/step 60 · measured rpm (wrapped, aliasing-blind) 430 · stroke 127.8 mm (exact 86.0) · rod-length drift 26.3 mm · piston off-axis 0.00 mm
rpm 3000: crank deg/step 300 · measured rpm (wrapped, aliasing-blind) 742 · stroke 215.5 mm (exact 86.0) · rod-length drift 83.1 mm · piston off-axis 0.00 mm
```

At 600 rpm the closed loop already comes apart (a 128 mm «stroke», a rod 26 mm
off its length); at a V8's 3000 rpm the crank turns 300° per step and the loop
diverges. Sub-stepping by 50× would fix 3000 rpm at 50× the cost and still drift.
**Kinematic wins: exact, stateless (restart = t := 0, no world), no wasm, and
cheap.**

**One finding that holds for ANY option: real rpm cannot be shown in real time.**
At 60 fps a crank turns rpm/10 degrees per frame: 300° at 3000 rpm, which the eye
reads as −60° (wagon-wheel aliasing). So the viewer must slow fast mechanisms
down and SAY so: a time scale `k = min(1, 120 rpm / fastest part)` (≤ 12° per
frame), snapped to 1, ½, ⅕, 1/10, 1/25, 1/50, 1/100, shown as «al rallentatore
1/25 · 3000 giri/min reali». The model writes REAL rpm (the guide says so).

### Q2 — the format the model writes

**A top-level `motion` block with its own version, sibling of `physics`:**

```json
"motion":{"v":1,"parts":[
  {"id":"crank","spin":{"pivot":[0,0,0],"axis":[0,0,1],"rpm":3000}},
  {"id":"gearB","spin":{"pivot":[0.09,0,0.17],"axis":[0,0,1],"follow":"gearA","ratio":-2}},
  {"id":"door","swing":{"pivot":[0.45,1.05,0],"axis":[0,1,0],"from":0,"to":90,"seconds":4}},
  {"id":"drawer","slide":{"dir":[0,0,1],"from":0,"to":0.4,"seconds":3}},
  {"id":"pA1","piston":{"crank":"crank","throw":0.043,"length":0.15,"bank":-45,"phase":0,"rod":"rA1"}}
]}
```

Four verbs cover every case asked for: **spin** (fan, crankshaft, wheel; `follow`
+ `ratio` = gears, `ratio = −driver teeth / follower teeth`), **swing** (door,
wiper: cosine back-and-forth, `seconds` = one cycle), **slide** (drawer), and
**piston** (the slider-crank, with its optional `rod`). Rules:
- every moving id is a TOP-LEVEL object (the driver moves only `tops`,
  `driver.ts:310`); a group moves with its children; one motion per object;
- a part's rest pose is its written `at`/`rotate` at t = 0 — EXCEPT a piston and
  its rod: their position along the crank axis is kept (so the model puts each in
  line with its pin) and the rest is computed, so they always sit on the crank
  however the model placed them (pistons and rods are drawn upright, long along y);
- `bank` and `phase` are degrees from «straight up» (world +y projected on the
  plane ⟂ the crank axis; +x if the axis is vertical), right-hand rule.

**Composition with physics: exclusive per scene in v1.** A scene has `motion` OR
`physics` (a tool error with its fix). Later, a motion part can become a Rapier
`kinematicPositionBased` body that pushes dynamic ones (a conveyor, a fan hitting
a ball) — a follow-up, not v1.

**Validation and canonical bytes** mirror physics exactly: ONE `if (raw.motion !==
undefined)` branch next to `validate.ts:739`; `"motion"` added to the top-level
key list (`validate.ts:59-71`, which changes only an error string, never the
description or schema); `put(r, "motion", …)` after `physics` (`canonical.ts:144`)
with a fixed key order per part; caps: 64 parts, |rpm| ≤ 20 000, 0.2–120 s cycles,
`follow` chains ≤ 4 and acyclic, `length > throw`, a rod named by one piston only
and never moving on its own. Every error carries its fix (and, for a nested id,
WHERE it is: «"rA1" is inside the children of "pA1" — move it out to the
top-level "objects" list»; the bench showed the bare message was not enough).
Client mode mirrors physics OD8: `motion.v` > 1 → drawn static + «Scena mostrata
ferma: aggiorna l'app»; an invalid block → static + «Non riesco ad animare questa
scena»; a build from before motion ignores the key (static, no notice — the same
accepted limit as physics).

**On demand:** a companion tool `scene3d_motion` (no arguments; returns
`MOTION_GUIDE` = the format + one validated example, ~3.2 KB), offered by the SAME
gate as `scene3d_physics`, with the word list extended by mechanism words
(`gir(a|ano|are|ando|ino)`, `rpm`, `giri al minuto`, `giri/min`, `spinning`,
`rotating`; not «ruota/ruotano», which the static spiral-staircase prompt uses).
When the gate fires both companions are offered; their descriptions split the
job (motion = «mechanisms that move by themselves at a set speed», physics =
«things that fall or collide»).

### Q3 — can Qwen write it? (bench)

**Harness:** `.tentacle/tmp/scene3d-motion/bench.ts` (2026-12-12), a copy of the
physics bench (`.tentacle/tmp/scene3d-physics/bench/run2.ts`): Qwen4-35B-A3B on the
gab profile's endpoint (key fetched by its `apiKeyCommand`, never printed),
temperature 0.7, one retry with the validator's errors, the companion-guide call
not counted as a try. REAL base surfaces (`scene3dTool.description`,
`SCENE3D_JSON_SCHEMA`, `validateScene` tool mode, the real `scene3d_physics`)
plus the PROTOTYPE `motion` validator/guide/tool (`motion.ts`). When the extended
gate fires, the request carries `scene3d` + `scene3d_physics` + `scene3d_motion`.

**Motion prompts** (Italian, 6 × 3): `v8` (3000 rpm, two banks at 90°, stroke
86 mm, rods 150 mm), `v8loose` («un motore V8 che si muove»), `gears` (40/20 teeth,
⌀ 10/5 cm, 60 rpm), `door` (90 × 210, opens to 90° and back every 4 s), `fan`
(ceiling, 5 blades, 120 rpm), `mono` (single cylinder, stroke 60, rod 120, 600 rpm).
**Plausibility** is checked on the pose function, 2 s at 60 fps (no NaN, nothing
flies off, something moves) plus per prompt: V8 = 8 pistons + 8 rods, two banks
exactly 90° apart, each bank's four phases 90° apart (cross-plane), and for `v8`
throw 43 mm ± 10 %, rod 150 mm ± 10 %, 3000 rpm ± 1 %; gears = 60 and 120 rpm,
OPPOSITE directions, centre distance r₁ + r₂ ± 20 %; door = 90° ± 12 %, 4 s,
vertical axis, pivot on the edge (0.45 m from the centre ± 25 %); fan = 120 rpm,
vertical axis through the hub; mono = throw/rod/rpm as asked. «Pins» = share of
pistons whose drawn crank pin lies within ⅓ throw of where the solver puts it.

| run | first try | after one retry | plausible | `scene3d_motion` called | today's gate would offer |
|---|---|---|---|---|---|
| motion, guide v1 | 8/18 | 14/18 | 14/18 | 17/18 | 12/18 |
| **motion, guide v2** (nested-id fix text) | **12/18** | **15/18** | **15/18** | 18/18 | 12/18 |
| static (10 S0 prompts × 3) | 26/30 | 29/30 | — | 0/30 (gate 0/30) | 0/30 |
| physics prompts × 3, both companions offered | 16/18 | 18/18 | 10/18 (Rapier, 10 s) | motion 3 · physics 15 | 18/18 |

(v1 had one server `503 request_queue_timeout`, counted as a failure; v2 none.)

**The V8 works when it is valid — every valid V8 is right.** In v2, `v8loose`
3/3 valid on the first try and `v8` 1/3; all four have 8 pistons, 8 rods, banks
315°/45° (= ±45°, 90° apart) and cross-plane phases (0, 90, 270, 180); the `v8`
one has throw 0.043, rod 0.15, 3000 rpm exactly; pins aligned in 3 of 4 (one
loose V8 drew its crank pins at the wrong angles: the rods still sit on the
solver's pins, only the drawn pin geometry is off). Gears always turned opposite
at the right ratio, doors always swung on their edge, fans always on the hub.
Across both runs, **every valid motion scene was plausible** (29/29).

**What fails is NOT the motion format.** In v2 all 6 first-try failures and all 3
final failures are the same pre-existing base-format defect: Qwen sends
`objects` as a JSON-encoded STRING that also swallows the rest of the scene
(`destring.ts`: 19 such failures across all runs, 0 recoverable by decoding the
string once). It hits big outputs most (a V8 is 7–10 k completion tokens, gears
~9 k) and appears in the static run too (3 of its 4 first-try failures). It is
a separate base fix (a clearer error, «objects arrived as a string — send the
array itself», or a lenient decode), out of this eval's scope and filed below.
The v1 → v2 change (the nested-id error naming the parent + the guide rule
«pistons and rods too are TOP-LEVEL») removed every motion-format failure that
survived a retry in v1 (the model had nested each rod in its piston group).

**Non-regression.** The gate never fired on a static prompt (0/30, and «ruotano
di 27°» in the spiral prompt does not trip it), so a static request is byte-for-byte
main's (same tools, prompt tokens 3113 mean). 26/30 first try = 86.7 %, the same
as main's n = 90 rate in the physics bench (78/90 = 86.7 %); 29/30 after retry
(main 89/90). Physics validity is unchanged with two companions offered (16/18 and
18/18, as the physics bench). The push-door prompt («la spingo e ruota fino a 90
gradi») went to motion 3/3: a valid, plausible swing, but no hinge physics —
acceptable (both render a door turning to 90°); the guides keep «push» on the
physics side. The other physics plausibility misses (box stack «below floor» 3/3,
pendulum «nothing moved» 2/3) are physics-format issues, unchanged by motion.
**Cost:** `scene3d_motion` adds ≈ 130 prompt tokens (physics prompts: 3308 here vs
3177 with physics alone in the physics bench), only when the gate fires.

### Q4 — controls

Reused as is: the run state machine and its buttons (`physicsControls`,
`physics-view.ts:29-47`): «▶ Avvia», «❚❚ Pausa», «↻ Ricomincia»; the same page
messages (`page.ts:59-79`); never auto-start; pause when hidden
(`driver.ts:653-655`), on app background, on context loss. A motion scene never
reaches `unavailable` (no wasm). Restart = t := 0 (stateless). Auto-pause after
60 s of wall time (a mechanism is watched longer than a fall; ≈ 6 µs/frame of maths).

**Poster:** the t = 0 pose, computed by the same pure function (so pistons and
rods sit on the crank in the still image too; `poster()` at `driver.ts:504-525`
applies it before rendering). The poster cache key changes only for motion scenes
(their canonical bytes include `motion`).

**Speed** — the new control. 1× is the comfortable speed `k` (Q1), never more than
real time. Two variants for the mockups:
- **A (recommended) — three word chips** «Lento · Normale · Veloce» (¼k, k, 4k,
  capped at real time and at 12° per frame), the selected one marked by a check
  glyph and bold weight, never by colour alone; under the box a grey caption
  «al rallentatore 1/25 · 3000 giri/min reali» (absent when the mechanism runs in
  real time). On the phone the chips sit in the same glass capsule as Avvia/Pausa
  (inline) and beside the preset capsule (full screen).
- **B — a slider** «Velocità» from 1/100 to 1×, logarithmic, with its value
  spelled out under it («1/25 del reale»). Finer, but a slider in an inline chat
  row fights the scroll gesture and the orbit drag.

**Reduce Motion:** never auto-start (already true); with Reduce Motion ON the first
«Avvia» starts at «Lento» and full screen opens without a fade (already true).
User-started motion is allowed — the setting is about motion the user did not ask
for. **VoiceOver:** «…, in movimento, 3000 giri al minuto, rallentato 25 volte»,
actions «Avvia», «Pausa», «Ricomincia», «Più lento», «Più veloce».

**Parity.** One pure `motionControls(state, scale)` (next to `physicsControls`)
decides buttons + speed + caption for the phone, the web row and the standalone
toolbar (the TUI's browser page, `driver.ts:955-1021`, which gets the same words
and a «Velocità: Normale» cycling button). The TUI row gets the token `3D ·
motion` like `3D · physics` (`packages/tui/src/scene3d-row.ts:117-119`).

### Q5 — slices

See Implementation → Files; summary: **S1** core + tool + gate (M · cross-module ·
Opus), **S2** viewer + standalone toolbar + TUI (M · cross-module · Opus), **S3**
phone + web chrome + e2e (M · cross-module · Opus or Sonnet). One code task at a
time, in that order.

## Implementation

*— claude-opus-5-5, 2026-12-12*

**APPROVED** — orchestrator, under the owner's delegation (no choice below weakens
an AGENTS §7 trust rule: the scene stays bounded DATA parsed by `validateScene`
client mode; no laptop effect, no protocol, no persistence change).

### Load-bearing assumption

**A mechanism's motion is a pure function of t applied to the top-level nodes
through the seam physics already uses** — `Built.tops` (`driver.ts:310-311`,
`:369`) + `applyPose` (`physics.ts:61-70`) inside the rAF loop that runs only
while `running` (`driver.ts:608-626`). Proven for the maths by the prototype
(stroke exact, rod length error 2.8e-17, 6 µs/frame for a V8) and for the seam by
reading: `syncMeshes` already writes poses by `spec.objects` index from a run
object with `poses()`/`advance()`/`act()` (`driver.ts:572-578`, `:608-645`); a
`MotionRun` with the same three methods slots in without Rapier.

### Preconditions

- Base surfaces untouched: motion never enters `DESCRIPTION`
  (`packages/tools/src/scene3d.ts:35-37`) or `SCENE3D_JSON_SCHEMA`; both shas stay
  pinned (`packages/tools/test/scene3d.test.ts:197`, `:203`).
- One validator entry and canonical-last, as physics (`validate.ts:737-745`,
  `canonical.ts:144`); a static or physics scene keeps its bytes.
- The offering seam: `Tool.offered(conversation)` + `conversationAsksForMotion`
  (`scene3d-physics.ts:31`, `motion-request.ts:93-113`).
- Page contract typed once (`page.ts:59-79`), phone acceptor exact-keys
  (`apps/mobile/src/scene3d-bridge.ts:94-97`); the web sends `op:"physics"`
  (`apps/web/src/transcript/Scene3dRow.tsx:256`, pause-on-hide at
  `apps/web/src/scene3d-web.ts:171`).
- No protocol bump, no `protocol.d/` note: the scene is still the call's arguments
  + a `scene3d` artifact of canonical bytes (as physics, eval scene3d D5).

#### Orchestrator decisions

The owner delegated the details; the recommended option is taken for each.
- **OD1 — kinematic drivers** (Q1 A). Rapier motors refuted by measurement;
  keyframes and expressions rejected.
- **OD2 — format:** top-level `motion` `{v:1, parts:[{id, spin|swing|slide|piston}]}`
  (Q2); pistons/rods placed by the solver; exclusive with `physics` in v1.
- **OD3 — on demand:** companion tool `scene3d_motion` (description ≤ 400 bytes,
  pinned), offered with `scene3d_physics` by the one gate, word list extended
  with mechanism words (Q2). Kinematic `follow` of physics bodies: a follow-up.
- **OD4 — page contract:** keep `{op:"physics"}`/`{t:"physics"}` (the run
  messages; renaming them is churn with no user value), add ONE request
  `{op:"speed", speed:"slow"|"normal"|"fast"}`; no new reply (the host computes
  the caption from the spec with the pure `motionTimeScale(spec)`).
- **OD5 — controls:** variant A (word chips + caption); never auto-start; Reduce
  Motion → first start at «Lento»; auto-pause 60 s; poster = t = 0 pose.
- **OD6 — UI words (it/en):** «Lento/Normale/Veloce» · «Slow/Normal/Fast»;
  caption «al rallentatore 1/N · R giri/min reali» · «slowed 1/N · R rpm real»;
  TUI token `motion`. Anything new is «nuovo» in the mockups (A and B, after this
  verdict).

### Design

```
model ──scene3d_motion()──▶ MOTION_GUIDE (core constant; its example validated by a test)
model ──scene3d({…,motion})──▶ validateScene (tool) ── motion? ──▶ validateMotion (new)
                                    │ no motion: today's path, byte-identical
canonical (+motion last) ─▶ artifact / row ─▶ page: parseScene (client) ─▶ show / poster(t=0)
host ─op physics/speed─▶ MotionRun.advance(dt·k) ─▶ motionPoses(spec,t) (pure) ─▶ applyPose(tops)
```

- **Core (pure, React-free):** `scene3d/motion.ts` — types, caps, `validateMotion`
  (with the nested-id fix text), `motionCanonical`, `motionPoses(spec, t)` (the
  closed forms of Q1), `motionTimeScale(spec)`, `MOTION_GUIDE` + example;
  `scene3d/motion-view.ts` — `motionControls(state, speed, scale)`.
- **Viewer:** `scene3d-viewer/motion.ts` — `MotionRun` (`state`, `act`, `advance`,
  `poses`, same shape as `PhysicsRun`), reusing `physicsNext`; `driver.ts` picks
  `MotionRun` when `spec.motion` is set (no Rapier load), applies t = 0 poses in
  `poster()` and `show`, adds the speed op and the toolbar chip.
- **Tool:** `packages/tools/src/scene3d-motion.ts` (like `scene3d-physics.ts`).

### Files

In dependency order (no protocol, daemon or client changes):

**S1 — `feat/scene3d-motion-core`** (M · cross-module · Opus exec, standard Review)
1. `packages/core/src/scene3d/spec.ts` — `SceneMotion` types, `SCENE3D_MOTION_VERSION`, caps, `SceneSpec.motion?`, `motionDropped?`.
2. `packages/core/src/scene3d/motion.ts` (new) — validator, canonical, poses, time scale, guide.
3. `packages/core/src/scene3d/validate.ts` — `"motion"` in the key list; ONE branch after physics; motion + physics → error.
4. `packages/core/src/scene3d/canonical.ts` — `put(r, "motion", …)` after physics.
5. `packages/core/src/scene3d/summary.ts`, `view.ts` (`sceneA11y` «in movimento»), `index.ts`.
6. `packages/core/src/scene3d/motion-request.ts` — the mechanism words.
7. `packages/tools/src/scene3d-motion.ts` (new), `packages/tools/src/index.ts`, `packages/cli/src/wiring.ts` (next to `:1586`).
8. Bench gate (below) before merge.

**S2 — `feat/scene3d-motion-viewer`** (M · cross-module · Opus exec, standard Review)
1. `packages/core/src/scene3d/page.ts` — `{op:"speed"}`, the words.
2. `packages/core/src/scene3d/motion-view.ts` (new).
3. `packages/core/scene3d-viewer/motion.ts` (new) · `driver.ts`.
4. Regenerate `apps/mobile/assets/scene3d/renderer.html` (`scripts/gen-scene3d-renderer.ts`, unchanged).
5. `packages/tui/src/scene3d-row.ts` — the `motion` token; `changelog.d/scene3d-motion.added.md`.

**S3 — `feat/scene3d-motion-hosts`** (M · cross-module · Opus or Sonnet exec, standard Review)
1. `apps/mobile/src/scene3d-live.ts`, `scene3d-display.ts` (it/en words), `scene3d-bridge.ts` (no new reply; only the speed request type).
2. `apps/mobile/src/ui/scene3d/Scene3dBlock.tsx`, `Scene3dLiveView.tsx`, `Scene3dFullScreen.tsx` — render only.
3. `apps/web/src/transcript/Scene3dRow.tsx`, `apps/web/src/scene3d-web.ts`.
4. `apps/mobile/e2e/flows/<next>-scene3d-motion.yaml` (new).

### Failure modes

| Case | Converges to |
|---|---|
| The model nests a piston/rod in a group | tool error naming the parent + «move it out to the top-level objects»; one retry (bench) |
| The model writes `motion` without the guide | `motion: unknown`-style errors carry «format: call scene3d_motion» (a `MOTION_POINTER`, which also opens the gate like `PHYSICS_POINTER`, `motion-request.ts:108-109`) |
| `motion` + `physics` in one scene | tool error «motion OR physics, keep one»; client mode: physics wins, motion dropped (`invalid` notice) |
| Crank pins drawn at the wrong angle | the rods still sit on the computed pins (solver-placed); only the drawn pin geometry is off — a validator NOTE (not an error) when no crank child lies within ⅓ throw of an expected pin |
| A fast part (3000 rpm) | time scale `k`, caption says so; never > 12°/frame |
| `follow` loop / unknown id / rod reused | tool error with its fix; client: block dropped, static + notice |
| `motion.v` > 1 / invalid in client mode | static + notice (OD8 of physics, same words) |
| A pre-motion app build | static, no notice (accepted, same as physics) |
| A false gate hit («gira» in a coding chat) | needs a 3D word too; cost ≈ 150 prompt tokens, no behaviour change |
| Page hidden, app background, context lost, unmount | pause; restart is t := 0 (stateless) |
| Over the 64 KiB cap | measured on canonical bytes incl. `motion` (`validate.ts:747-753`) |
| Variant hides a moving part | it is not drawn; a piston whose crank is hidden stays at its t = 0 pose |

### Tests

Red before green on the assertion; non-vacuity by mutation (AGENTS §9).
- **Pins (green before and after):** the two base shas
  (`packages/tools/test/scene3d.test.ts:197`, `:203`); the canonical fixtures'
  bytes; the `scene3d_physics` description bytes.
- **Core (`scene3d-motion.test.ts`):** validator — every cap and every error has
  its fix, the nested-id message, motion + physics; canonical round-trip; client
  `newer`/`invalid`; `MOTION_GUIDE`'s example validates; **the V8 property**: a
  cross-plane V8 spec → over one revolution every piston's travel = 2·throw
  (±1e-9), |wristpin − crankpin| = length at every step, the 8 TDCs 90° apart in
  the order the phases imply; gears turn opposite at the teeth ratio; a swing hits
  `from`/`to` at 0 and seconds/2; `motionTimeScale` snaps (3000 rpm → 1/25).
  Mutation: flip the sign of `sin` in the crank pin → the length assertion fails.
- **Gate (`motion-request.test.ts`):** «due ingranaggi che girano in 3D» and «a
  3D fan at 120 rpm» → offered; the spiral prompt «ruotano di 27°» and «git push»
  → not.
- **Viewer (`scene3d-viewer-motion.test.ts`, Bun):** `MotionRun` restart → t = 0
  poses bitwise; a 1 s frame gap advances by `k·1 s`; auto-pause at 60 s; the
  poster uses the t = 0 pose.
- **Hosts:** `motionControls` per state/speed (it/en); bridge unchanged keys;
  TUI token only with motion; renderer page regenerated, size budget unchanged
  (no new dependency).
- **Journey (S3):** e2e flow — a seeded V8 scene inline → «Avvia» → «Pausa»
  visible → «Veloce» → full screen → «Ricomincia». (Single principal per client;
  the daemon is not involved beyond today's scene3d row, so no cross-client
  journey test is required by §8.)
- **Bench gate (S1, before merge):** this eval's harness
  (`.tentacle/tmp/scene3d-motion/bench.ts`) on the REAL surfaces — static n = 90
  per arm, main vs branch interleaved, the physics criterion (no worse than main
  beyond noise); motion 6 × 3 ≥ 15/18 after one retry and ≥ 12/18 plausible;
  physics 6 × 3 must still call `scene3d_physics` (not motion) and keep ≥ 15/18.

## Execution

*— claude-opus-5-5, 2026-12-12*

Executed on the branch the orchestrator gave (`eval/scene3d-motion`), S1 + S2 in one
pass; S3 not started. The doc stays at `docs/eval/` (the `git mv` to `feat/` is the
orchestrator's call: it renames the path the chain reads).

**Load-bearing check (re-run first): holds.** `bun .tentacle/tmp/scene3d-motion/selftest.ts`
→ `stroke 0.060000 expected 0.06 rod length max error 2.78e-17`, `V8 poses: 6.5 µs/frame`.
The seam is as the plan says: `syncMeshes` writes `run.poses()` by `spec.objects` index
through `applyPose` (`driver.ts`), so `MotionRun` drops in without Rapier.

**S1 — core + tool + gate: DONE except the bench gate (item 8).**
- `spec.ts`: `SCENE3D_MOTION_VERSION`, `SCENE3D_MOTION_CAPS`, `SceneSpin/Swing/Slide/Piston`,
  `SceneMotion`, `SceneSpec.motion?`, `SceneMotionDropped`, `motionDropped?`.
- `scene3d/motion.ts` (new): `validateMotion` (tool: every error + its fix, nested id
  names its parent, `MOTION_POINTER` last; client: strip / `invalid` / `newer`),
  `motionPoses(spec, t, frozen?)`, `pistonState`, `motionFastestRpm`, `motionTimeScale`,
  the crank-pin NOTE, `motionCanonical`, `MOTION_EXAMPLE` + `MOTION_GUIDE`.
- `validate.ts`: `"motion"` in `TOP`; ONE branch after physics; motion + physics → tool
  error, client keeps physics and drops motion (`invalid`). `canonical.ts`: motion LAST.
- `summary.ts` («motion: N parts»), `view.ts` `sceneA11y` («in movimento, 3000 giri al
  minuto, rallentato 25 volte»), `index.ts`.
- `motion-request.ts`: `gir(a|ano|are|ando|ino)`, `giri al minuto`, `giri/min`, `rpm`,
  `spinning`, `rotating`; `MOTION_POINTER` opens the gate like `PHYSICS_POINTER`.
- `tools/src/scene3d-motion.ts` (new), `tools/src/index.ts`, `cli/src/wiring.ts`
  (registered right after `scene3d_physics`).

**S2 — viewer + standalone toolbar + TUI: DONE.**
- `page.ts`: `{op:"speed", speed}` + `SCENE3D_MOTION_SPEEDS`; no new reply.
- `scene3d/motion-view.ts` (new): `motionControls(spec, state, speed, locale, dropped?)`
  (the physics buttons + chips + caption), `motionSpeedScale`, `motionFirstSpeed`
  (Reduce Motion → slow), `motionNextSpeed`, `motionCaption`, `MOTION_SPEED_WORDS`.
- `scene3d-viewer/motion.ts` (new): `MotionRun` (same shape as `PhysicsRun`),
  `motionRestPoses`. `driver.ts`: `newRun` builds a `MotionRun` for a motion scene (no
  Rapier, never `unavailable`); `poster()` applies the t = 0 poses; `show`/standalone
  start it idle; `{op:"speed"}`; standalone toolbar «Speed: Normal» cycling button +
  caption. Renderer regenerated (`bun run scripts/gen-scene3d-renderer.ts`, 2 924 809
  chars, no new dependency).
- `tui/src/scene3d-row.ts`: `3D · motion` token. `changelog.d/scene3d-motion.added.md`.

**S3 — phone + web + e2e: NOT STARTED** (next code task: the phone/web hosts must
show the run controls when `spec.motion` is set, send `{op:"speed"}`, and the e2e flow).

**Drift from the plan (and why).**
1. `MOTION_SCALES` adds 1/200: with the plan's list the 20 000 rpm cap ran at 200 rpm
   on screen (20°/frame), against «never > 12°/frame».
2. «Veloce» = min(1, 4k), capped at real time only. Capping it at 12°/frame too would make
   «Veloce» equal «Normale» for every fast mechanism (k is already at that limit); 4k
   is 48°/frame, well under the 180° aliasing limit.
3. No new standalone words: the speed words come from `MOTION_SPEED_WORDS` by the page's
   existing `locale`.
4. Caps add `maxRatio: 100`, and a geared part's effective rpm must stay ≤ 20 000.
   Numbers are rounded to 4 decimals at validation, so the tool's spec and a client's
   re-parse of the canonical bytes are the same.
5. A rod of a frozen (hidden) crank stays at t = 0, like its piston.

**Red / green.** Red = base behaviour reinstated as a mutation (an archive extraction of
HEAD was not permitted here): with `"motion"` removed from `TOP` and the branch
disabled, `scene3d-motion.test.ts` → `0 pass 37 fail`, errors
`motion: unknown top-level key — valid keys: …, physics`. Green after:

```
bun test packages/core/test/scene3d-*.test.ts packages/tui/test/scene3d-row.test.ts \
  packages/tools/test/scene3d{,-motion,-physics}.test.ts packages/cli/test/{scene3d-wiring,wiring}.test.ts
 332 pass
 0 fail
```
The base pins hold (description + schema sha in `tools/test/scene3d.test.ts`, the physics
description, the canonical fixtures).

**Mutations (each reverted, then green again).**
| Mutation | Result |
|---|---|
| crank pin turned by −θ (`qAxis(u, -th)`) | V8 property (rod length) fails |
| drop `gir…` and `rpm` from the gate words | «mechanism requests … bring the tools in» fails |
| drop `tools.register(scene3dMotionTool)` | registration + request-tools tests fail (2) |
| `MotionRun` restart keeps `t` | «restart → t = 0 poses, bitwise» fails |
| auto-pause threshold ×1e9 | «auto-pause after 60 s» fails |
| drop the `view.motion` branch of the TUI row | «`· motion` token» fails |

Lint: `bunx biome check` on every changed file → clean. Narrow typecheck:
`tsc --noEmit -p packages/core/scene3d-viewer` clean; the test, tool and cli files have no
errors under a scratch tsconfig. The full gate is the orchestrator's script.

**Not done / unverified.**
- **Bench gate (S1 item 8) not run:** it needs the gab profile's live Qwen endpoint and
  hours of calls (static n = 90 per arm × 2, motion and physics 18 each), beyond one
  foreground run. To verify: point `.tentacle/tmp/scene3d-motion/bench.ts` at
  `@tentacle/core`'s `validateMotion`/`MOTION_GUIDE` and `@tentacle/tools`' `scene3dMotionTool`
  in place of the prototype, then run it.
- Poster/rendered frames are not checked by eye (the driver's poster path is DOM-only;
  `motionRestPoses` = the run's t = 0 poses is tested). Live use is S3 (phone).

### Fix round 1

*— claude-opus-5-5, 2026-12-12*

1. **HIGH tool-name parity — FIXED.** `packages/core/src/tool-groups.ts:23`: `scene3d_motion`
   joins `visuals` (after `scene3d_physics`), so `visuals: false` disables it too and
   `disabledTools: ["scene3d_motion"]` is a known name. Pinned lists updated:
   `config/test/tool-groups.test.ts` (2), `config/test/load.test.ts` (2),
   `daemon/test/tool-toggles.test.ts` (2), `client/test/pending-capabilities.test.ts` (3),
   `agent/test/capabilities.test.ts` (1). Red: `tool-names-parity.test.ts` 1 fail
   (`- "scene3d_motion"` missing from `BUILTIN_TOOL_NAMES`). Green: those files + `cli/test/wiring`,
   `cli/test/scene3d-wiring`, `tools/test/scene3d-motion` 160 pass / 0 fail. Mutation: drop
   the group entry, keep the tests → 9 fail; restored → 102 pass / 0 fail.
2. **HIGH web CSP drift — FIXED.** `apps/web/deploy/Caddyfile.web:15`: the page script hash
   `3G1i…` → `ZYPW…` (the line the test computes). Red: `harden.test.ts` 1 fail (Caddy ≠ CSP).
   Green: `apps/web/test` 244 pass / 0 fail. The red run IS the mutation (the old hash).
3. **MEDIUM bench gate — NOT FIXED (owner).** Still needs the owner's live Qwen endpoint
   (see «Not done» above).
4. **MEDIUM promotion/branch — NOT FIXED (orchestrator).** `git mv` to `docs/feat/` and the
   `feat/…` branch are the orchestrator's (this executor may not checkout/commit).

Lint: `bunx biome check` on the 7 changed files → clean (one auto-format).

### Rebase on main + S1 bench gate

*— claude-opus-5-5, 2026-12-12*

**Rebase** onto `main` 48ffac5c (`fix/scene3d-stringified-objects` merged). There were two conflicts,
both in generated files:
- `apps/mobile/assets/scene3d/renderer.html`: regenerated with `bun run scripts/gen-scene3d-renderer.ts`.
- `apps/web/deploy/Caddyfile.web:15`: the page-script hash, set to the value
  `apps/web/test/harden.test.ts` computes.

Neither was hand-merged.

**Error path kept consistent with the base fix** (commit ad084e48). The base fix names a
stringified `objects`/`variants` («arrived as a string — send the array itself»). A
stringified `motion` now gets the same class of error, not the generic «an object like …»:
- The new message: `motion: arrived as a string — send the object itself ({"v":1,"parts":[…]}), not "{…}"`.
- It is in tool mode only (`packages/core/src/scene3d/motion.ts`, `validateMotion`).
- Red: the new case in `scene3d-motion.test.ts` failed (1 fail). Green: 38 pass.

A `motion` key swallowed inside a stringified `objects` is already recovered by the base
`decodeStringifiedFields`, which runs before `validateScene` in the real tool. The renderer and
the CSP hash were regenerated again after this change.

**Gate:** `bun run check` → typecheck clean, `biome check` 3625 files clean, **27147 pass, 24 skip, 0 fail**.

**S1 bench gate: PASS.** The harness is `.tentacle/tmp/scene3d-motion/gate/bench.ts`, adapted
from the eval's `bench.ts` and the run2.ts protocol of scene3d-physics:
- Fixed temperature 0.7, one retry; a guide call is not a try.
- One request at a time to the gab profile's `Integral-Inference/Qwen4-35B-A3B-NVFP4`.
- The surfaces are the REAL ones. The main arm imports the repo-root checkout (`main` 48ffac5c):
  `scene3dTool` + `scene3dPhysicsTool`, each sent only when its `offered()` says so.
- The branch arm (this worktree, ad084e48) adds `scene3dMotionTool`, also behind its own
  `offered()`.
- A scene3d call is judged by the real `execute`, so the error text the model reads is the
  shipped one, destring notes included.
- Motion plausibility is the eval's checks run on the real `motionPoses`. Physics plausibility
  is the 10 s Rapier check.
- Before the run, a dry check confirmed that each arm resolves its own tree: main's tool
  rejects `motion: unknown top-level key`, the branch's accepts it.

| run | first try | after retry | offered | guide called | key | plausible | prompt tokens (1st call) |
|---|---|---|---|---|---|---|---|
| static, main (n = 90) | 87/90 | 90/90 | 0/90 | — | — | — | mean 3113 |
| static, branch (n = 90) | 87/90 | 89/90 | **0/90** | — | — | — | mean 3113, **identical per prompt × run** |
| motion, branch (6 × 3) | 16/18 | **18/18** | 18/18 | motion 18 | motion 18 | **18/18** | mean 3319 |
| physics, branch (6 × 3) | 16/18 | **18/18** | 18/18 | physics **16**, motion 2 | physics 16, motion 2 | 9/18 (sim) | mean 3308 |

- **Static:** the Newcombe 95 % interval on branch − main, first try, is 0.0 pp, CI [−6.4, +6.4].
  After the retry it is −1.1 pp, CI [−6.0, +3.1]. Both contain 0, so the branch is not worse
  beyond noise (the physics criterion).
- By construction the two static arms send byte-identical requests: no static prompt opens
  either gate, and `prompt_tokens` are equal on every pair.
- Main's first-try fails: an unknown material ×2 and no tool call ×1. The branch's first-try
  fails: a stringified `objects` ×1 (base fix message), an unknown material ×1 and no tool
  call ×1.
- The branch's one row that failed both tries (shed r1) was the stringified `objects`, then
  a `holes` profile error. Both are base-format errors, with no motion involvement.
- **Motion:** 18/18 against the ≥ 15/18 target, and 18/18 plausible against ≥ 12/18. Every V8
  run (v8 + v8loose, 6/6) has 8 pistons and 8 rods, banks 90° apart, and phases 90° apart in
  each bank. The v8 runs also have throw 43 mm, rod 150 mm and 3000 rpm.
- The 2 first-try fails were mono r1 (the rod listed as a separate moving part; fixed by the
  error's own text) and fan r2 (a made-up top-level `motors` key). Both passed on the retry.
- **Physics:** 16/18 call `scene3d_physics` and produce a physics scene, against the ≥ 15/18
  target. All 18/18 are valid. The 2 that call `scene3d_motion` are the push-door (door r1,
  r2): that routing was already noted in the eval Review and accepted.
- The 9/18 sim plausibility is not a gate criterion and is not caused by this diff. The physics
  guide is byte-equal on main and the branch (checked), and the base physics bench had 12/18.
  The failures are the model's scenes (stacks ×3 and a ball below the floor, a domino,
  pendulum or door that never moves).

Raw results: `gate/results-{static,motion,physics}.json`, `gate/*.log` (gitignored).
No prompt or guide tuning was needed.

## Review

*— claude-opus-5-5, 2026-12-12*

**Verdict: GO — kinematic motion, promote to S1.** «Come viene»: a V8 with
correct cross-plane kinematics comes out of Qwen in 4/6 V8 attempts (v2), each
one right in every checked property; the remaining failures are the base
format's stringified-`objects` defect, not the motion format.

What holds:
- Q1: kinematic is exact by construction (stroke = 2r, rod length error
  2.8e-17) and cheap (6 µs/frame for a V8); Rapier motors are refuted by
  measurement (600 rpm: 128 mm «stroke» for 86, rod off by 26 mm; 3000 rpm
  diverges). Keyframes/expressions rejected (cost / an interpreter for model input).
- Q2: four verbs (spin + follow, swing, slide, piston) cover the V8, gears, the
  door, the fan; the base description and schema stay byte-identical; a
  solver-placed piston/rod makes the model's placement errors harmless.
- Q3: motion 15/18 valid and plausible after one retry (≥ 15/18 target met
  exactly; 12/18 first try); static unchanged (26/30, 29/30, gate 0/30);
  physics unchanged (16/18, 18/18).
- Q4: reuse the run controls; speed is the one new control (variant A);
  real-time rpm is impossible to show (aliasing) — the viewer slows down and says so.

What does not / risks:
- The 15/18 margin is thin and rests on the stringified-`objects` defect; the
  S1 bench gate (≥ 15/18) could fail on noise. Recommended first: the base fix
  below, which helps static scenes too.
- Today's gate misses mechanism words (gears, fan: 6/18 motion prompts); S1
  extends it. A push-door now routes to motion (acceptable, noted).
- The bench's plausibility is the pose maths, not rendered frames; the eye check
  of posters at t = 0 and mid-stroke is S2's QA.
- Pre-motion app builds show motion scenes static with no notice (same accepted
  limit as physics).

**Follow-up filed for the orchestrator (not part of this eval's slices):**
`fix/scene3d-stringified-objects` — Qwen sends `objects` as a string swallowing the
rest of the scene (19 failures here, also 3/30 static); the error should say so
and how to fix it. Type: fix · Size: S · Blast: contained · Suited: Sonnet.

How the planner behaved: one prototype iteration (v1 → v2 error text) driven by
the bench's own failures; both runs are reported.

## Review

*— claude-opus-5-5, 2026-12-12* (fresh context; the S1+S2 code on this branch, `git diff main...HEAD`)

**Verdict: REQUEST-CHANGES** — the gate is red (2 fails, both from this diff).

1. **HIGH: `bun run test` red, tool-name parity.** `packages/agent/test/tool-names-parity.test.ts:21`: the exported `SCENE3D_MOTION_TOOL_NAME` is missing from `BUILTIN_TOOL_NAMES` (`@tentacle/config`, fed by `packages/core/src/tool-groups.ts:23`, where `visuals` lists `scene3d_physics` but not `scene3d_motion`). What goes wrong: with the `visuals` group off, `scene3d` is disabled but `scene3d_motion` is still offered when the gate fires. A model can then load a format it cannot use, and `disabledTools: ["scene3d_motion"]` is not a known name. Fix: add it to `visuals` and update the pinned lists (`capabilities.test.ts:333`, `tool-groups.test.ts`, `load.test.ts`, `tool-toggles.test.ts`, `pending-capabilities.test.ts`).
2. **HIGH: `bun run test` red, web CSP drift.** `apps/web/test/harden.test.ts:122`: the regenerated renderer changed the bundled script's sha256, but the web Caddy header still carries the old hash (`3G1i…`, the computed one is `ZYPW…`). What goes wrong: once deployed, the web's CSP blocks the scene3d page script, and EVERY 3D scene on the web (static ones too) fails to render. `apps/web` is not in this diff, so `main` is green here.
3. **MEDIUM: the plan's merge gate was not run.** The S1 bench gate (Implementation › Tests: static n = 90 per arm, motion ≥ 15/18, physics still ≥ 15/18) is listed as "not run" in Execution. It is a pre-merge condition and needs the owner's live endpoint.
4. **MEDIUM (process, AGENTS §10):** code is on `eval/scene3d-motion`, and the doc is still in `docs/eval/`. Promotion means `git mv` to `docs/feat/` plus a `feat/…` branch. S1 and S2 are bundled on one branch, against the plan's one-slice-per-branch.

**Gate:** touched files 120 pass / 0 fail. Full `bun run test`: 27128 pass, 24 skip, **2 fail** (above). `bun run lint` clean; `bun run typecheck` clean. The mobile e2e gate was not run: no `apps/mobile` change except the regenerated asset (S3 not started).
**Mutation (§9), each reverted, tree byte-identical (`git status` empty):** crank pin `qAxis(u,-th)` → the V8 property test fails. `MotionRun` restart not resetting `t` → the restart-bitwise test fails. Dropping the `gir…` word → the gate test fails.
**Premises checked:** the base description and schema shas are still pinned (green). Canonical order is motion LAST (`canonical.ts:146`). The one validator entry (`validate.ts:750`) is TRUE. `syncMeshes`/`newRun` reuse is TRUE (`driver.ts:596-620`).
**Attacks tried:** follow loop A↔B → error + client `invalid` (holds). Geared over the cap (20000 rpm × 2) → error (holds). Rod = crank, or rod = another piston → error (holds). `v:2` → client `newer` (holds). Motion + physics → tool error (holds). Client: physics kept, motion dropped; the standalone toolbar then shows the `invalid` notice over a working physics scene (`driver.ts:983`). This needs hand-written input, so it is low. End-to-end trace of `MOTION_EXAMPLE`: tool → canonical → client round-trip is byte-equal; rod error 2.8e-17; k = 1/10.
**§7:** no protocol, persistence or broker change. The scene stays bounded data under client-mode validation. Before S3 the phone shows the physics capsule for a motion scene, with no speed control (accepted interim).
**Executor:** the code is clean, pure modules follow the §7 split, and the tests are non-vacuous. It reported the bench gate as not run honestly, but it called the gate "the orchestrator's script" and did not run the full suite, which would have caught #1 and #2.

### Round 2

*— claude-opus-5-5, 2026-12-12* (fresh context; `git diff HEAD~1`, commit a3c23ba2)

**Verdict: PASS (code).** Both HIGH findings are fixed. The two MEDIUMs need a person and are not code defects.
- #1 FIXED: `scene3d_motion` is in `visuals` (`packages/core/src/tool-groups.ts:23`). Mutation (entry dropped) → 4 fail: tool-names parity, tool-groups ×2, capabilities. Restored.
- #2 FIXED: `apps/web/deploy/Caddyfile.web:15` now carries the computed hash `ZYPW…`. Mutation (old hash `3G1i…`) → `harden.test.ts` fails. Restored.
- Tree byte-identical after both mutations (`git status` empty).
- Gate: `bun run test` 27130 pass, 24 skip, **0 fail**; `bun run lint` clean; `bun run typecheck` 0 errors.
- Regressions on the diff: only the group list and the pinned test arrays changed. No other consumer of `visuals` in mobile, web or TUI source.
- Still open, for the owner and orchestrator before merge: #3, the S1 bench gate (needs the live Qwen endpoint); #4, promotion (`git mv` to `docs/feat/` plus a `feat/…` branch).
