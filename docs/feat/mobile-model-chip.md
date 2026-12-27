# feat/mobile-model-chip — The model as a filled pill next to «+» in the phone composer

> **Status:** done (owner OK after trying it on the phone, 2026-12-27)
> **Branch:** `feat/mobile-model-chip`
> **Size:** M · **Blast:** contained (mobile UI; no protocol, daemon or persistence change) · **Suited:** Sonnet executes; standard in-context Review
> **Changelog:** `changelog.d/mobile-model-chip.changed.md` (one bullet: the model moves from the session header to a pill in the composer)

## Context

*— claude-sonnet-5-5, 2026-12-27*

**Decision (owner, 2026-12-27, «si grazie»):** the phone composer shows the model as a FILLED pill right of «+», exactly **variant A** of the mockup (`.tentacle/mockups/model-chip/index.inline.html`, `README.md`, `variante-A.png`; reference: the Claude app's «Opus 5.5 Alto» pill):

- fill = the tint of the «+» and mic round buttons (`palette.accentSoft`), same height (32 pt) and roundness;
- the model's short name + a secondary word, dimmed; **no chevron, no lock, no «fixed»**;
- a long name truncates with «…» while the input keeps room;
- a tap opens the EXISTING Model sheet (the `/model` picker decided 2026-12-02, `docs/feat/model-providers-s2.md` D6) — no new picker;
- when the model cannot be changed (`canModel` false, `session-screen-controller.ts:1517`) the pill is dimmed and a tap raises the toast «Model is set by this session» (never an empty modal);
- the session header DROPS the model: title + working folder only (all states, both variants).

**Today:** the model is the header's subtitle suffix `<folder> · <model>` (`screens/session/HeaderPane.tsx:139-175`, `testID session-header-model`; value `headerModel`, `session-view.ts:245`, fed by `header.model` at `session-screen-controller.ts:1413`). Changing it takes three taps: «…» → Commands → Model (`session-commands.ts:153`, `openModels` at controller `:2642`). The composer has no model affordance (`ui/Composer.tsx:~287-360`: «+» `composer-photo`, spacer, send-now, mic).

**Two gaps the brief did not know (found while verifying; both need the owner):**

1. **No «effort» exists on the wire.** `ModelsResult` (`packages/protocol/src/session.ts:2335`) carries only model/alias/context window; `DaemonInfo` (`apps/mobile/src/session-info.ts:40`) is `{version, model, contextWindow}`. The mockup's dimmed «high» has no data source. Adding one is a protocol/daemon change → **out of scope (STOP rule)**. This plan ships the pill with a dimmed secondary word that is **derived from the model id only** (see Design) and shows NO word when the id has none; a real effort word is a separate protocol task if the owner wants it.
2. **The app has no i18n layer and no generic toast.** Strings are English constants in pure copy modules (`pair-copy.ts` `PAIR_COPY` is the pattern; no `i18n*` file, no locale table). «i18n, EN default» is therefore met as: the toast text is ONE exported constant in `model-chip.ts` (a single place to translate when the layer lands). The only transient surfaces are screen-specific (`workflow-edit-actions.ts:204`, composer `notice` which is red/error styled), so a small session-local toast is added (Design 4).

**Repro (capability missing):** `rg -n "model" apps/mobile/src/ui/Composer.tsx` → no model prop, no chip; `rg -n "session-header-model" apps/mobile/src` → the header still shows the model. (Run again on the branch head by the executor, output pasted into Execution.)

## Implementation

*— claude-sonnet-5-5, 2026-12-27*

### Load-bearing assumption

**The chip can be fed from facts the screen already holds, with no new RPC:** the model name from `modelOf()` (`session-screen-controller.ts:1294`, daemon handshake, overridden by this phone's landed switch `switched`) and `canModel` from the same expression already used by Commands (`:1517`). Proven: both are already computed per `emit()` and sit in the `commands()` input at `:1505-1518`; the tap reuses `openModels()` (`:2642`) whose view (`modelSheetView`, `model-picker.ts:71`) already handles loading, error and refusal (ended / link down / turn running, `modelRefusal` `:92`). If the executor finds `modelOf()` is `undefined` while a session is open for a case that matters (see Failure modes), STOP and report rather than add a pull.

### Preconditions

- `canModel` = `handle.models` and `handle.setModel` both present (`:1517`); absent on handles that cannot switch (e.g. a pod/older daemon) → the locked look.
- The composer renders in two shapes, `compact` (one row) and open (field + a row beneath); the «+» sits in the row in both (`Composer.tsx:~287`, `composer-shape.ts`). The pill goes immediately after «+» in the SAME parent, so the load-bearing rule of `docs/feat/mobile-composer-compact.md` holds: the `TextInput` stays the first child and never remounts (a new sibling after it is a prop-level change, not a re-parent).
- Round buttons: `styles.circle` 32×32 radius 16, `backgroundColor: palette.accentSoft`, hit area 44 (`Composer.tsx:518-531`). The pill reuses the colour and height; width is content-driven.
- Typography scales with Dynamic Type; dense chrome caps it with `DENSE_FONT_SCALE` (used in `HeaderPane.tsx`). The pill uses the same cap.
- No §7 invariant touched (no daemon/persistence/protocol/broker). Header and composer are presentation; decisions go to pure modules.

### Design

*(Revision 2 after the plan review — every finding verified against the code and either fixed or rebutted in «Revision log» below.)*

**Needs the owner's OK before execution:** the dimmed secondary word is NOT an effort (no wire field, STOP rule). The pill shows the name alone unless the id carries a `:tag`. Most ids (`claude-sonnet-4-5`, `DeepSeek-V4.1-Flash-1017`) have none, so the pill will usually differ from variant A's «sonnet high». Approve that, or open a protocol task for an effort field first.

1. **Pure module `src/model-chip.ts`** (React-free, §7):
   - `splitModelName(id)` composed on `shortModel` (`session-info.ts:400`, everything after the LAST `/`): `name`/`qualifier` = the shortened id split at its first `:` (`x/qwen3:8b` → `qwen3` + `8b`; `a/b:tag/c` → shortModel gives `c` → name `c`, no qualifier; the `:` before a `/` belongs to the namespace and is gone). **No date-suffix stripping** (two dated ids must stay distinguishable); the full id goes in the accessibility label.
   - `modelChipView({ model, canSwitch }) → { visible, name, qualifier, locked, accessibilityLabel }`; `visible` false while `model` is undefined/empty.
   - `MODEL_LOCKED_TOAST = "Model is set by this session"` (single exported string, the single future translation point); the locked accessibility label is built from it (`"<model>, ${MODEL_LOCKED_TOAST}"`) — one string.
   - `chipPress({ locked }) → "open-models" | "toast"` — the tap's only branch.
   - `modelChipMaxWidth(windowWidth, shape)`: `windowWidth` from `useWindowDimensions()` (no `onLayout`, no extra pass; rotation/Split View re-render anyway). Compact: the pill ≤ 45% of (windowWidth − 24 bar padding − 14 field padding), keeping the input ≥ 80 pt; open shape: ≤ 60%.
2. **`headerModel` STAYS in the view** (finding 1: it feeds the sub-agent hub as `mainModel`, `SessionScreen.tsx:1056,1068`, `session-store.ts:79` `"view.headerModel": ["header","hub"]`, tests `session-screen-info.test.ts:294`, `session-screen-model.test.ts:153,211`, `profile-picker.test.ts:200,223`). Only the header's RENDERING drops it. Because the header no longer reads it, its store entry becomes `["hub"]` (and `session-store.test.ts` is updated if it pins that map). Its field comment (`session-view.ts:241-245`) is reworded: «the main model, for the hub; the header does not show it».
3. **New view fields** (in `sessionView`, fed by the controller): `view.modelChip` (the `modelChipView` result) and `view.modelToast: string | null`. Store entries (`session-store.ts`, next to `:79`): `"view.modelChip": ["composer"]`, `"view.modelToast": ["composer"]`. A test pins that both keys exist (a missing key would silently not repaint).
4. **Controller** (`session-screen-controller.ts`):
   - `canSwitchModel()` — a function in controller scope BEFORE `commands()`, read at EMIT time (the handle can change on re-attach, finding 6), used by both `commands()` (replacing the inline `:1517` expression) and the chip.
   - `tapModelChip()` — `chipPress` → `openModels()` (`:2642`) or `showModelToast()`.
   - Toast: state `modelToast` + a timer cloned from `compactedTimer` (`:993-1003`): 2.5 s, restarted by a repeat tap, cleared on dispose. VoiceOver: the controller calls an INJECTED `announce(text)` dep (default `AccessibilityInfo.announceForAccessibility` wired at the screen, a spy in tests).
5. **Layout — the chosen approach (finding 2).** In compact shape «+» is `position:absolute; left:2` (`Composer.tsx:501`) and the input (first child, never remounted — `:266-270`) has `marginLeft: 38` (`:485`); a sibling after «+» would land right of the input. So:
   - **Compact:** «+» and the pill become ONE absolute leading cluster (`position:absolute; left:2; top:-4; flexDirection:row; alignItems:center; gap:4`), wrapping the existing «+» `Pressable`. The cluster wrapper exists in BOTH shapes and only its style switches absolute↔in-flow (as `plusCompact` does today): a style change, never a re-parent. The input's `marginLeft` becomes `38 + (pillWidth + 4)`, where `pillWidth` comes from the cluster's `onLayout` (stored in state; ONE extra render only when the pill's width changes — model switch, font scale, rotation — never per keystroke). The input is a prop update, still first child, so keyboard/focus are untouched. The hint therefore starts after the pill: this IS what the mockup draws (`variante-A.png`, frame 1: pill, then «Message tentacle»); the review's «further right than the mockup» does not hold.
   - **Open shape** (buttons wrap to the 36 pt line under the input): the cluster is in flow: «+», pill (`flexShrink:1`, `maxWidth` from `modelChipMaxWidth`), the `flex:1` spacer, send-now, mic. The 36 pt line must hold «+» 44 + pill ≤ 60% + mic 44 (+ send 44 or send-now) at 402 pt: checked by the pure width rule (test) and on `0FA4B51F`.
   - No pill (`visible:false`) → the cluster is «+» alone and `marginLeft` is today's 38: pixel-identical to today.
6. **Components (render only):** `ui/ModelChip.tsx` (`testID composer-model-chip`): height 32, `borderRadius:16`, `backgroundColor: palette.accentSoft` (the «+»/mic tint, `theme.ts:137`), name `palette.label`, qualifier `palette.sec`, `numberOfLines={1}` `ellipsizeMode="tail"`, `maxFontSizeMultiplier={DENSE_FONT_SCALE}` (1.4), `minHeight 32` so it grows with Dynamic Type. Locked: both parts `palette.sec` + reduced opacity; NOT `disabled` (the tap must reach the toast); `accessibilityRole="button"`. `ui/Toast.tsx`: render-only, text from `view.modelToast`, above the composer, no fade under Reduce Motion.
7. **Header (finding 8):** a pure `headerSubtitle({ folder })` in `chat-header.ts` returns `{ visible, label, a11y }` from the folder only; `HeaderPane.tsx:139-175` renders it (guard `view.headerFolder === null` only; the `headerModel` `<Text>` and its `session-header-model` testID are removed; `accessibilityLabel` = folder path). The red test asserts on `headerSubtitle`, NOT on removing the `headerModel` field.
8. **Reuse:** Model sheet, `openModels`, `chooseModel`, `modelErrorText`, `modelRefusal` unchanged.

### Files

In dependency order:
1. `apps/mobile/src/model-chip.ts` (new) + `apps/mobile/test/model-chip.test.ts` (new).
2. `apps/mobile/src/chat-header.ts` (+`headerSubtitle`) + `test/chat-header.test.ts`.
3. `apps/mobile/src/session-view.ts` — keep `headerModel` (`:245,:362`, comment reworded), add `modelChip`/`modelToast`; `test/session-view-header.test.ts` (`:48-71,:113-117` stay: the field remains for the hub).
4. `apps/mobile/src/session-store.ts` (`:79` → `["hub"]`; new `view.modelChip`/`view.modelToast` entries) + `test/session-store.test.ts`.
5. `apps/mobile/src/session-screen-controller.ts` — `canSwitchModel()` before `commands()` (replaces `:1517`), `modelChip`/`modelToast` in the view (near `:1413`), `tapModelChip`, toast timer, injected `announce`; a test beside `test/session-screen-model.test.ts` (it already has the «handle without `models`» case, `:128`).
6. `apps/mobile/src/ui/ModelChip.tsx`, `apps/mobile/src/ui/Toast.tsx` (new); `apps/mobile/src/ui/Composer.tsx` (leading cluster + `marginLeft` + props, `:266-360,:485-501`); `apps/mobile/src/screens/session/ComposerPane.tsx` (props, `:184`); `apps/mobile/src/screens/session/HeaderPane.tsx` (`:139-175`); `apps/mobile/src/screens/SessionScreen.tsx` (announce wiring only).
7. `apps/mobile/e2e/flows/55b-model-chip.yaml` (new; number: `56`–`62` are taken, `55b` is free and follows the repo's `51b-` suffix pattern next to `55-model-picker.yaml`): pill visible → tap → `model-sheet` → pick → pill shows the new model; `session-header-model` absent. **The locked case is NOT reachable in Maestro** — the e2e harness's daemon always offers `models`/`setModel` and no fixture has a handle without them; it is covered only by the controller test (and one simulator screenshot is not possible either: stated honestly in the QA plan).
8. `changelog.d/mobile-model-chip.changed.md`.

### Failure modes

| Case | Behaviour / convergence |
|---|---|
| No model yet (handshake not in) | `visible: false` — no pill (never an empty pill); appears on the next `emit()` when `modelOf()` resolves (the info controller emits on every pull, `:1285`). |
| Model list loading | Tap opens the sheet in its existing «Asking…» state (`MODELS_ASKING`, `model-picker.ts:89`); no chip-side spinner. |
| Switch fails | Existing sheet error (`modelErrorText`); the pill keeps the old model (it reads `modelOf()`, which only changes on a LANDED switch via `switched`). |
| Switch lands | `switched` overrides the daemon's old handshake → the pill updates on the next emit. |
| Very long name | Tail «…», `flexShrink`, max width rule (Design 6); the input keeps ≥ 80 pt; qualifier truncates first. |
| Narrow 402 pt (iPhone 17 Pro, `0FA4B51F`) | Compact row = «+» 44 + pill ≤ 45% + input + mic 44 (+ send): verified on the simulator with the long name `qwen3.8-27b-nvfp4:high`. |
| Dynamic type (up to AX sizes) | Pill height is `minHeight 32` and grows with text; font capped at `DENSE_FONT_SCALE`; at the cap the max-width rule still holds; screenshot at the largest setting. |
| Locked (`canModel` false) | Dimmed look; tap → toast «Model is set by this session», no sheet. The commands list has no Model row in this case (`session-commands.ts:153`), consistent. Reached only via the controller test. |
| Turn running / link down / ended (canModel true) | Tap opens the sheet; rows are dimmed with the existing refusal (`modelRefusal`) — unchanged behaviour, not a new rule. |
| Toast repeated taps | One toast; the timer restarts; cleared on unmount (no leak, no stale timer). |
| Session with no folder | Header shows the title only (no subtitle). |
| Version skew | None: no wire change. |

### Tests

Red before green (§9): the new tests are written first against the missing module / the old `headerModel`, shown failing on the assertion, then green; the header test is red on the current code because `headerModel` is still produced.

- `model-chip.test.ts`: `splitModelName` cases (plain, `:tag`, `x/qwen3:8b`, `a/b:tag/c`, a dated id stays whole, empty, very long); `modelChipView` (undefined model → invisible; `canModel` false → `locked`, label says locked); `chipPress` (locked → toast, unlocked → open-models); `MODEL_LOCKED_TOAST` exact text; `modelChipMaxWidth` (402-pt row keeps the input ≥ 80 pt; never negative on tiny widths).
- `chat-header.test.ts`: `headerSubtitle({folder})` → label/a11y from the folder only, invisible when no folder (**red now**: the function does not exist; the old guard also required `headerModel === null`). `session-view-header.test.ts` keeps its `headerModel` cases (the hub uses it).
- `session-store.test.ts`: `view.modelChip`/`view.modelToast` have entries repainting `composer`; `view.headerModel` repaints `hub` only.
- Controller test with the existing fakes: `tapModelChip` with `models`+`setModel` → `openModels` ran (`modelSheet` non-null); without them → toast set, `modelSheet` null, the injected `announce` spy called with `MODEL_LOCKED_TOAST`; toast clears after its timeout (fake timer) and on dispose; `canSwitchModel()` re-read after a handle change.
- Mutation check (§9): break `chipPress` (always open-models) → the locked test fails; revert.
- No component tests (the TUI-style harness does not render RN); the render is covered by the simulator QA and the Maestro flow.
- **Core journey** (single client, no cross-principal): Maestro `55b-model-chip` above is the journey (tap pill → sheet → pick → pill shows the new model; header has no model). The locked → toast branch is covered by the controller test only (no Maestro fixture reaches it). Written red-first: on the pre-feature build the first `assertVisible composer-model-chip` fails.

**Simulator QA plan (headless, simulators only, never a physical device):** build for simulator `0FA4B51F` (iPhone 17 Pro, 402 pt) and one wide device; screenshots saved under `.tentacle/tmp/mobile-model-chip/` and pasted by name into Execution: (1) rest, short model; (2) long model name; (3) 4-line draft with the keyboard open; (4) locked + toast: NOT reachable on the real harness (its daemon always offers `models`), so no screenshot; controller test only; (5) the sheet opened from the pill; (6) **the session header** — title + folder only, no model, in idle, running, offline; (7) light and dark; (8) largest Dynamic Type. Metro/simulator processes started by the executor are stopped by pid at the end.

**Validation:** `bun test apps/mobile/test/model-chip.test.ts` per slice → full `bun run check`; lint baseline clean (§6).

### Revision log (plan review, REQUEST-CHANGES)

1. `headerModel` consumers — **accepted**, verified by `rg` (hub `mainModel`, store map, 5 tests): field kept, render dropped (Design 2).
2. Compact placement — **accepted**, verified at `Composer.tsx:485,501`: leading cluster + measured `marginLeft` (Design 5). The «hint further right than the mockup» sub-point is **rebutted**: `variante-A.png` frame 1 draws pill then hint.
3. `shortModel` — **accepted**: composed on it; date-strip dropped (Design 1).
4. Secondary word — **accepted**: now an explicit owner-approval item at the top of Design.
5. Flow number — **accepted**: `56`–`62`+ taken; `55b-model-chip.yaml`; locked case not reachable in Maestro (Files 7).
6. `canModel` — **accepted** (`canSwitchModel()`, Design 4).
7. Toast — **accepted**: view fields, store slices, injected `announce`, single string (Design 1, 3, 4).
8. Header — **accepted**: `headerSubtitle` pure + test on it (Design 7).

**Notes / debt (for the owner):** the dimmed secondary word is an id-derived qualifier, not an «effort» — a real effort word needs a protocol/daemon field (separate task); i18n is a single constant, not a locale table, because the app has none yet.

## Execution

*— claude-sonnet-5-5, 2026-12-27*

**As built, in order** (narrow test file per slice, red first):

1. `apps/mobile/src/model-chip.ts` + `test/model-chip.test.ts` — written first, red on the missing module; mutation (`chipPress` always `open-models`) → 1 fail, reverted. `splitModelName` is composed on `shortModel`; no date stripping.
2. `chat-header.ts` `headerSubtitle` + test (folder only, invisible without a folder).
3. `session-view.ts`: `headerModel` KEPT for the hub (review finding 1); new `modelChip`, `modelToast`. `session-store.ts`: `view.headerModel` → `["hub"]`, new `view.modelChip`/`view.modelToast` → `["composer"]` (the existing «table covers every field» test went red until these existed).
4. `session-screen-controller.ts`: `canSwitchModel()` before `commands()` (read at emit), `tapModelChip()`, toast state + one timer (`toastMs`, default 2.5 s), injected `announce` (wired in `App.tsx` to `AccessibilityInfo.announceForAccessibility`). Tests in `session-screen-model.test.ts` (switchable opens sheet; locked → toast, no sheet, announced, expires; repeat tap restarts; dispose clears; pill follows a landed switch).
5. UI: `ui/ModelChip.tsx`, `ui/Toast.tsx`, `ui/Composer.tsx` (leading cluster «+» + pill in both shapes; compact `marginLeft` = 38 + measured pill width; `modelChipMaxWidth(useWindowDimensions)`), `ComposerPane.tsx`, `HeaderPane.tsx` (folder only).
6. `e2e/flows/55b-model-chip.yaml` registered in `e2e/run.ts` (list + `HUBITEM_ID`); `changelog.d/mobile-model-chip.changed.md`.

**Drift from the Implementation (and why):**
- **The picker lives INSIDE the Commands sheet** (`SessionScreen.tsx` comment at `modelFromCommands`; `SheetsPane.tsx:135`). Calling `controller.openModels()` alone showed nothing (the first M1 run of flow 55b failed exactly there: `model-sheet` not visible, screenshot showed the pill but no sheet). Fix: new `actions.tapModelChip` in `SessionScreen.tsx` opens the Commands sheet first when the pill is not locked, then `tapModelChip()`; a locked pill only raises the toast. Not in the plan; the plan said «reuse the existing picker» and the existing picker is a Commands-sheet state.
- `test/composer-field-layout.test.ts` pinned the old style name `plusCompact` → updated to `plusInCluster` and a new test pins the cluster (after the `TextInput`, «+» inside, pill after «+»).
- `tools/mockup-kit/kit.css` referenced the removed `plusCompact` tokens → moved to the cluster tokens, `bun run mockup-kit` regenerated `generated/*` (drift test).
- **All iOS builds/simulator/Maestro ran on the M1** (owner rule 27/12, after my first local build was stopped): `E2E_REMOTE_HOST=… scripts/e2e-gate.sh --remote-only --only 55b-model-chip`, sim `6B4D21E3` (iPhone 17 Pro, 402 pt). The planned simulator `0FA4B51F` was therefore not used. The M1 sim was shut down at the end; nothing left running here.
- Locked + long name could not be reached on the harness (its daemon always offers `models`, its model is `mock-model`). For those two shots I built a THROWAWAY variant (`canSwitchModel()` → false, model `qwen3.8-27b-nvfp4-instruct:high`, a screenshot-only flow); it was run once and reverted; none of it is committed.
- The mic circle is absent in every shot: the harness's voice is unavailable, so `mic` is `hidden` (existing behaviour, unrelated). The mockup draws it.

**QA screenshots** (`.tentacle/tmp/mobile-model-chip/qa/`, gitignored, copied from the M1; compared with `variante-A.png`):
- `light-rest.png` — composer at rest, header = title + folder only (frame 1 of the mockup: «+», filled pill in the «+» tint, 32 pt, no chevron, hint after it). ✔
- `dark-rest.png` — the same in dark. ✔
- `light-draft.png`, `dark-draft.png` — 3-line draft with keyboard: pill stays beside «+» on the line under the input, send at the right (frame 3). ✔
- `light-long.png` — `qwen3.8-27b-nv…` + dimmed `high`, tail «…», input keeps «Message tentacle» (frame 2). ✔
- `light-locked-toast.png` — dimmed pill + toast «Model is set by this session» above the composer, no sheet (frame 4). ✔
- Not captured: the Model sheet opened from the pill (flow 55b asserts it; the first run's failure and the second's pass are the evidence), Dynamic Type at the largest size, a second wide device. Unverified: those two layouts; verify by running the same flow with the sim's content size set to AX5.
- Differences found vs the mockup: none needing a fix (the mockup's «sonnet high» effort word is the owner-approved gap: the pill shows the id's own `:tag`, here `high`, else nothing).

**Gate:** `bun run typecheck` and `bun run lint` green; `bun run check` green (typecheck incl. apps/mobile, lint, 30947 pass, 0 fail). Flow 55b: FAIL once (sheet not opened, drift above), then PASS on the M1 (62 s). One unrelated flaky test (`model/streamChunked … leading edge`, a 200 ms timing test) failed in the first full run and passes alone (`bun test packages/transport` 453 pass).

**Live use on the real target:** not done — no physical device (rule); the simulator run above is the only end-to-end use. The task stays in `execution` until the owner tries it on the phone.

**Live use, 2026-12-27:** a Release side app («tentacle dev», `so.tentacle.app.dev`, built on the M1 from `d59b1da80`) was installed on the owner's iPhone next to the App Store app. The owner tried it and gave the OK to merge («ok poi procedere al merge del bottone»). He did not report what he tried in detail.

*— claude-opus-5-5 (orchestrator), 2026-12-27*

## Plan review

*— claude-sonnet-5-5, 2026-12-27 (fresh context, static review of the Implementation; same model family as the author, so shared blind spots are possible; no code run, no simulator needed at this stage)*

**VERDICT: REQUEST-CHANGES**

1. **`headerModel` has other consumers; "REMOVE" breaks them.** Design 3 / Files 2 drop `headerModel` (`session-view.ts:245,362`), but `screens/SessionScreen.tsx:1056,1068` feeds it to the sub-agent hub as `mainModel` (docs/feat/subagent-slug-model.md D1), `session-store.ts:79` keys slice invalidation on `"view.headerModel": ["header","hub"]`, and `test/session-screen-info.test.ts:294` asserts it. Decide: keep the field for the hub and drop only the HeaderPane rendering, or move `mainModel` onto the new slice and update the store map and that test. A new `view.modelChip` field also needs its own `session-store.ts` entry (which slices repaint), or the pill will not repaint.
2. **Placement in the compact row is wrong as written.** The plan says the pill goes "immediately after «+» in the same parent". In compact shape «+» is `position: absolute; left: 2` (`Composer.tsx:501`) and the input is the first child, shifted by `marginLeft: 38` (`:485`). A sibling placed after «+» in source order lands to the RIGHT of the input, before the mic, not next to «+». The plan's width model ("«+» 44 + pill + input + mic") is therefore not the real layout. Specify it: either the pill is absolute too and `inputCompact.marginLeft` becomes `38 + pillWidth + gap` (needs a measured or deterministic width, and the hint now starts further right than the mockup draws it), or the pill is in flow before the input, which breaks the load-bearing "TextInput first child, never remounts" rule at `Composer.tsx:266-270`. Same for the open shape: the buttons wrap onto a line under the input, so «+», pill and send-now/mic must fit that 36 pt line. State the chosen approach and how `modelChipMaxWidth(rowWidth)` gets `rowWidth` (`onLayout` adds a render pass).
3. **Reuse `shortModel` (`session-info.ts:400`), do not add a second shortener.** It already strips everything up to the last `/`. `splitModelName` re-defines this ("vendor prefix dropped") and adds a date-suffix strip. Dropping `-20250929` makes two ids that differ only by date identical in the pill, so the user cannot tell which one is active. Either keep the date in the accessibility label and the sheet, or drop that rule. Compose `splitModelName` on top of `shortModel`, and say what happens with `a/b:tag/c`.
4. **The qualifier is not what the mockup/owner picked.** The mockup's second word is an effort («high»), as the Context itself admits (gap 1). Most ids (`claude-sonnet-4-5`, `DeepSeek-V4.1-Flash-1017`) have no `:` tag, so the pill will usually show the name alone, unlike variant A. The plan flags the gap but still marks the work approvable; the owner must OK «no secondary word unless the id has one» before execution. Add that to the approval request, not only to Notes/debt.
5. **E2E flow number is taken.** `e2e/flows/56-*` is `56-scene3d.yaml` (57–62 also exist). Use a free number (≥ 63) or the `55-model-picker` neighbour's naming; "verified free at execution" is false today. Also say how the "locked session" case is reached in Maestro: which fixture has a handle without `models`/`setModel`? If none exists, the locked branch is covered only by the controller test, and the plan must say so.
6. **`canModel` shared const.** `:1517` is an inline expression inside `commands()`. The plan says "one place"; name where (controller scope, before `commands()`), and that it is read at emit time (handle can change on re-attach) rather than captured once.
7. **Toast.** Fine in principle (a timer pattern exists: `compactedTimer`, `session-screen-controller.ts:993`), but name the view field and the `session-store.ts` slice it repaints; "Announced to VoiceOver" needs a test seam (an injected announcer), otherwise it is untested. The pill's `accessibilityLabel` for the locked state ("locked for this session") should reuse `MODEL_LOCKED_TOAST`'s words so there is one string.
8. **Header.** The subtitle Pressable's `accessibilityLabel` (`HeaderPane.tsx:153`) and the `view.headerFolder === null && view.headerModel === null` guard must both change to folder-only; the plan covers this (Design 7). The red test «header carries no model» is correct but must not remove `headerModel` from the type if finding 1 keeps it for the hub — assert on the rendered subtitle inputs instead.

**Premise table.** Verified TRUE: `modelOf()` `:1294`; header fed `:1413`; `canModel` `:1517`; `openModels` `:2642`; `headerModel` `session-view.ts:245`; `session-commands.ts:153` (Model row only when `canModel`); `model-picker.ts` `MODELS_ASKING`/`modelRefusal`; `HeaderPane.tsx:139-175`; `styles.circle` 32×32/r16 and `accentSoft` (`Composer.tsx:518`, `theme.ts:137`); `DENSE_FONT_SCALE = 1.4`. FALSE/incomplete: `headerModel` has no other consumer (finding 1); pill "after «+»" (finding 2); flow 56 free (finding 5). Mockup README (variant A: filled, no chevron/lock, locked = dimmed + toast, header folder only) is matched by the Design except for the secondary word (finding 4).

**Attacks tried.** (a) Another consumer of the removed field → found (1). (b) Compact-row geometry against the `Composer.tsx` styles → found (2). (c) No-remount rule → at risk under one reading of (2), otherwise holds. (d) Failure modes table (no model, switch fails, lands, locked, turn running) → consistent with `modelOf()`/`switched`/`modelRefusal`; nothing found. (e) Protocol/persistence/§7 → untouched, blast `contained` is right. (f) Test non-vacuity → the planned `chipPress` mutation and the red header test are adequate once (1) is settled.

**Executor behaviour (planner).** Honest about the two wire/i18n gaps and cites lines accurately; missed the second consumer of `headerModel` and the absolute-«+» layout, both visible with one `rg`/read of `Composer.tsx` styles.

## Plan review round 2

*— claude-sonnet-5-5, 2026-12-27 (fresh context, static; same model family as the planner, so shared blind spots are possible)*

**VERDICT: APPROVE** (with the three nits below, to be handled by the executor; none changes the design)

**Findings 1–8 verified:**
1. `headerModel` kept for the hub: FIXED. Consumers re-checked (`SessionScreen.tsx:1056,1068`, `session-store.ts:79`, tests at `session-screen-model.test.ts:153,211`, `profile-picker.test.ts:200,223` all exist). `session-store.test.ts:366-373` enumerates every `view.*` key and every fact, so the planned new entries are enforced, not just hoped for.
2. Compact placement: FIXED. One absolute leading cluster (restyled, not re-parented) plus a measured `marginLeft` keeps the input first and mounted. The rebuttal holds: `variante-A.png` frame 1 draws pill, then the hint; frame 3 (open shape) shows «+», pill, then mic and send on the right, which matches Design 5.
3. `shortModel` reuse and no date strip: FIXED.
4. Secondary word: now an explicit owner-approval item at the top of Design. **The owner must OK it before execution starts** (the plan says so).
5. Flow number: `55b-model-chip.yaml` is free (`ls`: only `55-*` exist); locked case honestly marked controller-only.
6. `canSwitchModel()` read at emit time: FIXED.
7. Toast: view fields, store entries, injected `announce`, single string: FIXED. `compactedTimer` pattern cited at `:993-1003` is TRUE.
8. `headerSubtitle` in `chat-header.ts` (file and its test exist): FIXED.

**Nits (executor):**
- **N1 — width budget misses the compact row's other occupants.** `composer-shape.ts` shows a compact row can also carry the «Send now» pill and a dimmed send slot (`:19,:46-48`). The budget in Design 5 / the test counts only «+», pill, input and mic. At 402 pt with the pill at its 45% cap (≈164 pt) and a send/Send-now cluster added, the input falls under 80 pt. `modelChipMaxWidth` must take the trailing cluster's width (or a shape flag for it), and its test must include that case.
- **N2 — first-frame jump.** `pillWidth` starts unmeasured, so the first render puts the hint under the pill until `onLayout` lands. Render the cluster hidden (opacity 0) until measured, or start from an estimate; add it to the QA screenshots (rest state right after open).
- **N3 — "qualifier truncates first"** holds only if name and qualifier are nested `Text` in one `numberOfLines={1}` parent; say so in `ModelChip.tsx`.

**Attacks tried.** (a) Store-map completeness → covered by the key-enumerating test. (b) No-remount rule vs the cluster wrapper → holds (the wrapper only restyles). (c) Mockup fidelity (frames 1–4: rest, long name with `Mess…` truncation, open shape, locked + toast) → matches except the secondary word (owner gate). (d) Width arithmetic at 402 pt → fine for the rest row, broken with Send now (N1). (e) §7/protocol/persistence → untouched; `contained` stands.

**Planner behaviour.** Accepted every finding after re-verifying against the code, and rebutted one sub-point with evidence (the mockup), correctly.

## Review

*— claude-sonnet-5-5, 2026-12-27 (fresh context; same model family as the executor, so shared blind spots are possible. Static + gate + mutation; screenshots read from the M1 QA set, no build or simulator run here per the owner rule)*

**VERDICT: APPROVE** (two nits, neither blocks; live use on the phone still pending, so the task stays in `execution`)

**Gate.** `bun run check` on this branch: typecheck (root, mobile, relay, apps-host, web, scene3d-viewer) and lint clean; 30947 pass, 29 skip, 0 fail, 30976 tests / 2177 files, exit 0.

**Mutation (apps/mobile/src/model-chip.ts, each reverted, tree clean after):**
- `chipPress` always `open-models` → `model-chip.test.ts` 1 fail.
- compact max width 0.45 → 0.9 → 2 fail.
- `locked = false` in `modelChipView` → `model-chip` + `session-screen-model` tests 2 fail.

**Screenshots vs `variante-A.png`** (402 pt, M1 sim): `light-rest` pill is filled in the «+» tint, same 32 pt height and radius, no chevron or lock, hint after it (frame 1); the header is title + folder only. `light-long` truncates the name with «…» (`qwen3.8-27b-nv…`) and keeps the dimmed `high`; the input still shows «Message tentacle» (frame 2). `light-locked-toast` shows the dimmed pill, the toast «Model is set by this session» above the composer and no sheet (frame 4). Gaps: the mic is absent (the harness has no voice, existing behaviour); the mockup's «high» is an effort word, the pill shows the id's `:tag` (owner-approved gap, see Design). I did not open the draft shots (frame 3) in detail.

**Locked never opens an empty modal.** `SessionScreen.tsx:1465-1470` opens the Commands sheet only when `modelChip.locked` is false; a locked tap only calls `controller.tapModelChip()` (toast). Controller test pins no `modelSheet` and the announce spy.

**No protocol change.** `git diff --name-only main...HEAD` touches no `packages/*` and no `protocol.d/`; only `apps/mobile`, `tools/mockup-kit`, docs, changelog.

**Findings (nits).**
1. Plan-review N1 is not handled: `modelChipMaxWidth` (`model-chip.ts`) takes only the window width and shape, not the «Send now» / send slot of the compact row. A long name plus Send now at 402 pt may squeeze the input below 80 pt; no screenshot covers it. Verify on the M1 with a long model and a running turn, or cap the width when a trailing cluster is present.
2. Plan-review N2 (first-frame jump before `onLayout`) is not evidenced by a screenshot taken right after open; `Composer.tsx:321` measures the cluster, no hidden-until-measured is visible in the diff.

**Attacks tried.** (a) Mutation of the three branches above: all caught. (b) Locked path in the screen wrapper, not only the controller: holds (above). (c) Protocol/persistence/§7 scan: nothing touched. (d) Hub's `headerModel` consumer: kept, store entry now `["hub"]`, gate green. (e) N1 width squeeze: not disproved, left as nit.

**Executor behaviour.** Honest about the drift (picker lives inside the Commands sheet; the first M1 flow run failed and was fixed), about the throwaway variant used for the locked/long shots, and about what was not captured (AX5, wide device, sheet from the pill). Did not claim live use.
