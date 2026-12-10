# fix/web-autoscroll — The web chat follows the bottom

> **Status:** implementation (APPROVED)
> **Branch:** `fix/web-autoscroll`
> **Size:** S · **Blast:** contained · **Suited:** a weaker model may execute; standard in-context Review
> **Changelog:** `changelog.d/web-autoscroll.fixed.md` — `- **The web chat follows new messages.** The transcript scrolls to the bottom while the reply streams; scrolled up, it stays put and a "New messages" button jumps back.`

## Context

*— claude-sonnet-5-5, 2026-12-10*

Owner bug 10/12 11:40 (web.tentacle.so, bundle 927eeeaa): the web chat does not scroll to the bottom when messages arrive or while the model streams. Expected (phone/TUI): follow the bottom while the person is at or near it; scrolled up → do not yank, offer a jump affordance; back at the bottom → follow again.

Root cause: the web has no scroll logic at all. `rg -i "scroll|follow" apps/web/src` finds nothing outside CSS. The transcript is a plain `<main className="transcript">` (`apps/web/src/screens/Session.tsx:63`) that is the scroll container (`overflow-y: auto`, `apps/web/src/styles.css:196-198`); React re-renders rows as deltas arrive and the browser leaves `scrollTop` where it was.

**Repro:** by inspection (no behaviour to capture in a unit harness): open a session longer than the viewport, send a prompt; the reply grows below the fold. The executor adds the red test (T2) which asserts the observable on a fake scroll element.

## Implementation

*— claude-sonnet-5-5, 2026-12-10*

### Load-bearing assumption

A pure follow rule already exists and is DOM-free: `apps/mobile/src/follow.ts` (`nearBottom` :30, `scrolled` :44, `contentGrew` :90, `viewportChanged` :107, `jumped` :~, `jumpPill`, `jumpPillText`). It has no imports (file head), and the web already imports a pure module from mobile (`Session.tsx:3`, `../../../mobile/src/markdown.ts`), so reusing it is the established precedent. The web scroll container exposes the same three numbers the rule takes (`scrollTop`, `scrollHeight`, `clientHeight` ↔ offset/content/viewport).

### Preconditions

- The scroll container is `.transcript` (`styles.css:196`); the composer is its sibling (`Session.tsx:121`), so the viewport changes when the composer grows (`viewportChanged`).
- Rows update through `useSyncExternalStore` (`Session.tsx:26`), so every delta is a React render of `Session`.
- No AGENTS §7 invariant is touched: no protocol, persistence, broker or transport change. Web UI only.
- Skip the mobile *landing* machinery (`Landing*`, `settleStep`): RN-specific (virtualised FlatList). A DOM list is fully laid out, so one instant scroll suffices.

### Design

1. **Pure, new: `apps/web/src/follow-dom.ts`** (React/DOM-free, imports `../../mobile/src/follow.ts`). Holds the glue rule so it is unit-tested:
   - `type Seen = { follow: Follow; content: number; viewport: number }`.
   - `onScroll(seen, metrics)` → `Seen`: `follow = scrolled(follow, metrics, true)`. `byPerson` is always true on web: our own `scrollTop` assignment lands at the end, i.e. near bottom, which resumes following anyway.
   - `onLayout(seen, metrics)` → `{ seen, scrollTo: number | null }`: if `metrics.content !== seen.content` → `contentGrew`; else if `viewport` changed → `viewportChanged`; else no-op (so a render without growth never raises `unseen`). `scrollTo` is `endOffset` (follow.ts:~75), never `scrollHeight` guessing.
   - `onJump(seen, metrics)` → `jumped()` + scrollTo end.
   - Initial state `{ follow: initialFollow, content: 0, viewport: 0 }`: the first render's growth from 0 lands at the end (opening a session shows the latest).
2. **Component: `Session.tsx`** (render + effects only): `useRef` for `Seen`, `useState` (or `useReducer`) for the pill (`jumpPill`, `jumpPillText` from follow.ts). A `useLayoutEffect` with no deps runs after every render, reads `el.scrollTop/scrollHeight/clientHeight`, calls `onLayout`, assigns `el.scrollTop = scrollTo` (instant, no smooth: smooth scrolling trails a growing end). A `ResizeObserver` on the transcript's inner content (images, code blocks laying out after render) and on the element calls the same step. `onScroll` on `<main>` calls `onScroll`. The pill is a `<button>` shown when `jumpPill`, text `S.newMessages` ("New messages", same as mobile) or just `↓` when `unseen` is false; click → `onJump`.
3. **Layout:** wrap `<main>` in `<div className="transcript-wrap">` (`position: relative; flex: 1; min-height: 0; display: flex; flex-direction: column`), moving `flex: 1` off `.transcript` to the wrapper (the pill is `position: absolute; bottom: 12px`, centred, so it sits above the composer). Presentation only. Mind the colour-blind and minimalism rules: neutral grey, thin ↓ glyph, text label, no hue-only meaning.
4. **Strings:** `S.newMessages`, `S.jumpToLatest` (aria-label) in `apps/web/src/strings.ts`.

#### Orchestrator decisions

- Reuse mobile's `follow.ts` (recommended, **chosen**) vs. copy to web: reuse; one rule for phone and web, no drift, precedent at `Session.tsx:3`.
- Pill shape: «↓» button, with "New messages" when content arrived unseen (**chosen**, matches mobile `jumpPillText`).
- Instant scroll, not smooth (**chosen**).

### Files

1. `apps/web/src/follow-dom.ts` (new, pure)
2. `apps/web/src/strings.ts` (2 strings)
3. `apps/web/src/screens/Session.tsx` (ref/effect/pill/onScroll)
4. `apps/web/src/styles.css` (`.transcript-wrap`, `.jump-pill`)
5. `apps/web/test/follow-dom.test.ts` (new)
6. `changelog.d/web-autoscroll.fixed.md`

### Failure modes

- Reply streams while following → each render grows `scrollHeight` → scroll to end. Converges: following stays true.
- Person scrolls up mid-stream → `scrolled` sets `following=false`; later growth only sets `unseen`, no scroll; pill appears. Returns within 48 px of the bottom (by hand or pill) → following again, pill gone.
- Render with no size change (title, header tick every `now`) → `onLayout` no-op; no spurious `unseen`, no yank.
- Late layout growth (image, highlighted code) with no React render → ResizeObserver step; same rule.
- Composer grows/shrinks (viewport change) → following: re-pinned; reading: untouched, no `unseen`.
- Session switch / re-attach replaces rows → content shrinks then grows: shrink is a viewport-equal-content no-op for following (`scrollTo` end clamps to 0); growth re-pins. A reader scrolled up stays put.
- Content shorter than the viewport → `endOffset` 0, no scroll, pill hidden (`nearBottom` true).
- `ResizeObserver` absent (old browser/test): feature-checked, the layout effect alone still covers renders.

### Tests

- **T1 `follow-dom.test.ts` (pure, red on missing module, then on the rules):** (a) following + growth → `scrollTo` = content − viewport; (b) person scrolls up (offset far from end) → not following; growth → `scrollTo: null`, `unseen: true`, pill text "New messages"; (c) scrolling back within 48 px → following, `unseen` false; (d) same-size re-render does not set `unseen` nor scroll; (e) viewport shrink (composer grows) following → re-pin, reading → none; (f) first measurement from 0 lands at the end; (g) `onJump` → following + end.
- **T2 streaming growth on a fake scroll element (matches the web's no-DOM style, `session-snapshot-react.test.ts` uses fakes, no happy-dom):** a minimal `{scrollTop, scrollHeight, clientHeight}` object driven through the same `onLayout`/`onScroll` pair Session uses, simulating 20 deltas: asserts `scrollTop === scrollHeight - clientHeight` after each while following, and unchanged after the person set `scrollTop` upward. Red = shown on the pre-fix code by the absence of the module (assert the assertion, not an import error: first land a stub returning `scrollTo: null`, see it fail on the property).
- **Mutation (§9):** make `onLayout` always return `scrollTo: null` → T1a/T2 fail; make it always scroll → T1b/T2 yank assertion fails.
- Manual (unverified by the gate): drive web.tentacle.so after redeploy (orchestrator, needs owner OK).
- Gate: `bun test apps/web/test/follow-dom.test.ts` while iterating; then `bun run check`.

## Execution

*— claude-sonnet-5-5, 2026-12-10*

- **Load-bearing check holds:** `follow.ts` has no imports; `Session.tsx` already imported `mobile/src/markdown.ts`.
- **Red:** stub `onLayout`/`onJump` returning `scrollTo: null` → 8 of 9 tests fail on the property (e.g. `Expected: 700 / Received: null`; T2 `Expected: 340 / Received: 0`). Then implemented → 9 pass.
- **Built:** `apps/web/src/follow-dom.ts` (pure `onScroll/onLayout/onJump`), `Session.tsx` (refs, `useLayoutEffect` after every render, `ResizeObserver` on the element and its children, `onScroll`, pill button), `strings.ts` (`newMessages`, `jumpToLatest`), `styles.css` (`.transcript-wrap`, `.jump-pill`), `test/follow-dom.test.ts`, `changelog.d/web-autoscroll.fixed.md`.
- **Mutations (all killed):** M1 never scroll → 5 fail (a, e, f, short, T2); M2 always scroll to end on growth → 3 fail (incl. T2 `Expected 100 / Received 1140`); M3 treat a same-size render as growth → d fails. Source restored (byte-identical).
- **Drift:** no inner body wrapper (it would break `.transcript`'s flex centring/gap), so the ResizeObserver observes the element plus its current children (re-observed each render; observe is idempotent). `.transcript` also gets `min-height: 0`.
- **Not run / unverified:** `apps/web/test/strings.test.ts` fails in this worktree on a missing `@tentacle/core` module (environment, unrelated to the change). `tsc -p apps/web` shows no errors in the touched files (other errors are missing modules, e.g. `marked`). Biome clean on the 4 changed TS files. Browser behaviour (real scrolling, pill) is unverified: drive web.tentacle.so after redeploy.

## Review

*— (reviewer)*

### Review round 1

*— claude-opus-5-5, 2026-12-10*

Verdict: PASS. Diff reviewed: `git diff main...HEAD`. No §7 invariant touched, no privacy leaks. `bun test apps/web/test/follow-dom.test.ts` 9 pass; `bun run lint` clean; `bun run typecheck` clean (includes apps/web). Mutation was not re-run, because Execution reports M1-M3 killed and the tests are rule-level on the pure module.

- LOW: `onLayout` (`apps/web/src/follow-dom.ts:42`) treats any content change, including a shrink, as growth. A reader scrolled up who sees the "◌ running" row disappear at turn end can get a spurious "New messages" pill. It is harmless and clears on return to the bottom.
- LOW: the pill/scroll behaviour is unverified in a real browser (no e2e for web; the mobile gate does not apply). Needs a manual check on web.tentacle.so after redeploy.
