# feat/mobile-composer-pill-open — The model pill only when the composer is open

> **Status:** implementation (revision 2, awaiting approval)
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
1. From this Mac: `GIT_SSH_COMMAND="ssh -i ~/Documents/keys/mac-m2-key" git push ssh://gmeghnag@192.168.1.8/~/tentacle feat/mobile-composer-pill-open:feat/mobile-composer-pill-open`; on the M1 `git -C ~/tentacle worktree add ~/mcpo-wt feat/mobile-composer-pill-open` (NEVER touch `~/tentacle`'s own checkout); build/run from `~/mcpo-wt` with the env of `docs/feat/m1-app-build.md` / `scripts/e2e-gate.sh` (`E2E_REMOTE_HOST`, `--remote-only`), flow `55b-model-chip` (and `bun test apps/mobile/test/e2e-flows.test.ts` here).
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

*— (not started)*

## Plan review

*— claude-sonnet-5-5, 2026-12-28 (same model family as the planner, fresh context: shared blind spots possible). Static review + arithmetic only: the branch holds the plan, no code, so no M1 build was run (nothing of the feature exists to shoot; the 390-pt-class sim on the M1 is iPhone 17e `D1ABFD2A-…`, unused). Nothing started, nothing to clean.*

**VERDICT: REQUEST-CHANGES** (small, plan-level; the design itself holds)

1. **Reducer hole: a focus during a pending blur.** `composer-focus.ts` spec has `focus → focused: true` but does not clear `blurPending`. Sequence blur(pending) → refocus (`focusKey` effect, `Composer.tsx:233-237`) → `pressOut` → the stale blur unfocuses a focused field. Spec: `focus` clears `blurPending`; add the test.
2. **Stuck `pressing`.** If the pill unmounts mid-press (`modelChip.visible` flips on a momentary empty model, `model-chip.ts` `visible: id !== ""`) `pressOut` never fires; `pressing` stays true and every later blur is deferred forever (composer stuck open). Spec: reset `pressing` on `focus`/on the pill's unmount, with a test.
3. **Deferred collapse loses its animation.** `onBlur` calls `shapeChange()` (`Composer.tsx:312`) while the shape is held; the real collapse happens at `pressOut`. Say where `animateNextLayout` fires for the deferred case.
4. **The N1 test is circular as written** («pill + occupants ≤ rowWidth» built from the function's own constants). Pin independent literals (e.g. 390, Send now+mic+slot → 108) so a wrong occupant constant fails.
5. **`rows: 1 | 2` is dead:** `Composer.tsx` already branches on `shape`. Drop it (AGENTS §7 ceremony), or name its consumer.
6. **Stale citations:** `composer-shape.ts:67-76` is `:67-76`; `Composer.tsx:300` marginLeft is `:292`, cluster `:318-350`; `~430/~410/~455` are `:488/:514/:497`; `:240-244` is `:237-242`. Fix them.
7. **Unproven premise, correctly flagged:** `onPressOut` runs before `onPress` in Pressability (deactivate, then press); safe only through React batching. Keep the M1 check as blocking, and note the likelier truth: a Pressable touch does not blur a TextInput on iOS, so the race may never occur and only the sheet's own blur matters (after `onPress`).

**Premise table** (Composer.tsx): `clusterWidth`/`chipExtra` `:257-259` TRUE; `setFocus` keyed `:242` TRUE; `onLayout` `:321` TRUE; `modelChipMaxWidth` call `:345` TRUE; `model-chip.ts:67` TRUE; row padding 24+12+2+4 = 42 TRUE (`styles.bar/field/body`); `composerShape` rule `:67` TRUE (cited lines wrong); input first child TRUE (`:283-286`); `rg showPill` empty TRUE; e2e flows pinning the pill: only `55b` (`rg composer-model-chip e2e`) TRUE; `e2e-flows.test.ts` does not mention it.

**Fidelity to variant C:** matches (`variante-C.png`: rest = `+`·placeholder·mic, no pill; «Send now» compact hides the hint; open = text, then `+`·pill·spacer·mic·↑). NOT in the mockup: open + Send now + long name (the 108 pt pill, N1) — an extrapolation. Send now ≈ 13+4+~48+20 ≈ 85 pt vs the budgeted 96: conservative by ~11 pt, to be corrected on the M1 as the plan says.

**Nits really fixed:** N2 yes by construction (nothing measured; compact `marginLeft` constant 38). N1 yes in compact (no pill) and in open (own input row + budget, gap count: cluster's internal 4 + 4 top-level gaps = 20, matches the plan's number).

**Tests that can fail:** shape/focus/budget tests are red-first-able (missing fields/functions); `composer-focus` mutation (ignore `pressing`) is sound. The e2e is red on the old build at the first `assertNotVisible` but runs only on the M1.

**Attacks tried:** (a) focus-then-refocus race → finding 1; (b) unmount mid-press → 2; (c) `focusOnMount`/`focus` prop default false, so no pill at rest by autofocus — nothing found; (d) other flows depending on a rest pill → none; (e) open row wrapping with spacer `flex:1`, basis 0 → holds; (f) locked/no-model paths → consistent with `showPill` rule.

**Executor/planner behaviour:** plan verified against code, honest about unproven items; citations were not re-checked after edits.

## Plan review round 2

*— claude-sonnet-5-5, 2026-12-28 (same model family as the planner, fresh context). Static check only: the branch still holds a plan, no code, so no M1 build/sim was run and nothing needs cleaning.*

**VERDICT: APPROVE** (two nits, not blocking)

Round-1 findings, each checked against the revised text and the code:

1. Focus during pending blur — **fixed**: `focus` clears `blurPending`; test «blur(pending) → focus → pressOut stays focused» listed.
2. Stuck `pressing` — **fixed**: `focus` resets it, and the Composer dispatches `pressOut` when `showPill` turns false; test listed.
3. Lost animation — **fixed**: `dispatchFocus` animates only when `composerFocused` changes (held blur: no; applying `pressOut`: yes); test on `shouldAnimate` listed. (`shouldAnimate` is named only in the tests; make sure the reducer module exports it.)
4. Circular budget test — **fixed**, and I re-derived the literals by hand from the real styles: 390 → 348 row; with Send now: 348−44−44−36−96−(4 top-level gaps + 4 cluster gap = 20) = **108** ✓; without: 348−124−16 = **208** ✓ (the old «≈204» was wrong, correctly fixed); 402 → 360 → **120** ✓; caption adds 26 + one 4 pt gap → **78** ✓; fontScale 1.4 → `ceil(96×1.4)` = 135 ✓.
5. `rows` — **fixed**: removed from the design and the files list.
6. Citations — **fixed**: `Composer.tsx:233-237`, `:237-242`, `:262`, `:292`, `:306-313`, `:514`, `:488` and `composer-shape.ts:56-76` all match.
7. Premise — **fixed**: the M1 check is marked blocking, the likelier truth stated.

Nits: (a) `Composer.tsx:497-507` cites the field/input styles, the wrapping `body` is `:506-513`; (b) `focus` resetting `pressing` is correct but means a focus event during a real press lets a later blur apply at once; harmless (the press still completes), mention in a test comment.

Nothing new found in the revision (no new failure mode, no contradiction with variant C or the 390/402 numbers). The M1 QA stays the executor's blocking step.

## Review

*— (not started)*
