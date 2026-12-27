# feat/mobile-model-chip — The model as a filled pill next to «+» in the phone composer

> **Status:** implementation (awaiting approval)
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

1. **Pure module `src/model-chip.ts`** (React-free, §7):
   - `modelChipView({ model, canModel, busy }) → { visible, name, qualifier, locked, accessibilityLabel, accessibilityHint }`.
   - `splitModelName(id)`: short name = the id up to the first `:` (e.g. `qwen3.8-27b-nvfp4:high`-style tags) — the part after the colon, if any, is the dimmed `qualifier` (e.g. `qwen3:8b` → `qwen3` + `8b`); a vendor prefix before `/` is dropped (`anthropic/sonnet` → `sonnet`); date suffix `-20250929` is dropped from the name. Unknown shape → name = whole id, no qualifier. Never invents a word.
   - `MODEL_LOCKED_TOAST = "Model is set by this session"` (exported constant; single translation point).
   - `chipPress({ locked }) → "open-models" | "toast"` — the only branch of the tap.
   - `visible` is false while `model` is `undefined` (no pill rather than a blank one; see Failure modes).
2. **Controller** (`session-screen-controller.ts`): add `modelChip` to the session view (from `modelOf()` + `canModel`) and a `tapModelChip()` action: `chipPress` → `openModels()` or raise the toast. `canModel` stays computed in ONE place (a local `const` shared by `commands()` input and the chip).
3. **View-model** (`session-view.ts`): REMOVE `headerModel` (`:245`) and its derivation; `header.model` stays only if still used by the chip/ring, else dropped. Folder stays.
4. **Toast:** a small `ui/Toast.tsx` (render-only; text from the view) shown above the composer for 2.5 s (timer owned by the controller, cleared on unmount/next press; Reduce Motion → no fade). Announced to VoiceOver (`accessibilityLiveRegion`/`AccessibilityInfo.announceForAccessibility`).
5. **Components (render only):** `ui/ModelChip.tsx` — a `Pressable` (`testID composer-model-chip`) with the pill: height 32, `borderRadius 16`, `backgroundColor: palette.accentSoft`, name in `palette.label`, qualifier in `palette.sec`, `numberOfLines={1}`, `ellipsizeMode="tail"`, `flexShrink: 1`, `maxWidth` a fraction supplied by layout (below); locked → `opacity` dim (name+qualifier both `palette.sec`), `accessibilityState={{ disabled: true }}` is NOT set (it must stay tappable for the toast) — instead the label says «Model, locked for this session». `Composer.tsx` receives `modelChip` + `onModelChip` props and places it after «+».
6. **Width rule** (pure, in `model-chip.ts`, tested): `modelChipMaxWidth(rowWidth)` = at most 45% of the row on compact, so the input keeps ≥ 80 pt and the send/mic cluster is never pushed out; on open shape the row has no input so up to 60%.
7. **Header:** `HeaderPane.tsx:139-175` keeps only the folder line; `session-header-model` removed; the subtitle Pressable stays (tap → Session info, folder only); its `accessibilityLabel` = folder path. Empty folder → no subtitle (as today when both were null).
8. **Reuse:** Model sheet, `openModels`, `chooseModel`, `modelErrorText` unchanged.

### Files

In dependency order:
1. `apps/mobile/src/model-chip.ts` (new) + `apps/mobile/test/model-chip.test.ts` (new)
2. `apps/mobile/src/session-view.ts` — drop `headerModel` (`:245`), add `modelChip` slice; `test/session-view-header.test.ts` — the `headerModel` cases (`:48-71`, `:113-117`) become «header carries no model».
3. `apps/mobile/src/session-screen-controller.ts` — shared `canModel` const (`:1517`), `modelChip` in view (near `:1413`), `tapModelChip` (next to `openModels`, `:2642`), toast state/timer; `test/` controller test beside the existing session-screen-controller tests.
4. `apps/mobile/src/ui/ModelChip.tsx`, `apps/mobile/src/ui/Toast.tsx` (new), `apps/mobile/src/ui/Composer.tsx` (props + placement after «+», `:~287`), `apps/mobile/src/screens/session/ComposerPane.tsx` (pass props, `:184`), `apps/mobile/src/screens/session/HeaderPane.tsx` (`:139-175`).
5. `apps/mobile/e2e/flows/56-model-chip.yaml` (new; number verified free at execution — the repo pattern is numbered Maestro flows, `55-model-picker.yaml` is the neighbour): chip visible → tap → `model-sheet` visible (reuses `_pair.yaml`, `_open-session.yaml`); locked session → tap → toast text, no `model-sheet`; header has no `session-header-model`.
6. `changelog.d/mobile-model-chip.changed.md`; `TODO.md` entry status.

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
| Locked (`canModel` false) | Dimmed look; tap → toast «Model is set by this session», no sheet. The commands list has no Model row in this case (`session-commands.ts:153`), consistent. |
| Turn running / link down / ended (canModel true) | Tap opens the sheet; rows are dimmed with the existing refusal (`modelRefusal`) — unchanged behaviour, not a new rule. |
| Toast repeated taps | One toast; the timer restarts; cleared on unmount (no leak, no stale timer). |
| Session with no folder | Header shows the title only (no subtitle). |
| Version skew | None: no wire change. |

### Tests

Red before green (§9): the new tests are written first against the missing module / the old `headerModel`, shown failing on the assertion, then green; the header test is red on the current code because `headerModel` is still produced.

- `model-chip.test.ts`: `splitModelName` cases (plain, `:tag`, vendor prefix, date suffix, empty, very long); `modelChipView` (undefined model → invisible; `canModel` false → `locked`, label says locked); `chipPress` (locked → toast, unlocked → open-models); `MODEL_LOCKED_TOAST` exact text; `modelChipMaxWidth` (402-pt row keeps the input ≥ 80 pt; never negative on tiny widths).
- `session-view-header.test.ts`: the view has NO `headerModel`; the folder still present (**red now**).
- Controller test with the existing fakes: `tapModelChip` with `models`+`setModel` → `openModels` ran (`modelSheet` non-null); without them → toast set, `modelSheet` null; toast clears after its timeout (fake timer) and on dispose.
- Mutation check (§9): break `chipPress` (always open-models) → the locked test fails; revert.
- No component tests (the TUI-style harness does not render RN); the render is covered by the simulator QA and the Maestro flow.
- **Core journey** (single client, no cross-principal): Maestro `56-model-chip` above is the journey (tap pill → sheet → pick → pill shows the new model; locked → toast). Written red-first: on the pre-feature build the first `assertVisible composer-model-chip` fails.

**Simulator QA plan (headless, simulators only, never a physical device):** build for simulator `0FA4B51F` (iPhone 17 Pro, 402 pt) and one wide device; screenshots saved under `.tentacle/tmp/mobile-model-chip/` and pasted by name into Execution: (1) rest, short model; (2) long model name; (3) 4-line draft with the keyboard open; (4) locked session + toast; (5) the sheet opened from the pill; (6) **the session header** — title + folder only, no model, in idle, running, offline; (7) light and dark; (8) largest Dynamic Type. Metro/simulator processes started by the executor are stopped by pid at the end.

**Validation:** `bun test apps/mobile/test/model-chip.test.ts` per slice → full `bun run check`; lint baseline clean (§6).

**Notes / debt (for the owner):** the dimmed secondary word is an id-derived qualifier, not an «effort» — a real effort word needs a protocol/daemon field (separate task); i18n is a single constant, not a locale table, because the app has none yet.
