# feat/scene3d-motion-phone — motion controls on the phone and the web (scene3d motion S3)

> **Status:** implementation (APPROVED)
> **Branch:** `feat/scene3d-motion-phone`
> **Size:** M · **Blast:** cross-module · **Suited:** Opus or Sonnet exec; standard Review (fresh context recommended: two clients + the e2e gate)
> **Changelog:** `changelog.d/scene3d-motion-phone.added.md`

Type: feat · Size: M · Blast: cross-module · Suited: Opus/Sonnet

## Context

*— claude-opus-5-5, 2026-12-12*

Slice S3 of `docs/feat/scene3d-motion.md` (S1 + S2 merged in 440a9951: core, the
`scene3d_motion` tool, the viewer's `MotionRun`, the `{op:"speed"}` page request,
the standalone toolbar's «Velocità» button, the TUI `3D · motion` token). The
renderer page already runs a motion scene and accepts a speed. The phone and the web
do not. They show a motion scene with the physics capsule only (▶ Avvia / ❚❚ Pausa / ↻
Ricomincia), with no speed control and no caption. The S2 Review accepted this as an
interim state (`scene3d-motion.md` Review, «§7» line).

Owner decision, 12/12: speed control **variant A**. Mockups are in
`.tentacle/mockups/scene3d-motion/variant-a.inline.html`, crops `crops/ma-0..3.png`
(gitignored, owner's machine):
- **Chips:** three word chips «Lento · Normale · Veloce» in the SAME glass capsule
  as the run buttons. The capsule has two rows: run controls above, speed below,
  with a hairline between them. One row does not fit 360 pt.
- **Selected chip:** ✓ + bold + fill. Never colour alone: the owner is colour-blind.
- **Caption:** a grey line under the box, «al rallentatore 1/25 · 3000 giri/min
  reali». It follows the selected speed.
- **States:** at rest, the t = 0 pose with «Avvia» only (ma-0); running shows
  Pausa + Ricomincia (ma-1); paused shows Avvia + Ricomincia (ma-2).
- **Full screen:** the same capsule at the bottom, with the caption above it (ma-3).
- **Web:** the same words on the web row, in parity with the standalone toolbar.
- **Reduce Motion:** the first «Avvia» starts at «Lento».

**Repro** (2026-12-12, this branch = `main` 13b1b7f69): the hosts never reach the speed
seam that S2 built.

```
Grep pattern 'op: "speed"|motionControls|motionFirstSpeed'  path apps/
→ No matches found (0 occurrences, 0 files)
Grep same pattern in packages/core/scene3d-viewer/driver.ts
→ :55 imports motionControls; :576-582 setSpeed; :886 r.op === "speed"
```
The page handles the speed; no host sends it or draws the chips.

## Implementation

*— claude-opus-5-5, 2026-12-12*

**APPROVED.** The orchestrator approved it under the owner's delegation. No choice
below weakens an AGENTS §7 trust rule:
- It changes no protocol, persistence, broker or pod path.
- The scene stays bounded data, client-validated (`validateScene` client mode).
- The only new page message is S2's `{op:"speed"}`, sent host → page.

### Load-bearing assumption

**The phone and the web draw their scene chrome from ONE pure function,
`scene3dLiveChrome`, so motion controls added there reach both clients.**
- Phone: `apps/mobile/src/scene3d-live.ts:112-152`. It is called by `Scene3dBlock.tsx`
  (`:137-138` passes `physics`, `physicsDropped`) and by `Scene3dFullScreen.tsx:101`.
- Web: it imports the same module, `apps/web/src/transcript/Scene3dRow.tsx:29`, and
  calls it inline (`:205`) and in full screen (`:456`).
- Proof: the import lines above. The web has no chrome logic of its own; it renders
  `chrome.physics` (`Scene3dRow.tsx:342-355`).

The decision itself already exists and is pure. S2's
`motionControls(spec, state, speed, locale, dropped?)`
(`packages/core/src/scene3d/motion-view.ts:69-87`) returns the run buttons, the three
chips (`lit` = selected), and the caption. The caption is null in real time. The
whole result is empty when there is no reply yet or the block was dropped. The
standalone toolbar already uses it (`driver.ts:1044`). So all three clients share one
decision. (The brief calls it `motionControls(state, scale)`; the as-built signature is
kept, because the scale is derived from the spec inside.)

### Preconditions

- **The page owns the run.**
  - A motion scene gets a `MotionRun` and posts `physics: "idle"` on show
    (`packages/core/scene3d-viewer/driver.ts:605-613`); that is what makes ▶ appear.
  - `{op:"speed"}` sets the page-global `motionSpeed` (`driver.ts:574`, `:577-582`)
    and gets no reply (`page.ts:59-65`).
  - Consequence: a NEW WebView (a remount, full screen) starts at «normal». The
    host must re-send its speed (failure modes).
- **Page contract types:** `Scene3dRequest` with `{op:"speed"; speed}`,
  `SCENE3D_MOTION_SPEEDS` (`packages/core/src/scene3d/page.ts:65-69`).
  `scene3dRequestScript` serializes any request (`page.ts:96`).
- **Phone bridge:** the reply acceptor is exact-keys and already accepts
  `t:"physics"` (`apps/mobile/src/scene3d-bridge.ts:94-97`). There is no new reply,
  so the bridge does not change.
- **Pure helpers already exist:**
  - `motionFirstSpeed(reduceMotion)` (`motion-view.ts:33-35`).
  - `MOTION_SPEED_WORDS` it/en (`motion-view.ts:17-20`).
  - `motionCaption` (`:44-51`).
  - The scene's VoiceOver label «…, in movimento, 3000 giri al minuto, rallentato
    25 volte» (`packages/core/src/scene3d/view.ts:193`, `:236`). The row uses it via
    `sceneA11y` (`apps/mobile/src/scene3d-row.ts:172`).
- **Client drop:** client validation reports `motionDropped`
  (`packages/core/src/scene3d/validate.ts:757-789`). The row view carries only
  `physicsDropped` (`apps/mobile/src/scene3d-row.ts:81`, `:195`), so a
  `motionDropped` field must be added the same way.
- **Run state per client:**
  - Phone: the inline block keeps `physics` state + a command tick
    (`Scene3dBlock.tsx:117-119`). `Scene3dLiveView` injects `{op:"physics"}` per tick
    and pauses on background (`Scene3dLiveView.tsx:121`, `:128`).
  - Phone full screen keeps its own state and its own WebView
    (`Scene3dFullScreen.tsx:95`, `:109`, `:160`).
  - Web: `send({op:"physics"})` (`Scene3dRow.tsx:256`, `:487`). Pause on hide is in
    `apps/web/src/scene3d-web.ts:171`.
- **Reduce Motion sources:**
  - Phone: `useReduceMotion()` (`apps/mobile/src/ui/chart/ChartAppear.tsx:15`). It is
    already read in `Scene3dBlock.tsx:76`.
  - Web: `apps/web/src/transcript/use-reduce-motion.ts:3`.
- **e2e pattern:** flow `58-scene3d-physics.yaml`, seeded by `SCENE58` →
  `SCENE_PHYSICS_SPEC` (`apps/mobile/e2e/mock-model.ts:376-377`, `:1002-1009`).
  - Shots use `_shot.yaml`, which takes light + dark.
  - Flow numbers 56-60 are taken; the next free number is **61**.
- **Renderer/CSP:** S3 changes no page code. The renderer is NOT regenerated and the
  web CSP hash (`apps/web/deploy/Caddyfile.web:15`) does not move. If the executor
  does touch `packages/core/scene3d-viewer/` or `page.ts`, regenerate
  (`bun run scripts/gen-scene3d-renderer.ts`) and copy the hash line that
  `apps/web/test/harden.test.ts` prints.

#### Orchestrator decisions

The owner delegated the details; the recommended option is taken for each.

- **OD1 — one seam.** Extend `scene3dLiveChrome` with motion inputs:
  - Inputs: `spec`, `speed`, `locale`, `motionDropped`.
  - Outputs: `speeds: MotionSpeedChip[]`, `motionCaption: string | null`, and
    `motionNotice`, by calling `motionControls`.
  - The physics fields stay as they are for physics scenes.
  - For a motion scene, `physics` buttons come from `motionControls`. They are the same
    buttons; the notice takes the motion drop into account.
  - Rejected: a second chrome function per client (it would duplicate the decision).
- **OD2 — when the chips show.** Exactly when the run buttons show: a drawn live view
  after the page's first `physics` reply. This is `motionControls` returning `[]` on
  `state === null`, and it is the physics rule.
  - A non-live poster shows the t = 0 pose and the «Tocca per ruotare» pill, as for
    physics (flow 58 asserts no capsule on a poster).
  - ma-0 «a riposo · solo Avvia» is the live view at idle.
  - Rejected: chips on the non-live poster. They would need a WebView that does not
    exist yet, and a press would have to queue activation + start.
- **OD3 — the speed lives on the row, not the WebView.**
  - Phone: `Scene3dBlock` holds `speed` (initially «normal») and passes it to
    `Scene3dLiveView` and to `Scene3dFullScreen`. The choice follows into full screen
    and back.
  - Web: the row holds it.
  - Each WebView/iframe gets the speed sent on its first `physics` reply, and on every
    change. The page's global then always equals the host's.
- **OD4 — Reduce Motion.** On the row's FIRST «Avvia» with Reduce Motion on, the host
  sets speed «slow» (`motionFirstSpeed`) and sends `{op:"speed"}` BEFORE
  `{op:"physics", action:"start"}`. It is first per row and per mount of the app
  session, and is never re-forced after the user picked a speed.
  - The decision is a pure helper `motionStartRequests({speed, started, reduceMotion})
    → {speed, requests: Scene3dRequest[]}` in `apps/mobile/src/scene3d-live.ts`.
    The web imports it too.
  - Web: the same rule with `prefers-reduced-motion`.
- **OD5 — layout.**
  - Two rows in the one glass capsule: run buttons row, a hairline, the chips row.
  - The selected chip is ✓ + bold + fill. The fill is the existing lit-chip style
    (the preset chips' «✓ + fill + bold», `Scene3dRow.tsx:359`).
  - Caption: grey `palette.sec` text under the box, in the slot `physicsNotice` uses.
    A notice wins over the caption (they never coexist: a dropped block has no chips).
  - Full screen: the capsule sits at the bottom, centred, with the caption above it.
    With presets it sits beside the preset capsule (Q4).
- **OD6 — VoiceOver.**
  - Run buttons keep their labels «Avvia/Pausa/Ricomincia».
  - Each chip: role button, label = its word, `accessibilityState.selected` on the lit
    chip.
  - The chip row also has role `adjustable`, value = the selected word, and actions
    `increment` «Più veloce» / `decrement` «Più lento». A pure
    `motionSpeedStep(speed, +1|-1)` CLAMPS (no wrap), unlike the TUI's cycling
    `motionNextSpeed`.
  - Words in `scene3d-display.ts`: it «Più lento/Più veloce», en «Slower/Faster».
  - Web: chips are `<button aria-pressed>`.
- **OD7 — e2e seed.** `SCENE61` → `SCENE_MOTION_SPEC`: a reduced V8 (the core test's
  cross-plane V8 fixture, or `MOTION_EXAMPLE` if smaller; the rule is ≤ 64 KiB and
  `validateScene` tool-mode ok, asserted by a mock-model unit test).

### Design

```
row view (scene3d-row.ts) ─ spec, motionDropped ─┐
host state: physics reply, speed, started ───────┼─▶ scene3dLiveChrome (pure)
                                                 │      └─ motionControls (core, S2)
                                                 ▼
             { physics buttons, speeds[], motionCaption, notice }  ─▶ render only
                 Scene3dBlock / Scene3dFullScreen (RN) · Scene3dRow Chrome (web)
press chip   ─▶ setSpeed(s) ─▶ inject/send {op:"speed",speed:s}
press Avvia  ─▶ motionStartRequests ─▶ [speed?, physics start]
first physics reply on a (re)mount ─▶ send {op:"speed", speed} (resync)
```

### Files

In dependency order. There are no protocol, daemon, client or cli changes, and no page
change.
1. `apps/mobile/src/scene3d-row.ts`: `motionDropped` on the scene view, like
   `physicsDropped`.
2. `apps/mobile/src/scene3d-live.ts`:
   - `scene3dLiveChrome` gets the motion inputs/outputs (OD1).
   - New `motionStartRequests` (OD4) and `motionSpeedStep` (OD6).
   - A helper `motionResync(speed)` returns the request to send on a first reply.
3. `apps/mobile/src/scene3d-display.ts`: the a11y words «Più lento/Più veloce» ·
   «Slower/Faster». The chip words come from `MOTION_SPEED_WORDS`; do not duplicate them.
4. `apps/mobile/src/ui/scene3d/Scene3dLiveView.tsx`: a `speed` prop. It injects
   `{op:"speed"}` on change and on the first `physics` reply.
5. `apps/mobile/src/ui/scene3d/Scene3dBlock.tsx`, `Scene3dFullScreen.tsx`: render only,
   following OD3/OD5/OD6. testIDs: `${testID}-speed-{slow|normal|fast}`,
   `${testID}-motion-caption`.
6. `apps/web/src/transcript/Scene3dRow.tsx`: the same chips/caption inline and in full
   screen, `send({op:"speed"})`, and the OD4 rule with `useReduceMotion`.
   `apps/web/src/scene3d-web.ts` changes only if a web-specific word is needed.
7. `apps/mobile/e2e/mock-model.ts` (`SCENE61` seed), and
   `apps/mobile/e2e/flows/61-scene3d-motion.yaml` (new).
8. `changelog.d/scene3d-motion-phone.added.md`.

### Failure modes

| Case | Converges to |
|---|---|
| A new WebView (remount, a full screen open, an app restart of the view) starts at the page's «normal» | the host re-sends its speed on that view's first `physics` reply (OD3); test: the chrome/live-view helper returns the resync request |
| A speed chip is pressed before the first reply | no chips are drawn before it (OD2); nothing to drop |
| A chip is pressed while paused or idle | the speed is stored and sent; the caption updates at once; the run applies it on the next start (`MotionRun.speed`) |
| Reduce Motion on, but the user already picked «Veloce» | not overridden: `started`/user-picked state wins (OD4 test) |
| Real-time mechanism (scale ≥ 1) | caption null; the chips are still shown (Lento still slows it) |
| `motionDropped` (`invalid` / `newer`) | no chips, no caption; the physics notice words «Non riesco ad animare…» / «aggiorna l'app»; drawn static |
| A physics scene (no `motion`) | byte-identical chrome to today (`speeds: []`, caption null); pinned by the existing `scene3d-live.test.ts` cases staying green |
| App background / page hidden / unmount | pause as today (`Scene3dLiveView.tsx:128`, `scene3d-web.ts:171`); the speed is kept on the row |
| A pre-S2 renderer (a stale cached asset) | `{op:"speed"}` is unknown and dropped by the page; the run plays at normal. This is accepted: the renderer ships with the app. |
| 360 pt width | two rows by design; the e2e screenshot on the smallest simulator checks that no chip is clipped |

### Tests

Red before green on the assertion; non-vacuity by mutation (AGENTS §9).
- **`apps/mobile/test/scene3d-live.test.ts` (unit, pure):**
  - Motion scene + idle → buttons `[start]`, 3 chips, exactly one lit = the given
    speed, and the caption «al rallentatore 1/25 · 3000 giri/min reali». The V8
    fixture at 3000 rpm gives 1/25. Running → `[pause, restart]`.
  - Chip «Lento» → the caption follows (1/100). en words.
  - Not live / no reply → no chips, no caption.
  - `motionDropped` → notice, no chips.
  - A physics scene → unchanged output.
  - `motionStartRequests`: Reduce Motion + first start → `[speed slow, start]`.
    Second start → `[start]`. User already picked → never forced.
  - `motionSpeedStep`: clamps at both ends.
  - Mutations: (a) the lit chip computed from a constant «normal» → the lit-chip test
    fails; (b) drop the `{op:"speed"}` from `motionStartRequests` → the Reduce Motion
    test fails.
- **`apps/mobile/test/scene3d-row.test.ts`:** `motionDropped` is carried; the a11y
  label of the V8 contains «in movimento» and «rallentato 25 volte».
- **Web row (`apps/web/test/scene3d-render.test.ts`):** render the live chrome with a
  motion chrome as server markup.
  - Export the chrome component, or render `TranscriptTool` with a live state. It
    shows `▶ Avvia`, three `<button aria-pressed>` chips with `✓ Normale` pressed,
    and the caption.
  - Static/physics rows unchanged.
- **Journey (e2e, `61-scene3d-motion.yaml`, simulator):**
  - `SCENE61` → poster → no capsule.
  - Tap → live ready → `speed-normal` lit + `physics-start` only + `motion-caption`.
    `_shot` `61-scene3d-motion-idle`.
  - Avvia → `physics-pause` visible; shot `-running`.
  - Veloce → the caption changes (assert its text).
  - Full screen → `speed-fast` still lit (OD3) + the capsule at the bottom; shot `-full`.
  - Ricomincia → `physics-start` only.
  - Compare the light + dark shots with `crops/ma-0..3.png` by eye and record it in
    Execution: two rows, ✓ + bold + fill, the caption under the box, controls at the
    bottom in full screen.
  - The journey is single-principal per client. The daemon is involved only as
    today's scene3d row, so no cross-client journey test is required (§8, as the
    parent doc's Tests said).
- **Gate:** `bun run check`. The CSP/renderer pins stay green because there is no page
  change.
- **Live use:** one run of the V8 journey on the owner's phone, recorded in Execution.
  If the agent cannot reach it, the task stays in `execution`.

## Execution

*— claude-opus-5-5, 2026-12-12*

**Load-bearing check re-run (holds).** `rg 'op: "speed"|motionControls|motionFirstSpeed|scene3dLiveChrome' apps/`
→ `scene3dLiveChrome` only in `apps/mobile/src/scene3d-live.ts:112` and its callers
(`Scene3dBlock.tsx`, `Scene3dFullScreen.tsx`, web `Scene3dRow.tsx:29/205/456`). No
`op: "speed"`, `motionControls` or `motionFirstSpeed` in any host. The capability
was missing, as the Repro says.

**As built, in plan order:**
1. `apps/mobile/src/scene3d-row.ts`: `motionDropped` on the scene view (`r.motionDropped ?? null`).
2. `apps/mobile/src/scene3d-live.ts`:
   - `scene3dLiveChrome` takes `spec`, `speed`, `locale` and `motionDropped`, and returns
     `speeds` and `motionCaption`.
   - The motion path (`motionControls`) runs only when the spec has `motion`, or when
     motion was dropped and no physics owns the scene. Motion + physics → physics
     wins, so its buttons stay (tested).
   - New helpers: `motionStartRequests`, `motionSpeedStep` (clamps) and `motionResync`.
3. `scene3d-display.ts`: `slower`/`faster` («Più lento/Più veloce» · «Slower/Faster»).
4. `Scene3dLiveView.tsx`: a `speed` prop. It is sent on the first `physics` reply of
   each load (`motionResync`) and on every change after that. The speed effect is
   declared BEFORE the command effect, so a Reduce Motion start sends speed, then start.
5. NEW `ui/scene3d/Scene3dMotionControls.tsx`, render only, shared by the row and the
   full screen:
   - `Scene3dRunCapsule`: run buttons / hairline / chips. The chips are `-speed-<s>`,
     `accessibilityState.selected`, ✓ + bold + `palette.fill`.
   - `Scene3dMotionCaption`: `-motion-caption`.
   - `Scene3dBlock.tsx` holds `{speed, started}` and passes it to the full screen
     (`motion`/`onMotion`).
   - `Scene3dFullScreen.tsx`: the caption sits above the capsule at the bottom; the
     page is resynced on its first reply.
6. Web `Scene3dRow.tsx`:
   - `Command` now carries `reqs[]`, so a Reduce Motion start posts speed + start in
     one tick. A single-request state would have dropped the first one under
     batching.
   - `motionHandlers` is shared by the row and the overlay.
   - `LiveFrame` resyncs on its first reply.
   - Chips are `<button aria-pressed data-on>` under an `<hr class="s3-hair">`.
   - The caption is in the notice slot inline and in the overlay foot.
   - `Controls` is exported as `Scene3dControls` for the SSR test. CSS:
     `.s3-capsule[data-motion]`, `.s3-caprow`, `.s3-hair`.
7. `e2e/mock-model.ts`:
   - `SCENE61` → `SCENE_MOTION_SPEC`: the core test's V8, 3000 rpm, 1/25 at «Normale».
   - Flow `61-scene3d-motion.yaml`, registered in `e2e/run.ts` (list + `SCENE5_ID`
     session).
8. `changelog.d/scene3d-motion-phone.added.md`.

**Drift (and why):**
- **OD6 adjustable.** The `adjustable` role (`increment`/`decrement` «Più veloce/Più
  lento», value = the lit word) is on the CAPTION line, not on the chip row. On iOS an
  accessible container hides its children: the chips would lose their own focus and
  their testIDs, which flow 61 needs. The chips stay separate buttons with `selected`.
  - Consequence: in real time (caption null) there is no adjustable element. The chips
    still work.
- **Full screen has more callers than the plan listed.** `ArtifactViewerModal.tsx`
  also opens `Scene3dFullScreen`. So `motion`/`onMotion` are OPTIONAL: the full screen
  keeps its own copy, which starts at «normal»/not started when opened alone. The
  modal file is unchanged.
- **OD5 «beside the preset capsule»:** the capsules are stacked (caption, run capsule,
  presets, hint), not side by side. The V8 has no presets. Side by side would not
  fit 360 pt next to a two-row capsule.
- **Phone start:**
  - The inline block applies `motionStartRequests(...).speed` through the live view's
    speed prop. Effect order sends it first.
  - The full screen and the web post `r.requests` literally.
- `e2e/run.ts` (flow registry) was not in the plan's file list. It is required to run
  a flow.

**Tests (red → green):**
- `apps/mobile/test/scene3d-live.test.ts`, 10 new tests: idle, the chip/caption,
  English, no reply/poster/loading, dropped invalid/newer, motion+physics, a physics
  scene unchanged, `motionStartRequests`, `motionSpeedStep`/`motionResync`, the words,
  and the seed is tool-valid and ≤ 64 KiB.
  - Red with shape-only stubs: `29 pass / 7 fail`. Five new tests failed on assertions.
    Two old whole-object `toEqual`s failed on the new fields and were updated with
    `speeds: [], motionCaption: null`.
  - Green: `36 pass / 0 fail`.
- `apps/mobile/test/scene3d-row.test.ts`: `motionDropped` null/newer/invalid; the a11y
  label has «in movimento» and «rallentato 25 volte». `9 pass`.
- `apps/web/test/scene3d-render.test.ts`, 3 new tests:
  - Motion capsule SSR: ▶ Avvia, `s3-hair`, 3 `aria-pressed` buttons, `✓ Normale` pressed.
  - A physics capsule is unchanged.
  - A motion row poster has no capsule.
  - `11 pass`.
- Narrow sweep: `bun test apps/web/test/scene3d apps/mobile/test/scene3d` → `127 pass / 0 fail`.
  `e2e-flows.test.ts` → `87 pass`.
- `tsc -p apps/mobile` and `tsc -p apps/web` are clean. `biome check` on the changed
  files: no fixes left.

**Mutations (each reverted):**
- (a) Core `motion-view.ts` `lit: s === "normal"` → `(fail) … the caption follows the
  chip; English words`, 35/1.
- (b) Drop `{op:"speed"}` from `motionStartRequests` → `(fail) … motionStartRequests
  (OD4)`, 35/1.
- (c) Row `motionDropped: null` → `(fail) … motion …: the drop is carried`
  (`Expected "newer" Received null`), 8/1.
- (d) Web capsule never draws the speeds → `(fail) … idle: ▶ Avvia, a hairline, three
  aria-pressed chips`, 10/1.

**e2e (simulator, iOS 26):**
- Green: `61-scene3d-motion PASS 98 s 1 try` — `GATE PASS — 1 passed, 0 failed, 0
  known-bug, 0 quarantined (of 1; 98 s)`.
- Red (mutation: `Scene3dRunCapsule` never draws the chip row, then reverted):
  `61-scene3d-motion FAIL 80 s 1 try` — `GATE FAIL — 0 passed, 1 failed, 0 known-bug, 0
  quarantined (of 1; 80 s)`, at
  `Assertion is false: id: scene3d-mocked-.*-speed-normal, selected is visible`. A
  run on the base commit was not built: it has no `SCENE61` seed, so no poster ever
  appears.

**By eye vs `crops/ma-0..3.png`** (shots `61-scene3d-motion-{idle,full}-{light,dark}`,
`-running`):
- Two rows in one capsule with a hairline.
- The lit chip is ✓ + bold + fill (`✓ Fast`).
- The caption is grey under the box («slowed 1/6 · 3000 rpm real»).
- Full screen: the caption above the capsule at the bottom.
- Two deviations seen:
  - The inline glass is very faint on a white page. This is the existing physics
    capsule glass, unchanged.
  - iOS draws ▶ as the emoji ▶️ in full screen. The glyph is the existing physics one.

**Live use:** not reachable by the agent (owner's phone). The task stays in `execution`
until the owner runs the V8 journey on the phone.

## Review

### Review round 1

*— claude-opus-5-5, 2026-12-12* (fresh context. This is the same model that wrote the
plan, so the two may share blind spots. The executor was DeepSeek, so execution and
review come from different models.)

**Verdict: APPROVE-WITH-NITS.** No HIGH/MEDIUM finding. The task stays in `execution`
until the owner's live use on the phone (Execution says so).

**Gate (re-run here, narrow + static):**
- `bun test apps/mobile/test/scene3d-live.test.ts apps/mobile/test/scene3d-row.test.ts apps/web/test/scene3d-render.test.ts` → `56 pass / 0 fail`.
- `bun test apps/web/test` → `247 pass / 0 fail`.
- `bun run lint` → `Checked 3635 files … No fixes applied.` `bun run typecheck` → clean.
- Full `bun run test`: not run here (the orchestrator's script gate runs it).
- e2e, sim 0B43D716 (Pro Max): `61-scene3d-motion PASS 97 s 1 try` —
  `GATE PASS — 1 passed, 0 failed, 0 known-bug, 0 quarantined (of 1; 97 s)` (run 1797091853412).
- Physics regression check (the capsule markup changed for physics scenes too):
  `58-scene3d-physics PASS 73 s 1 try` — `GATE PASS — 1 passed, 0 failed, 0 known-bug, 0 quarantined (of 1; 73 s)` (run 1797092095676).
- Red e2e: no run on `main`. It has no `SCENE61` seed, so the flow cannot pass there.
  The executor's red run by mutation (chip row removed → `GATE FAIL … speed-normal,
  selected is visible`) is accepted as the red.

**Premise table:**
| Premise | Verdict |
|---|---|
| Web imports the phone's `scene3dLiveChrome` (one seam) | TRUE (`Scene3dRow.tsx:31-36`) |
| `motionControls` returns no chips with no reply or a dropped block | TRUE (`motion-view.ts:76-78`) |
| The page's `setSpeed` applies at once to a running `MotionRun`, sends no reply, and holds across a new run | TRUE (`driver.ts:574-583`, `:610`) |
| A new page starts at «normal» | TRUE (`driver.ts:574`, a module global) |
| motion + physics → the client keeps physics, `motionDropped:"invalid"`, `spec.motion` absent | TRUE (`validate.ts:758-767`) |
| Web: one live frame per scene (row OR overlay); closing the overlay remounts the row frame | TRUE (`scene3d-web.ts:84-87`), so the web `LiveFrame` needs no speed-change effect |

**Mutations (each reverted; `git diff --stat` empty after):**
- `scene3dLiveChrome` motion branch forced off → 3 fails (idle, caption, dropped). Killed.
- The web `LiveFrame` first-reply resync deleted → `247 pass / 0 fail`. **Survived** (finding 1).
- The executor's (a)–(d) and the e2e chip-row mutation are recorded in Execution; not re-run.

**Findings:**
1. (LOW, coverage) The OD3 resync is not truly tested. The property: a NEW page gets
   the row's speed on its first `physics` reply.
   - The only test is that `motionResync("fast")` returns `{op:"speed"}`
     (`apps/mobile/test/scene3d-live.test.ts`). That is a correlate, not the property.
   - Deleting the call in web `Scene3dRow.tsx:712` breaks no unit test and no e2e
     step. By reading, the same holds for the phone's `Scene3dLiveView.tsx:190` and
     `Scene3dFullScreen.tsx:210`.
   - Flow 61 asserts the HOST's lit chip, not the page's speed.
   - Failure: after a regression, the row shows «✓ Veloce» while the page runs at
     «Normale», with no error.
   - Traced by hand in all three hosts: correct today.
   - Fix later: make the page's speed observable (e.g. echo it in the `physics`
     reply; that is a page change), or add a DOM harness for `LiveFrame`.
2. (LOW) `Scene3dBlock` passes `reduceMotion === true` to the inline start but
   `reduceMotion !== false` to the full screen (`Scene3dBlock.tsx:142` vs `:403`).
   While `useReduceMotion()` is still `null`, a first ▶ in full screen forces «Lento»
   and inline does not. The window is about a frame, and the full-screen prop
   predates this task.
3. (LOW) The plan's 360 pt failure mode ("the e2e shot on the smallest simulator")
   was checked only on the 440 pt Pro Max. The widths add up (≈200 pt for the chips
   row), so clipping is unlikely, but it is not shown.

**Attacks tried:**
- Reduce Motion start ordering → holds.
  - Phone inline: the speed effect is declared before the command effect.
    `speedSynced` is already true, because ▶ only exists after a reply.
  - Web: speed and start go in one `Command{reqs}` tick.
- Full screen ↔ row hand-over → holds.
  - The full screen calls `onMotion` → the row's state → the inline
    `Scene3dLiveView` speed effect re-sends.
  - The `ArtifactViewerModal` path (no `motion`) keeps a local copy.
- WebView reload / process kill → holds. `speedSynced` is reset in
  `onLoadEnd`/`onLoad`, and the resync reads the latest speed from a ref.
- A motion + physics scene or a physics-dropped scene → the physics path, no chips
  (tested) → holds.
- A physics scene's chrome is byte-identical (`toEqual` before/after) → holds.
- §7 → nothing to red-team.
  - No protocol, persistence, broker, pod or terminal path is touched.
  - The only page message is S2's existing `{op:"speed"}`, host → page.
  - Renderer and CSP untouched: no `scene3d-viewer/` or `page.ts` in the diff.
- Privacy: no IP, user name, host name or key path in the diff.

**Journey:** one principal per client, as the plan argues. Flow 61 is the phone
journey and runs green. **Live use:** not recorded (owner's phone), so the task stays
in `execution`.

**Executor behaviour:**
- Followed the plan's order.
- Reported every drift honestly:
  - the adjustable role moved to the caption, with the iOS reason;
  - the extra `ArtifactViewerModal` caller;
  - the stacked capsules;
  - `run.ts`.
- Showed red runs and four mutations.
- The one weak spot is finding 1, and the plan itself specified that test weakly.
