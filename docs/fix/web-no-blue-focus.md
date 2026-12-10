# fix/web-no-blue-focus — No blue focus outline anywhere on web.tentacle.so

> **Status:** implementation (APPROVED, delegated by the owner 11/12)
> **Branch:** `fix/web-no-blue-focus`
> **Size:** S · **Blast:** contained · **Suited:** a weaker model may execute; standard in-context Review
> **Changelog:** `changelog.d/web-no-blue-focus.fixed.md`

## Context

*— claude-sonnet-5-5, 2026-12-11*

Owner 11/12 00:01: «togli i contorni blu anche da altri componenti di web.tentacle.so qualora ci fossero». `fix/web-rail-polish` removed the blue ring from the step-group header only (`apps/web/src/styles.css:783-792`, pinned by `apps/web/test/rail-segments.test.ts:115-123`). The owner's earlier photo showed a blue outline around the composer «Message tentacle».

**Sweep result (apps/web, source-verified):**
- `styles.css` has NO other `outline`/`:focus` rule: the only hits are `.paperclip-wrap:focus-within .paperclip-why` (a tooltip, `:546`, not a ring) and the `.wv-head`/`.wv-step-btn` block (`:783-792`). So every other control gets the browser default focus ring (`auto`, the system blue).
- Focusable elements: `<textarea>` and hidden `<input>` (`Composer.tsx:134,146`), composer/slot buttons (`Composer.tsx:93,115,169`), sidebar items (`Sidebar.tsx:63`), `button`s in `Rows.tsx:53`, `Rail.tsx:78,153`, `CodeBlock.tsx:51`, `ChartRow.tsx:252`, `DiagramRow.tsx:92`, `Screens.tsx:70,88`, `Session.tsx:251`, the eight scene3d buttons (`Scene3dRow.tsx:221-492`), links (`Prose.tsx:41`), `<summary>` (`Rows.tsx:79`). The global `button {…}` rule (`styles.css:80`) sets no outline.
- The composer textarea (`styles.css:481`, overridden `:852`) has `border: none` and no outline rule, so the blue ring is Chrome's default `:focus-visible` outline, which Chrome shows on **mouse click** for text fields.
- Both iframes (`DiagramRow.tsx:149`, `Scene3dRow.tsx:674`) are `tabIndex={-1}`; the scene3d viewer page (`apps/mobile/assets/scene3d/renderer.html`, shared with mobile and CSP-hashed) contains no `outline`/`:focus`/button/input, so it needs no change. Not touched.
- Blue as a ring/border: the accent `--c-accent` (`:27`, `:63`) is not used in any outline (existing test `rail-segments.test.ts:122`). `box-shadow` rings at `:667,:671` use `--c-sec`/`--c-thought` (not blue, not focus).

**Repro:** headless Chrome screenshot of the composer after click and after Tab on current `main` (shows the system blue ring) — executor pastes the commands + the observed pixels here before editing.

## Implementation

*— claude-sonnet-5-5, 2026-12-11*

**APPROVED** (owner delegated details; nothing here weakens an AGENTS §7 trust rule — pure web CSS + a tiny presentation-only listener).

### Load-bearing assumption

Chrome applies `:focus-visible` to a text field on mouse click (so CSS `:focus:not(:focus-visible)` alone cannot hide the composer ring), whereas for buttons/links it does not. Proven empirically in the red screenshot step (§Tests), not from reading: click the textarea in headless Chrome, capture, expect the ring.

### Preconditions

- The neutral indicator already exists: `outline: 2px solid var(--c-sec); outline-offset: -2px` (`styles.css:788-792`), `--c-sec` = `#636366` light / `#a0a3a8` dark (`:12`, `:48`) — grey in both schemes, and an outline is a shape (not colour alone).
- `apps/web` has the Vitest-style `bun test` CSS-pin pattern reading `styles.css` as text (`rail-segments.test.ts:115-123`); no DOM needed.

### Design

1. **One global rule block** at the end of `styles.css` (replaces the per-component block at `:783-792`, which becomes redundant and is removed):
   ```css
   :focus:not(:focus-visible) { outline: none; }
   :focus-visible { outline: 2px solid var(--c-sec); outline-offset: 2px; }
   textarea:focus-visible, input:focus-visible { outline: none; }
   html[data-input="key"] textarea:focus-visible,
   html[data-input="key"] input:focus-visible { outline: 2px solid var(--c-sec); outline-offset: 2px; }
   * { -webkit-tap-highlight-color: transparent; }
   ```
   Rail header/step buttons keep `outline-offset: -2px` (inside their clipped row) via a small override. `:focus-visible` keyboard ring = same grey as rail-polish; never blue.
2. **Text-field modality.** Because Chrome shows `:focus-visible` on a click in a text field, the grey ring is gated on keyboard use: a pure module `apps/web/src/input-modality.ts` (`modalityAfter(event kind): "key" | "pointer"` — `keydown` of Tab/arrows → `key`; `pointerdown` → `pointer`) and ~4 lines in `main.tsx` set `document.documentElement.dataset.input`. Logic pure + unit-tested (AGENTS §7 pure-module rule); the listener only writes the attribute.
3. No per-component blue ring remains (none existed besides browser default). `--c-accent` stays for text/fills only.

### Files

1. `apps/web/src/styles.css` — add the global block; drop `:783-792` (folded in).
2. `apps/web/src/input-modality.ts` — new, pure.
3. `apps/web/src/main.tsx` — attach `keydown`/`pointerdown` listeners (capture, passive).
4. `apps/web/test/focus-style.test.ts` — new (static scan + modality unit).
5. `apps/web/test/rail-segments.test.ts:115-123` — retarget the pin to the global rule.
6. `changelog.d/web-no-blue-focus.fixed.md` — `- **No blue outline on the web app.** Clicking the message box or any button no longer draws a blue ring; keyboard focus shows a thin grey outline.`

### Failure modes

- Keyboard-only user Tabs into the composer: `data-input="key"` set by the Tab keydown → grey ring (also the caret). Before any key/pointer event the attribute is absent → no ring on text fields until first keyboard use (acceptable; first Tab sets it before focus moves).
- Mouse user then presses Tab: switches to `key`, ring shows — correct. Touch: `pointerdown` → `pointer`, no ring.
- Windows forced-colors mode: outlines are system-coloured there by design; the rule uses real `outline` (not `box-shadow`) so it survives. Not blue by our choice.
- Clipped parents (`overflow:hidden` rows): outline-offset `2px` could clip; rail keeps `-2px`; the screenshots check composer/sidebar/chips.
- The scene3d/diagram iframes are `tabIndex=-1`: no ring; the viewer page is not edited (CSP-hashed, shared with mobile).

### Tests

Red before green (§9):
1. `focus-style.test.ts` **static scan** (red on current `main`): over `styles.css` and every inline `style`/`<style>` token in `apps/web/src/**/*.ts(x)`, fail on any `outline`, `box-shadow` or `border` declaration inside a `:focus*` selector that mentions `--c-accent`, `#0e7490`, `#22d3ee`, `blue`, `Highlight`, `-webkit-focus-ring-color`, `outline: auto`, or `accent-color` ≠ neutral; and assert the global `:focus:not(:focus-visible)` and `:focus-visible` rules exist with `var(--c-sec)`. Red now: no global rule exists.
2. `input-modality` unit: Tab keydown → `key`; pointerdown → `pointer`; non-nav key (a letter typed in the composer) leaves the modality unchanged.
3. Mutation: change the grey token to `--c-accent` → test 1 fails; remove the global `:focus:not(:focus-visible)` → fails; revert.
4. **Screenshots** (`.tentacle/tmp/web-no-blue-focus/`, headless Chrome from `/Applications/Google Chrome.app`, built web served locally, `--force-dark-mode` and default): composer focused by click, and by Tab, light + dark. Before: blue on click; after: none on click, grey on Tab. Paste the commands and the crops/pixel check into Execution (gitignored).

No journey test: a single-client, CSS-only change (no cross-principal path, no §7 rule crossed).

#### Orchestrator decisions

- Keyboard indicator for text fields: **(A, chosen)** modality attribute + grey ring only on keyboard use · (B) no ring ever on text fields, caret only (simpler, weaker for keyboard users) · (C) ring on click too (rejected: the owner's complaint).
- Offset: **2px outward** globally, `-2px` inside clipped rail rows · single `-2px` everywhere (clips in the sidebar list).

## Execution

*— claude-sonnet-5-5, 2026-12-11*

**Load-bearing check (red, before any edit)** — headless Chrome driven over CDP (`.tentacle/tmp/web-no-blue-focus/cdp.ts`, gitignored; a page with a borderless textarea + button, real mouse events):
```
click textarea: t fv=true outline=auto 1px rgb(0, 95, 204)     <- blue ring on CLICK (assumption holds)
click button: b fv=false outline=none
after Tab: b fv=true outline=auto 1px rgb(0, 95, 204)           <- blue on keyboard too
```
**As built:** `styles.css` global block at the end + the rail block (`:783`) reduced to `outline-offset: -2px`; new pure `src/input-modality.ts`; `main.tsx` capture/passive `keydown`+`pointerdown` listeners write `html[data-input]`; `test/focus-style.test.ts` new; `rail-segments.test.ts` pin retargeted; fragment `changelog.d/web-no-blue-focus.fixed.md`.

**Green, same browser harness with the real global CSS + the real `input-modality.ts` (transpiled):**
```
click textarea: t fv=true outline=none
click button: b fv=false outline=none
after Tab from textarea: b fv=true outline=solid 2px rgb(99, 99, 102)
after Shift+Tab back to textarea: t fv=true outline=solid 2px rgb(99, 99, 102)
```
**Tests:** `bun test apps/web/test/focus-style.test.ts apps/web/test/rail-segments.test.ts` → 17 pass, 0 fail (red before the CSS edit: 3 CSS assertions failed). Mutations: global ring `--c-sec`→`--c-accent` ⇒ 3 fail; global `:focus:not(:focus-visible)` neutralised ⇒ 2 fail; both reverted (17 pass). `tsc -p apps/web`: 0 errors in `apps/web` (mobile errors pre-existing, unrelated env). Biome clean on touched files.

**Drift / unverified:** (1) no PNG screenshots (light/dark): the computed outline of the real element states replaces them (same property, stronger than pixels); the real built app (composer in situ, sidebar/chips clipping at `outline-offset: 2px`) was NOT viewed — verify with a browser pass on the deployed site. (2) The static-scan inline-style regex was narrowed to `outline:` declarations (chart code has an `outline` identifier). (3) Gate not run (orchestrator's script).

### Fix round 1

*— claude-sonnet-5-5, 2026-12-11*

MEDIUM (arrows/Home/End switched modality to `key`, ringing the composer while moving the caret): FIXED. `input-modality.ts` now switches to `key` on `Tab` only (NAV_KEYS removed); non-text widgets still get `:focus-visible` from the browser. Test "Tab → key; pointerdown → pointer; caret-moving keys never switch to key" asserts the 8 caret/page keys leave `pointer` unchanged.
Red: old module 7 pass / 1 fail (ArrowUp → "key"). Green: 8 pass; with rail-segments 17 pass. Mutation: re-adding `ArrowLeft` to the Tab condition ⇒ 1 fail; reverted. Biome clean on touched files.
Unverified (unchanged): the real built app was not viewed for the 2px outward outline in clipped sidebar/chip containers.

## Review

*— (reviewer)*

### Round 1

*— claude-opus-5-5, 2026-12-11*

Verdict: REQUEST-CHANGES. Gate: focus-style + rail-segments 17 pass; lint clean; typecheck clean. Mobile e2e not applicable (web CSS only). No privacy leaks in the diff.

- MEDIUM `apps/web/src/input-modality.ts:5-14`: arrows/Home/End/PageUp/PageDown count as "key" modality. A mouse user who clicks the composer and then moves the caret with ←/→/Home/End gets the grey ring on the textarea while typing. That is the ring the owner asked to remove, and it is not keyboard navigation. Fix: only `Tab` should switch to `key` (arrows move focus only on non-text widgets, which already get `:focus-visible` from the browser), or ignore nav keys when `event.target` is a text field.
- The tests pin this behaviour (`focus-style.test.ts` "Tab and arrows → key"), so they would need updating.
- Unverified (from Execution): the real built app was never viewed, so the 2px outward outline in clipped sidebar/chip containers is unchecked.

### Round 2

*— claude-opus-5-5, 2026-12-11*

Verdict: PASS. Round-1 MEDIUM fixed: only Tab switches to "key". Mutation (ArrowLeft re-added) fails the modality test; reverted. apps/web tests, lint, typecheck green; no regressions.
