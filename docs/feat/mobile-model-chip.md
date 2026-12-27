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
