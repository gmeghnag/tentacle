# feat/mobile-composer-pill-open — The model pill only when the composer is open

> **Status:** done (owner tried it on his iPhone, 2026-12-28)
> **Branch:** `feat/mobile-composer-pill-open`
> **Size:** S · **Blast:** contained (mobile UI only; no protocol, daemon, persistence or §7 invariant) · **Suited:** Sonnet executes, standard in-context Review
> **Changelog:** `changelog.d/mobile-composer-pill-open.changed.md`

## Context

*— claude-sonnet-5-5, 2026-12-28*

**Decision (owner, 2026-12-28, variant C of `.tentacle/mockups/composer-rows/`; follows the merged `docs/feat/mobile-model-chip.md`):**

- **Empty and not focused** → ONE row WITHOUT the model pill: `+` · placeholder «Message tentacle» · mic. The placeholder gets the room (232 pt at 390 pt in the mockup, no truncation).
- **Open** (focused, or holds a draft / an attachment / a dictation / an edit) → the two-row typing layout: text on top, below `+` · model pill · … · (Send now) · mic/send.
- The owner accepted that **at rest the model is visible nowhere** (the header dropped it in `mobile-model-chip`).
- Also fixed here, the two review nits of `mobile-model-chip`: **N1** a long model name plus «Send now» squeezes the input; **N2** first-frame jump before `onLayout`.
- Locked session (`canModel` false): the pill, when shown, is unchanged (dimmed, tap → toast).

**Today (code):** the pill sits in a leading cluster with `+` in BOTH shapes (`ui/Composer.tsx:318-350`). In compact the cluster is absolute at the row's left and the input's `marginLeft` is `38 + (clusterWidth − 44)` from `onLayout` (`Composer.tsx:257-259,292`), so the placeholder starts after the pill and is truncated (mockup «prima»: 70 pt, «Messa…»; with «Send now» the input gets 0 pt). Both nits come from that measured, shared row: N2 is the unmeasured first frame (`clusterWidth` starts 0), N1 is the compact row (and the open row's wrapping cap `modelChipMaxWidth`, `model-chip.ts:67`) not knowing about «Send now»/the mic caption.

**The shape rule already exists and is what C needs:** `composerShape` (`composer-shape.ts:67-76`) is *open iff focused OR holds something* (draft ≠ "", attachment, mic non-idle, editing). C's «open» is exactly that; no second rule is invented.

**Repro (capability missing):** `rg -n "showPill" apps/mobile/src` → nothing; `rg -n "chipExtra|setClusterWidth" apps/mobile/src/ui/Composer.tsx` → the measured compact pill is still there. The executor re-runs both on the branch head and pastes the output into Execution.

## Implementation

*— claude-sonnet-5-5, 2026-12-28*

### Load-bearing assumption

**The pill can be taken out of the compact row entirely, so the compact row needs no measurement at all** — which removes N2 by construction — and the pill's only home is the open row, where it competes with a known, enumerable set of siblings (`+`, spacer, Send now, mic caption, mic, slot), so its width can be a pure function of the window width and those flags (N1).

Proven: in compact the pill is the ONLY reason `clusterWidth` exists (`Composer.tsx:257-259`: `chipExtra = compact && chipShown ? … : 0`); without the pill the cluster is `+` alone, 44 pt, and `INPUT_LEFT = 38` (`Composer.tsx:488`) is the constant it already was before the chip. The TextInput stays the first child of the one body in both shapes (`Composer.tsx:283-322`, the load-bearing rule of `docs/feat/mobile-composer-compact.md`): the pill is a sibling inside the cluster AFTER the input, so mounting/unmounting it on a shape change is not a re-parent of the input.

### Trigger: focus OR holds (decided: the existing `composerShape` open rule), not text only

**The pill shows iff `composerShape(...).shape === "open"`.** Justification:

1. **Reachable without typing.** A text-only trigger makes the pill unreachable for a person who only wants to change the model before writing — the exact case the pill exists for. With focus, ONE tap on the field (which they already do to write) opens the row and shows the pill; a second tap on the pill opens the picker. (Today the only other route is «…» → Commands → Model, three taps.)
2. **No new rule.** Open = focused ∪ holds is the shape rule the whole composer already follows (draft, chip, dictation, edit — `composer-shape.ts:56-76`); the pill rides it, so the pill and the two-row layout can never disagree.
3. **Cost:** a person who taps the field and then taps away sees the pill appear and vanish with the shape animation (`animateNextLayout`, `Composer.tsx:262`). Acceptable: it is the same open/close the field already does.

### Pill tap vs blur (designed out, deterministic, no timer)

The risk: the pill exists only while open; if the field blurred on touch-down (keyboard dismiss, a gesture) the shape would collapse and the pill would unmount under the finger before touch-up → a lost tap. Rule, in a pure reducer (`composer-focus.ts`):

- state `{ key, focused, pressing, blurPending }` keyed by `fieldKey` (a send remounts the input and the old one never fires `onBlur`, `Composer.tsx:237-242`: the key logic moves into the reducer and is tested there);
- `focus` → `focused: true`, **`blurPending: false`, `pressing: false`** (a refocus cancels a pending blur — blur → refocus via the `focusKey` effect, `Composer.tsx:233-237` → `pressOut` must not unfocus; and a press that never reported its end cannot stay stuck, plan-review 1+2); `blur` → if `pressing`, `blurPending: true` and `focused` stays **true** (the shape holds), else `focused: false`;
- `pressIn` (the pill's `onPressIn`) → `pressing: true`; `pressOut` (its `onPressOut`: release OR cancel by dragging off) → `pressing: false`, and if `blurPending` → `focused: false`, `blurPending: false`;
- `pressOut` is idempotent. The Composer also dispatches `pressOut` from an effect when `view.showPill` turns false (the pill unmounted mid-press — e.g. `modelChip.visible` flips on a momentary empty model — never reports `onPressOut`), so `pressing` cannot stay true and defer every later blur forever;
- an event for a stale `key` resets to `{ key: fieldKey, focused: false, … }` first.

So a blur that lands during the press is applied only when the press ends. After the tap, `openModels` presents the Model sheet; whatever the sheet does to the input's focus (blur or not) is then applied normally: if the field blurs the composer collapses behind the sheet and the pill is not shown after the pick — accepted (the model is visible nowhere at rest, owner), and the next field tap brings it back. **Likelier truth (plan-review 7):** a Pressable touch does not blur a TextInput on iOS, so the race may never occur and only the sheet's own blur (after `onPress`) matters; the reducer is cheap insurance. **Blocking check on the M1, not by reading RN:** `onPressOut` and `onPress` are delivered in one synchronous Pressability transition, so the `setState` from `pressOut` unmounts the pill only after `onPress` has run. If QA shows a lost tap, switch the release to `onPress`/`onPressOut` ordering via a `pressDone` called inside the handler (same reducer, no design change).

### Layout animation for the deferred collapse

Today `onBlur`/`onFocus` call `shapeChange()` themselves (`Composer.tsx:306-313`); with a deferred blur the shape does not change at the blur. So the animation moves into one dispatch helper: `dispatchFocus(event)` computes the next state with the reducer and calls `shapeChange()` (`animateNextLayout`) only when `composerFocused` actually changes — on `focus`, on an undeferred `blur`, and on the `pressOut` that applies a deferred blur — never on a held blur (plan-review 3).

### Design

1. **`composer-shape.ts`** (pure): `ComposerShapeInput` gains `chip: boolean` (the pill has something to show: `modelChip.visible`); `ComposerShapeView` gains `showPill: boolean` (no `rows`: `Composer.tsx` already branches on `shape`, a `rows` field would have no consumer — plan-review 5) = `shape === "open" && chip`. The compact placeholder rule (D4: hidden when «Send now» is on the row) is **unchanged**. This is the «`composerLayout(state) → {rows, showPill}`» of the brief (`rows` is `shape`), kept in the module that already owns the shape (`composer-layout.ts` is the bottom padding and stays untouched).
2. **`composer-focus.ts`** (new, pure): the reducer above + `composerFocused(state, fieldKey)`.
3. **`model-chip.ts`**: `modelChipMaxWidth` is replaced by a budget that knows the row's other occupants (N1):
   `modelChipMaxWidth({ windowWidth, fontScale, sendNow, caption, micShown, slotShown })` = `max(MIN_PILL, rowWidth − occupants)` where `rowWidth = windowWidth − 42` (bar 24 + field padding 12 + border 2 + body padding 4), occupants = `+` 44, spacer gap, mic 44 (if shown), slot 36 (if shown), Send now `ceil(96 × fontScale-capped)` (if on), caption 26 (if on), `columnGap` 4 × (items − 1). `MIN_PILL = 64` (name ellipsizes, qualifier stays). Because the open row is a wrapping body (`Composer.tsx:497-507`), an item that does not fit WRAPS, so the budget is what keeps the row at two lines; with the cap the pill shrinks (tail «…») and the input — which has its own row — is never touched. Numbers: 390 pt with Send now: 348 − 44 − 44 − 36 − 96 − 20 = **108 pt** for the pill; without Send now ≈ 208 pt. The compact branch of the old function is deleted (no pill in compact).
4. **`Composer.tsx` (render only):** remove `clusterWidth`, `onLayout` on the cluster, `chipExtra` and the `marginLeft` override: the compact input is always `marginLeft: 38` (N2: nothing is measured, the first frame is final). The pill renders only when `view.showPill`; the cluster wrapper stays in both shapes (style switch only, as today). The focus flag uses the reducer; the pill gets `onPressIn`/`onPressOut` (new optional props on `ModelChip`) wired to it. The unused `compact`-pill branch of the cluster style goes.
5. **Open row** needs no new structure: the input already has its own full-width line (`inputOpen: width 100%`, `Composer.tsx:514`), so a long name can never squeeze it (N1: by construction + the cap keeps the buttons on line 2).
6. **No change** to `ModelChip.tsx` look, `chipPress`, the locked behaviour, the toast, the controller, the screen, the header, the Model sheet.

### Files

1. `apps/mobile/src/composer-shape.ts` (+`chip` input, `showPill`) · `apps/mobile/test/composer-shape.test.ts`.
2. `apps/mobile/src/composer-focus.ts` (new) · `apps/mobile/test/composer-focus.test.ts` (new).
3. `apps/mobile/src/model-chip.ts` (`modelChipMaxWidth` budget) · `apps/mobile/test/model-chip.test.ts` (replace the old `modelChipMaxWidth` cases at `:57-66`).
4. `apps/mobile/src/ui/Composer.tsx` (`:237-262` focus + measurement removed, `:292` marginLeft, `:318-350` cluster/pill, `onPressIn/Out`, doc header comment) · `apps/mobile/src/ui/ModelChip.tsx` (`onPressIn`/`onPressOut` props).
5. `apps/mobile/e2e/flows/55b-model-chip.yaml`: header comment; at rest `assertVisible composer-compact` + `assertNotVisible composer-model-chip`; `tapOn composer-input` → `composer-model-chip` visible; **tap the pill with the keyboard up** → `model-sheet` → pick → sheet closes; `tapOn composer-input` again → pill visible with the new model; then the existing 4-line draft screenshot (pill beside `+` on row 2). (`apps/mobile/test/e2e-flows.test.ts` is run to see whether it pins flow contents.)
6. `changelog.d/mobile-composer-pill-open.changed.md`.
7. `docs/feat/mobile-model-chip.md`: one line in its Review pointing to this task as the nits' resolution (doc-only).

### Failure modes

| Case | Behaviour / convergence |
|---|---|
| Focus then blur with nothing typed | Shape collapses to the one-row compact (animated), pill unmounts; no state to converge. |
| Pill tap while keyboard up; blur arrives during the press | `blurPending`, shape held until `pressOut`; `onPress` runs; then the blur is applied. Reducer test. |
| Finger drags off the pill (cancel) | `pressOut` fires → pending blur applied; no stuck `pressing` (a test: `pressIn` … `pressOut` always clears). |
| `fieldKey` changes (a send remounts the input) | Stale-key events/state reset to unfocused (existing bug class, `Composer.tsx:237-242`), now pinned by a reducer test. |
| Attachment / draft / dictation / edit present | `holds` → open → pill shown, with or without focus (it is reachable by tapping it directly). |
| Queued message + «Send now» | Compact (empty, unfocused): no pill, no hint (D4 unchanged), `+` · Send now · mic · ■. Open: row 2 = `+` · pill (cap 108 pt at 390) · Send now · mic · slot, input on its own row (**N1**). |
| Very long model name | Pill capped by the budget, tail «…», qualifier keeps its width; the input row is untouched. |
| Mic caption («0:07», 26 pt) while listening | Part of the budget (caption flag) → pill ≥ 64 pt, row stays at 2 lines. |
| Budget below `MIN_PILL` (≤ ~340 pt wide with Send now + caption; no supported iPhone) | Pill keeps 64 pt, the row may wrap to a third line: degraded, everything reachable, input never squeezed. Documented, not designed further. |
| Dynamic type | Pill font capped at `DENSE_FONT_SCALE` (1.4, unchanged); Send now's width in the budget scales with the font scale (capped at 1.4); screenshots at the largest setting. |
| 390 vs 402 pt | Budget is pure in `windowWidth`; asserted at 375/390/402/430. |
| Locked (`canModel` false) | Pill (open only) dimmed, tap → toast, no sheet: unchanged (controller test already exists). Reached only in tests (the harness daemon always offers `models`). |
| No model yet (`visible: false`) | `showPill` false: open row is `+` · … · mic, as before the chip. |
| First frame | Nothing measured: compact is final at frame 1 (**N2**); the open row's pill has a fixed cap, no `onLayout`. |
| Version skew | None: no wire change. |

### Tests

Red first (§9): written against the missing functions/fields, shown failing on the **assertion**, then green.

- `composer-shape.test.ts`: `showPill` false for compact (empty/unfocused, also with `sendNow`, also locked), true for each open cause (focus, draft incl. whitespace, attachment, mic non-idle, editing); false when `chip` is false even when open; D4 placeholder cases unchanged. **Red now:** the fields do not exist (assert `view.showPill === false` on compact → `undefined`).
- `composer-focus.test.ts`: focus/blur plain; **blur during a press is deferred** (state stays focused, applied at `pressOut`); cancel path; `pressOut` without a blur leaves focus; stale key resets; repeated blur idempotent; **blur(pending) → focus → pressOut stays focused**; **pressIn then the pill unmounts (effect's `pressOut`) → a later blur applies at once**; `shouldAnimate` true only when `composerFocused` changes (held blur: false; applying `pressOut`: true). Mutation (§9): make `blur` ignore `pressing` → the deferral test fails; revert.
- `model-chip.test.ts` budget: at 390 and 402 the open row with Send now + mic + slot fits one line, `pill + occupants ≤ rowWidth`; the no-Send-now budget is larger; caption lowers it; `fontScale` 1.4 lowers the Send now case; never below `MIN_PILL`, never negative at width 0; **N1:** independent literals, not the function's own constants: 390 pt with Send now + mic + slot → exactly **108**; 390 without Send now → **208**; 402 with Send now → **120**; 390 with Send now + caption → **78**; fontScale 1.4 at 390 with Send now → the literal computed by hand in the test (`348 − 44 − 44 − 36 − ceil(96×1.4) − 20`); width 0 → `MIN_PILL`-clamped, non-negative. A wrong occupant constant changes a literal and fails.
- e2e `55b-model-chip` is the core journey (single client): rest has no pill → tap field → pill → tap pill (keyboard up) → sheet → pick → tap field → pill with the new model. Red on the pre-feature build: the first `assertNotVisible composer-model-chip` fails.
- No RN component tests (the harness does not render RN): the render is covered by the M1 QA + Maestro.

**QA plan (the M1 only — owner rule 27/12: no iOS build, no simulator on this Mac).**
1. From this Mac: the owner's push command to a SEPARATE worktree of the M1 (`git push ssh://<m1>/~/tentacle feat/mobile-composer-pill-open:feat/mobile-composer-pill-open`); on the M1 `git -C ~/tentacle worktree add ~/mcpo-wt feat/mobile-composer-pill-open` (NEVER touch `~/tentacle`'s own checkout); build/run from `~/mcpo-wt` with the env of `docs/feat/m1-app-build.md` / `scripts/e2e-gate.sh` (`E2E_REMOTE_HOST`, `--remote-only`), flow `55b-model-chip` (and `bun test apps/mobile/test/e2e-flows.test.ts` here).
2. Sim `6B4D21E3-1212-4D08-964C-EF74CCEBA4A6` (iPhone 17 Pro, **402 pt**). 390 pt: the M1 lists no iPhone 16e/12 Pro/13/14 runtime; the closest is **iPhone 17e `D1ABFD2A-8566-4F1F-8089-57015927003F`**, which is 6.1″ → expected 390 pt; the executor confirms the width from a screenshot (pixel width ÷ 3) and says so, or says that no 390-class sim exists.
3. Screenshots (pasted by name into Execution, stored under `.tentacle/tmp/mobile-composer-pill-open/`), both widths where possible: (1) rest, short model: one row, placeholder whole, no pill (**N2**: shot taken right after the session opens); (2) rest, long model name (`qwen3.8-27b-nvfp4-vision:high`): placeholder whole; (3) field tapped, empty, keyboard up: pill on row 2; (4) **pill tapped with the keyboard up** → sheet opens (the blur-race check), pick, back; (5) running turn + queued message + Send now, rest (compact) and open with the long name (**N1**: input row intact, pill shortened); (6) 4-line draft; (7) light and dark; (8) largest Dynamic Type; (9) dictation listening (caption in the budget). The locked case is not reachable on the harness (controller test only).
4. Cleanup (owner): `git -C ~/tentacle worktree remove --force ~/mcpo-wt` and its DerivedData; `xcrun simctl shutdown` the sims started; stop the Metro/bun/maestro processes started, by pid. Never install on a physical iPhone.

**Validation:** `bun test apps/mobile/test/composer-shape.test.ts apps/mobile/test/composer-focus.test.ts apps/mobile/test/model-chip.test.ts` per slice → `bun run check` (lint baseline clean, §6).

### Notes / debt

- The pill is visible nowhere at rest: owner-accepted; revisit only if QA shows people cannot find it.
- The Send now width in the budget is an estimate (96 pt at font scale 1); the M1 screenshot (5) verifies it against the real render and the constant is corrected there if it is off.

### Revision log (plan review, REQUEST-CHANGES)

1. Focus during a pending blur — **accepted**: `focus` clears `blurPending` (+ test).
2. Stuck `pressing` — **accepted**: `focus` resets it; the Composer dispatches `pressOut` when `showPill` turns false (+ test).
3. Lost animation — **accepted**: «Layout animation for the deferred collapse» above.
4. Circular N1 test — **accepted**: independent literals (108/208/120/78). While computing them, the plan's «≈ 204 pt» without Send now was wrong (348 − 124 − 16 gaps = **208**); corrected.
5. `rows` — **accepted**: dropped.
6. Citations — **accepted**: re-checked against `Composer.tsx`/`composer-shape.ts` and fixed.
7. Unproven premise — **accepted**: the M1 check is blocking; the likelier truth is noted.

## Execution

*— claude-sonnet-5-5, 2026-12-28*

**Repro (before any edit):** `rg showPill apps/mobile/src` → nothing; `rg "chipExtra|setClusterWidth" apps/mobile/src/ui/Composer.tsx` → `:257-259` (measured compact pill). Confirmed.

**As built, in order (red first each time):**
1. `composer-shape.ts` + test: `chip` input, `showPill` (= open ∧ chip). Red: the 6 existing `toEqual` cases (now carrying `showPill: false`) and the new table failed on the missing field; green after.
2. `composer-focus.ts` + `composer-focus.test.ts` (stub first: 6 of 9 red on the assertions). Reducer as planned (deferred blur, `focus` clears `blurPending`/`pressing`, `pressOut` idempotent, stale key reset, `focusShouldAnimate`). Mutation (blur ignores `pressing`) → 2 tests red, reverted.
3. `model-chip.ts`: `modelChipMaxWidth(input)` budget with independent literals (390 + Send now → 108, 208 without, 402 → 120, caption → 78, fontScale 1.4, floor 64). Red: `NaN`.
4. `ui/Composer.tsx` / `ui/ModelChip.tsx`: no `clusterWidth`/`onLayout`/`chipExtra`, compact input always `marginLeft: 38`; pill only on `view.showPill`; `dispatchFocus` (animates only on a real focus change); `pressOut` effect when the pill unmounts; `onPressIn/Out` on the pill; budget fed from `windowWidth`, `fontScale`, Send now, caption, mic, slot.
5. `55b-model-chip.yaml` rewritten as planned; changelog fragment `mobile-composer-pill-open.changed.md`.

**Drift from the plan (all small):**
- `composer-field-layout.test.ts` pinned the old inline focus code in `Composer.tsx` (2 source-grep tests): updated to the reducer / `dispatchFocus` wiring.
- `tools/mockup-kit/generated/*` is extracted from `Composer.tsx` constants; removing the unused `PLUS_HIT`/`INPUT_LEFT` made it drift → regenerated with `bun run mockup-kit`.
- This doc's QA step 1 had the host address; the personal-details test caught it → generalised.
- The Pressability order assumption (plan «unproven premise») turned out irrelevant in practice: on the M1 the tap on the pill with the keyboard up opened the sheet (flow 55b PASS ×5, no lost tap). Whether a blur arrives during the press was not observed.

**Gate:** `bun run check` green (typecheck, lint clean, 30964 pass, 0 fail, 29 opt-in skips).

**Simulator QA (M1 only; Release build of the branch in a separate worktree, removed afterwards).** Maestro: `55b-model-chip` and `13-send-now` (with temporary screenshot steps added on the M1 only, not committed: `qa-first-frame`, `qa-sendnow-rest/open/draft`), PASS in every pass. Passes: (1) iPhone 17 Pro **402 pt**, light, model `mock-model`; (2) 402 pt, **dark**, long model `qwen3.8-27b-nvfp4-vision:high`; (3) iPhone 17e **390 pt** (screenshot 1170 px ÷ 3), light, long name; (4) 390 pt, Dynamic Type `extra-extra-extra-large`, long name. Screenshots copied to `.tentacle/tmp/mobile-composer-pill-open/qa/{light-402,dark-long-402,light-long-390,xxxl-390}/` (each: `qa-first-frame`, `model-chip-rest`, `model-chip-open`, `model-chip-draft`, `qa-sendnow-rest`, `qa-sendnow-open`, `qa-sendnow-draft`).

**Compared with `variante-C.png` / `confronto.png`:** rest (402 and 390): one row, `+` · «Message tentacle» whole, no pill — matches frames a/b. First frame right after the session opens (`qa-first-frame`): already final, no jump (N2). Field tapped, empty: text on top, `+` · pill · … · ↑ below — matches frame d. Running turn + queued message: compact row `+` · Send now · ■, no hint, no pill — matches frame c; tapped: row 1 hint, row 2 `+` · pill · Send now · ■ with the long name shortened (`qwen3.8-27b-nvf… high` at 402, `qwen3.8-27b-n… high` at 390, `qwen…` at the larger type), the input untouched (N1). Draft of 3 lines + long name: pill whole beside `+`, ↑ right. Dark matches light. **Nothing needed fixing.**

**Not covered (stated honestly):**
- **Locked + toast:** not reachable on the harness (its daemon always offers `models`); covered by the existing controller test only, as in `mobile-model-chip`. No screenshot.
- **Mic button:** the simulator has no dictation, so `mic` is `hidden` and no frame shows the mic; therefore the pill budget was checked on screen only for the no-mic row (402: 167 pt pill = 360 − 44 − 96 − 36 − 16, as the formula says), and the with-mic numbers (108 / 120) rest on the unit literals. Verify on the owner's phone with a long name + Send now.
- «Send now» is ≈ 90 pt on screen vs 96 budgeted (conservative, fine).
- Dynamic Type at the accessibility sizes: the harness fails in the pairing screen at `accessibility-extra-extra-extra-large` before the composer (not this change); `extra-extra-extra-large` (the highest non-AX) passes.
- Dictation caption row and 430 pt width: unit literals only.
- A blur during the pill press was not observed (the reducer is insurance, covered by unit tests).
- Live use on the owner's phone: done 2026-12-28. Side app «tentacle dev» build 2 (from `34f9e6b39`) on the owner's iPhone 12 Pro; the owner tried it and said «provato, mi piace» (details of what he tried not reported). *— claude-opus-5-5 (orchestrator)*

**Review nits pinned:** `composer-field-layout.test.ts` now greps the pill's `onPressIn`/`onPressOut` wiring and the `modelChipMaxWidth({ windowWidth, fontScale, sendNow, caption, micShown, slotShown })` call in `Composer.tsx`; each shown red by removing the wiring (1 fail), green after reverting (31 pass).

**Cleanup:** on the M1 the separate worktree and its DerivedData were removed, its pushed branch ref deleted, both simulators shut down (appearance/size reset), no harness process left; `~/tentacle` untouched (its own uncommitted change is still there). Nothing started on this Mac.

## Review

*— claude-sonnet-5-5, 2026-12-28 (fresh context, same model family as the executor: shared blind spots possible)*

**VERDICT: APPROVE** (two test-coverage nits, below; no code change required).

**Gate.** `bun run check` green: typecheck + lint clean, **30964 pass, 0 fail, 29 skip** (the opt-in skips). The four task test files alone: 71 pass.

**Mutation non-vacuity** (each applied, test run, reverted; tree clean afterwards):

| Mutation | Result |
|---|---|
| `showPill` ignores `chip` on the open shape | 3 fail |
| compact row shows the pill | 2 fail |
| `SEND_NOW_W` 96 → 90 | 4 fail |
| `GAP` 4 → 5 | 4 fail |
| `blur` ignores `pressing` | 2 fail |
| `focus` keeps `blurPending`/`pressing` | 2 fail |
| `onPressOut` removed from `Composer.tsx` | **0 fail (survives)** |
| `modelChipMaxWidth(...)` unwired (fixed 200) in `Composer.tsx` | **0 fail (survives)** |

**Nits (test gaps, not behaviour; code is correct today).**
1. `ui/Composer.tsx` `onPressOut={() => dispatchFocus("pressOut")}` is not pinned: the source-grep in `composer-field-layout.test.ts` covers `onFocus`/`onBlur`/`dispatchFocus`, not the pill's press wiring. Without it `pressing` stays true after a tap and a later blur is held until the pill unmounts. Add one `toContain` for `onPressIn`/`onPressOut`.
2. The budget call in `Composer.tsx` (`modelChipMaxWidth({ windowWidth, fontScale, sendNow, caption, micShown, slotShown })`) is not pinned: unwiring it passes every test. Add a source-grep for the call.

**Attacks tried.**
1. *Pill tap vs blur race* — reducer reviewed: `focus` clears `pending`/`pressing`, `pressOut` idempotent, stale key resets, effect ends a press when the pill unmounts; stale-closure in `dispatchFocus` is harmless (pressIn/pressOut/blur are separate renders). Nothing found.
2. *N2 first-frame jump* — `onLayout`/`clusterWidth`/`chipExtra` are gone from the source; `qa-first-frame` at 390 and 402 is identical to the rest frame. Holds.
3. *Protocol/wire* — `git diff main...HEAD` touches only `apps/mobile`, `tools/mockup-kit/generated`, `changelog.d`, `docs`; no `packages/`, no `protocol.d/`. No protocol change.
4. *Locked state* — `chipPress` and `ModelChip` look are unchanged; locked → toast, never the sheet (existing controller test, in the green gate). The harness cannot reach it, so no screenshot (as stated in Execution).
5. *Budget with the mic* — the simulator has no mic, so the 108/120 pt (with-mic) budget is verified only by unit literals, not on screen. Not verified; needs the owner's phone.

**Screenshots vs variant C** (viewed the 390 light set in full, 390 xxxl send-now-open, 402 dark rest; 390 width confirmed: 1170 px ÷ 3):
- At rest: one row, `+` · «Message tentacle» whole, no pill — matches C a/b (402 dark too). The mic is absent on the simulator, so the right edge differs from C by that only.
- First frame: already final, no jump.
- Focused, empty: text on top, `+` · pill · ↑ below — matches C d.
- Long name + Send now, rest: `+` · Send now · ■, no hint — matches C c. Open: hint on row 1, row 2 `+` · `qwen3.8-27b-n… high` · Send now · ■; the input is never squeezed. xxxl: `qwen… high`, still one line, input intact.
- Draft of 3 lines + long name: pill whole beside `+`, ↑ right.

**Maestro.** I did **not** re-run `55b-model-chip` on the M1 (a Release iOS build there was not worth the cost for a review that found the code and screenshots consistent); the evidence is Execution's record (PASS ×5, pill tap with the keyboard up opens the sheet), the flow file diff (it asserts exactly that) and `e2e-flows.test.ts` green in the gate. Say-so rather than assume: if a fresh run is wanted, it is one `--remote-only` pass. No 390-pt run of my own either; the executor's iPhone 17e shots are the 390 evidence. I started no sim/Metro/M1 process and left nothing to clean there.

**What holds.** The pill is out of the compact row, so nothing is measured; the budget is a pure function with independent literals; the shape rule is the existing `composerShape`; the deferred blur is pure and tested; docs carry no host details.

**Executor behaviour.** Followed red-first and recorded its drift and its uncovered cases honestly (no mic on the sim, locked case, AX Dynamic Type); the only miss is the two unpinned wirings above. Live use on the owner's phone is still pending, so the task stays in `execution`.
