# feat/scene3d-phone-live — the 3D scene live in the phone chat (tap to rotate)

> **Status:** implementation (APPROVED — owner delegated the details, 2026-12-10)
> **Branch:** `feat/scene3d-phone-live`
> Type: feat · Size: M · Blast: cross-module · Suited: a strong model executes (simulator e2e + gesture probe); fresh-context Review recommended (device-facing gesture behaviour)
> **Changelog:** `changelog.d/scene3d-phone-live.added.md` — a scene in the chat comes alive with a tap: drag to rotate, pinch to zoom, presets switch in place.

## Context

*— claude-opus-5-5, 2026-12-10*

Slice **S2b** of `docs/eval/scene3d.md` (D6: «S2a (full screen + variants,
inline poster) / S2b (inline live)»). S2a (`feat/scene3d-phone-viewer`, merged
`611c3890`) ships the generated three.js page, the hidden poster renderer, the
poster cache, Row A (poster + chips) and Full screen A. Today a tap on a scene
row, or on one of its chips, opens the FULL SCREEN; nothing in the chat itself
can be rotated.

Decided upstream and binding here:

- **Inline, not a page** (owner 2026-12-08): «non come pagina a parte ma proprio
  nella chat» — full screen is only an option from the inline view.
- **Q1** tap-to-activate (no scroll conflict) · **Q2** exclusive presets (owner
  2026-12-09).
- **D3**: the inline view is activated by a tap; then drag rotates, pinch zooms;
  scrolling the row away or a tap outside deactivates; **one live view at a
  time**, every other scene row shows its cached poster.
- **D7 strings**: inactive «tocca per ruotare», active «trascina per ruotare ·
  pizzica per lo zoom»; «Schermo intero», «Reimposta vista»; failure «Non riesco a
  mostrare questa scena».
- **Mockup chosen: Active A** (`.tentacle/mockups/scene3d/attiva.inline.html`,
  `png/attiva-*.png`): SAME size as the poster (no jump in the list), a hairline
  frame (presence, not colour), the hint pill «Drag to rotate · pinch to zoom»
  with a hand glyph, ↺ top-left only after a rotation, ⤢ top-right, the lit chip
  filled + ✓ + bold (colour-blind rule: never hue alone). «Si chiude scorrendo
  via o toccando fuori. Una sola vista viva alla volta.»
- S2a left one item for this slice (its Execution, «Seen in the dark full-screen
  shot»): an open viewer keeps its old scene background when the theme flips.

**Repro (capability missing)** — 2026-12-10, this branch at `611c3890`:

```
$ rg -c 'WebView|scrollEnabled|"moved"' apps/mobile/src/ui/scene3d/Scene3dBlock.tsx
Found 0 total occurrences across 0 files.
$ rg -n 'ready|moved' packages/core/src/scene3d/page.ts
50:  | { t: "ready"; id: string }
```

The row has no live view (poster `Image` only, `Scene3dBlock.tsx:91-93`), a tap
on it or a chip opens the full screen (`Scene3dBlock.tsx:84,134`), and the page
cannot tell its host that the user rotated (no reply but `poster`/`ready`/`failed`).

## Implementation

*— claude-opus-5-5, 2026-12-10*

### Load-bearing assumption

**While a scene is live inline, a one-finger vertical drag on it rotates the
scene and does NOT scroll the transcript; once it is back to a poster, the same
drag scrolls the transcript.** It cannot be proved by reading code (it is
UIKit + WebKit gesture arbitration between the WKWebView and the `FlatList`'s
`UIScrollView`), so **Execution step 0 proves it on the simulator** with the
e2e flow below, before anything else is polished.

What the code gives us towards it: the page's canvas is `touch-action:none`
(`packages/core/src/scene3d/page.ts:77`) and owns the orbit gestures
(`OrbitControls` on the canvas, `packages/core/scene3d-viewer/driver.ts:405`);
the full-screen WebView already runs with `scrollEnabled={false}`
`bounces={false}` (`Scene3dFullScreen.tsx:117-118`); the transcript is ONE
`FlatList` (`apps/mobile/src/screens/SessionScreen.tsx:2101`) whose
`scrollEnabled` we control. What it does NOT give: whether WebKit's
`touch-action:none` stops the *ancestor* scroll view's pan. Hence two
mechanisms, decided by one experiment (Design §3, OD1):

- **L0** — rely on WebKit: the list stays scrollable while a view is live.
- **L1** — deterministic by construction: while a view is live the list is
  `scrollEnabled={false}` (a disabled `UIScrollView` pan cannot scroll), and any
  touch outside the live block deactivates it.

The observable that decides it (no position APIs in Maestro): the transcript
shows `jump-latest` exactly when a PERSON's drag moved it off the end
(`follow.ts:42-48`, `jumpPill` `follow.ts:548-550`, rendered at
`SessionScreen.tsx:2211-2213`; threshold `NEAR_BOTTOM_PT = 48`, `follow.ts:12`).
So: list at its end, scene live, swipe DOWN on it → `jump-latest` must stay
absent and ↺ must appear (the page saw a rotation); deactivate, same swipe →
`jump-latest` appears (positive control: the swipe does scroll a poster).

Second, smaller assumption the "tap outside" rule stands on: a touch that
starts on the WebView fires React Native `onTouchStart` on its ancestors, target
first, then the block wrapper, then the screen root (React's bubbling order),
with the SAME `nativeEvent` (`timestamp` + `identifier`). Proved by the same flow:
a drag inside must leave the view live (`-live` still present).

### Preconditions

- **The page is reused unchanged in shape.** `show` sizes the camera and canvas
  to the WebView's own window (`driver.ts:378,388`), so a 4:3 inline WebView
  needs nothing new; `variant`/`reset` ops exist (`page.ts:44-45`,
  `driver.ts:444-458`); a variant switch is a cut (OD6 of S2a). One `shown` per
  page (`driver.ts:434`) and `poster` is refused only on the page that shows
  (`driver.ts:345`) — the inline view is its own WebView, the hidden renderer
  keeps making posters.
- **Requests are data**: `scene3dRequestScript` = a `JSON.stringify` literal
  (`page.ts:58-60`); the page re-validates the scene (`driver.ts:84-95`). Replies
  count only through `parseScene3dMessage(raw, pending)` with exact keys
  (`scene3d-bridge.ts:62,77-85,102`).
- **Viewer props**: `scene3dViewerProps(page)` = `htmlViewerProps({ network:
  false, scripts: true })` (`scene3d-display.ts:16-18`); page loaded once by
  `loadScene3dPage()` (`scene3d-render-expo.ts:37-49`). The full screen is the
  wiring precedent: `webViewParts`/`navigationPredicate`, `onLoadEnd` → `show`,
  `onContentProcessDidTerminate`/`onError` → failed (`Scene3dFullScreen.tsx:85-124`).
- **Status machine to reuse**: `scene3dFullStatus` + `SCENE3D_FULL_TIMEOUT_MS`
  (`scene3d-display.ts:72-88`) — loading → ready | failed, timeout ⇒ failed.
- **Words exist**: `hint`, `reset`, `fullScreen`, `failed` (`scene3d-display.ts:20-52`);
  only the inactive pill changes («Tocca per esplorare» → D7's «Tocca per
  ruotare», S2a OD4 reserved it for this slice).
- **Row state**: the selected preset lives in `Scene3dRowView`
  (`TranscriptRow.tsx:811`), passed down as `onSelect` (`:842`); the row's poster
  key follows it (`Scene3dBlock.tsx:52-56`). The block's id is
  `scene3d-<callId>` (`TranscriptRow.tsx:841`), unique per session.
- **VoiceOver keeps S2a**: the row's `activate` action opens the full screen
  (`scene3d-display.ts:98`) — a screen-reader user cannot drag-rotate, so the
  live view is a sighted-touch affordance; preset actions stay «Apri: …».
- **Wiring pins** to extend, not bypass: the WebView-importer list
  (`artifact-viewers-wiring.test.ts`) and the `onMessage` list
  (`diagram-wiring.test.ts`) name every scene3d WebView (S2a Execution, «Pins of
  shipped behaviour updated»).
- **No §7 rule is touched**: no protocol, persistence, pod→laptop effect or ask;
  model input stays data, re-validated by the page, drawn under the offline CSP.
  Live state is in memory only.

### Design

**1. The page: one new reply, `moved`** (Active A's «↺ appears as soon as you
rotate»). `page.ts`: `Scene3dReply` gains `{ t: "moved"; id: string }`.
`driver.ts` `show`: `controls.addEventListener("start", () => post({ t: "moved",
id }))` (once per gesture, never per frame). Regenerate
`apps/mobile/assets/scene3d/renderer.html` with `scripts/gen-scene3d-renderer.ts`
(the staleness test demands it). `scene3d-bridge.ts`: accept `moved` with exactly
`["t","id"]` and a pending id. Nothing else in the page changes; the new build
stamp re-renders cached posters once (`scene3d-cache` key carries the stamp —
expected, harmless).

**2. Pure: `apps/mobile/src/scene3d-live.ts`** (React-free, AGENTS §7):

- State `{ active: string | null; inside: string | null }` (`inside` = the touch
  stamp `${timestamp}:${identifier}` last seen inside the active block).
- `liveReduce(state, event)` with events:
  `activate{id}` (tap on an inactive poster or chip → `active = id`; the
  previous one is thereby returned to its poster) ·
  `touchBlock{id, stamp}` (block wrapper `onTouchStart`; recorded only when `id
  === active`) ·
  `touchScreen{stamp}` (screen-root `onTouchStart`, after bubbling: `active`
  kept iff `stamp === inside`, else `null`; `inside` cleared) ·
  `scrollBegin` (list `onScrollBeginDrag` → `null`: «scorrendo via») ·
  `release{id}` (full screen opened from it, live failure, row unmount → `null`
  iff it is the active one) · `reset` (screen unmount).
- `SCENE3D_LOCK_LIST: boolean` (set by step 0, OD1) and
  `listScrollEnabled(state) = !(SCENE3D_LOCK_LIST && state.active !== null)`.
- `scene3dLiveChrome({ live, status, moved, failedLast })` → what the box shows:
  `{ webView: boolean, webViewOpacity: 0 | 1, poster: boolean, frame: boolean,
  pill: "tap" | "drag" | "failed", reset: boolean }` — the poster stays under an
  opacity-0 WebView until `ready` (no blank flash, no jump), ↺ only when `moved`,
  pill «failed» after a live failure until the next tap.
- `createScene3dLive()` → `{ state, dispatch, subscribe }`; ONE app instance
  `scene3dLive` (exported beside `scene3dRenderService` in `scene3d-render-expo.ts`,
  or from `scene3d-live.ts` itself — it has no native import).

**3. The phone (components render only).**

- `ui/scene3d/Scene3dLiveView.tsx` (new): the inline WebView, the full screen's
  wiring at the box's size (`webViewParts`, `navigationPredicate`, `onLoadEnd` →
  `show{id, scene, variant, background}`, replies via `parseScene3dMessage` →
  `ready` / `failed` / `moved`, `onContentProcessDidTerminate`/`onError` →
  failed, timeout via `scene3dFullStatus`), `scrollEnabled={false}`
  `bounces={false}`, hidden from accessibility. Props `variant` (a change →
  `{op:"variant"}`), `resetTick` (↺ → `{op:"reset"}`), `key={view.background}` so
  a theme flip remounts it with the new background (OD5).
- `Scene3dBlock.tsx`: subscribes to `scene3dLive` (`useSyncExternalStore`,
  `live = state.active === <callId>`). Wrapper `View onTouchStart` →
  `touchBlock`. Inactive: unchanged poster + pill «Tocca per ruotare»; tap on the
  poster → `activate`; tap on a chip → `onSelect(variant)` + `activate` (OD2); ⤢
  → full screen as today. Live: the `Pressable` is `disabled`, the box shows
  `Scene3dLiveView` over the poster, the hairline frame, pill «Trascina per
  ruotare · pizzica per lo zoom», ↺ after `moved` (→ reset, ↺ hidden), ⤢ →
  `release` + full screen on the selected preset; a chip → `onSelect(variant)`
  (the live page gets `{op:"variant"}`, the poster key follows for later).
  Failure / timeout → `release` + `failedLast` (pill «Non riesco a mostrare
  questa scena», the poster stays). Unmount → `release`. testIDs: box
  `scene3d-<id>-live` while live and `-live-ready` once `ready` (the S2a
  state-in-the-id rule, `Scene3dBlock.tsx:66-69`), ↺ `-live-reset`, pill
  `-hint`.
- `SessionScreen.tsx`: root `View` (`:2065-2069`) `onTouchStart` → `touchScreen`;
  `FlatList` (`:2101`) `scrollEnabled={listScrollEnabled(live)}` and its existing
  `onScrollBeginDrag` (`:2136`) also dispatches `scrollBegin`; a `useEffect`
  cleanup dispatches `reset`.
- `Scene3dFullScreen.tsx`: `key={view.background}` on its WebView (the S2a
  leftover, one line).
- WebGL contexts: at most the hidden renderer + ONE live view (inline OR full
  screen — opening the full screen releases the inline one).

#### Orchestrator decisions

- **OD1 Scroll guard** — recommended: **step 0 decides between L0 and L1 by the
  e2e**, L1 by default. Run flow 57 with `SCENE3D_LOCK_LIST = false` twice: if
  both runs keep `jump-latest` absent during the live drag AND show ↺, WebKit
  already blocks the ancestor pan → ship **L0** (`false`: the list scrolls while
  live, the first scroll both scrolls and deactivates — the mockup's «si chiude
  scorrendo via»). Otherwise ship **L1** (`true`), and that failing run is the
  red of the guard. L1's cost, stated: while live, a swipe outside first
  deactivates and does not scroll (the next one does). Record the outcome and
  the run ids in Execution; the owner judges the feel on device. Alternative
  rejected: a JS responder overlay forwarding drags to the page (laggy, a
  second gesture path, pinch in JS). **Chosen.**
- **OD2 A chip on an inactive row** — recommended: activates the live view on
  that preset (inline, per the owner's «proprio nella chat»); full screen stays
  on ⤢. Alternative: keep S2a's chip → full screen (OD2 of S2a existed only
  because there was no live view). **Chosen** — flow 56 is updated to reach the
  full screen through ⤢.
- **OD3 Back from full screen** — recommended: the row returns as a poster
  (inactive) with the preset lit, as in S2a. **Chosen.**
- **OD4 Rotation on deactivate** — the orbit is dropped; the poster is the
  preset's fitted view. **Chosen.**
- **OD5 Theme flip** — remount the live and full-screen WebViews on a new
  background (`key`), camera back to fitted; no new page op. **Chosen.**
- **OD6 New visual state** — only the inline live FAILURE is «nuovo» against
  Active A (loading needs none: the poster stays under the opacity-0 WebView).
  The executor draws it per `docs/MOCKUP-BRIEF.md` into
  `.tentacle/mockups/scene3d/attiva-errore.inline.html` with ≥ 2 variants (A:
  the pill reads «Non riesco a mostrare questa scena» on the poster; B: a note
  line under the chips), recommended A marked, builds A. **Chosen.**
- **OD7 VoiceOver** — unchanged from S2a (activate = full screen). **Chosen.**
- None weakens an AGENTS §7 rule. No Owner questions.

### Files

Dependency order:

1. `packages/core/src/scene3d/page.ts` (edit: `moved` reply).
2. `packages/core/scene3d-viewer/driver.ts` (edit: `start` → `moved`);
   regenerate `apps/mobile/assets/scene3d/renderer.html`.
3. `apps/mobile/src/scene3d-bridge.ts` (edit: accept `moved`).
4. `apps/mobile/src/scene3d-live.ts` (new); `apps/mobile/src/scene3d-display.ts`
   (edit: `explore` → «Tocca per ruotare» / «Tap to rotate», key renamed `tap`).
5. `apps/mobile/src/ui/scene3d/Scene3dLiveView.tsx` (new),
   `ui/scene3d/Scene3dBlock.tsx` (edit), `ui/scene3d/Scene3dFullScreen.tsx`
   (edit: `key`), `screens/SessionScreen.tsx` (edit: three props + cleanup).
6. e2e: `apps/mobile/e2e/flows/57-scene3d-live.yaml` (new),
   `e2e/flows/56-scene3d.yaml` (edit: full screen via `-expand`, then the
   full-screen chip «Sera»), `e2e/run.ts` (edit: flow list + `"57-scene3d-live":
   "SCENE2_ID"` beside `:2595`, its own session).
7. Tests (below); `.tentacle/mockups/scene3d/attiva-errore.inline.html` (OD6,
   gitignored).
8. `changelog.d/scene3d-phone-live.added.md`.

### Failure modes

| Case | What converges |
|---|---|
| Live page never answers / WebGL fails / context lost / content process killed | `scene3dFullStatus` → failed (20 s timeout at worst) → `release`; the poster stays, pill «Non riesco a mostrare questa scena»; the next tap retries |
| Page asset unavailable | `loadScene3dPage` rejects → failed → same as above |
| Forged / wrong-id / extra-key reply (`moved` included) | dropped by the acceptor; worst case no ↺ |
| Two scenes: activate B while A is live | `activate{B}` sets `active = B`; A re-renders as its poster, its WebView unmounts (one live view) |
| Tap outside (another row, header, composer) | screen-root `touchScreen` with a stamp not seen inside → deactivated |
| Drag inside, chips, ↺, ⤢ | `touchBlock` precedes `touchScreen` with the same stamp → stays live |
| User scroll of the list (L0, or a programmatic-free drag) | `scrollBegin` → deactivated |
| Row virtualised away / session left / screen unmount | `release{id}` on unmount, `reset` on screen unmount → no orphan lock |
| Streaming while live (following) | programmatic scroll still works with `scrollEnabled={false}`; the view stays live where it lands |
| ⤢ while live | `release` first → full screen; at most two WebGL contexts |
| Theme flip while live / in full screen | `key` remount with the new background, fitted camera |
| Preset switch while live | `onSelect` → `{op:"variant"}` cut; poster key follows for deactivation |
| Lock stuck on (L1) | impossible without an `active`; every exit path (`touchScreen`, `scrollBegin`, `release`, `reset`) clears it, each pinned by a test |
| Reduce Motion | nothing animates (cut switches, no auto-turn) |
| Old app | unchanged S2a behaviour (a new reply only reaches a new app with the new page) |

### Tests

Red before green on the property's assertion (new modules against a naive stub
first), then mutation-check each.

- `apps/mobile/test/scene3d-live.test.ts` — one live view (activate B releases
  A); inside touch keeps it (same stamp), outside touch drops it (other stamp,
  or no inside touch); an inside touch on an INACTIVE block does not protect the
  active one; `scrollBegin`, `release` (only its own id), `reset` each clear;
  `listScrollEnabled` false only while live under the lock and true with the
  lock off; `scene3dLiveChrome`: poster under an opacity-0 WebView until ready,
  ↺ only after `moved`, failure → pill `failed` and no WebView. Mutations:
  `touchScreen` ignores the stamp; `activate` keeps the previous; `release`
  clears any id.
- `apps/mobile/test/scene3d-bridge.test.ts` (extend) — `moved` accepted with a
  pending id; extra key, unknown id → dropped.
- `packages/core/test/scene3d-renderer-page.test.ts` — existing staleness test
  goes red after the driver edit, green after regeneration (that is its red).
- Wiring pins: `artifact-viewers-wiring.test.ts`, `diagram-wiring.test.ts` gain
  `Scene3dLiveView.tsx`; `scene3d-wiring.test.ts` asserts the live view uses
  `scene3dViewerProps` (scripts on, network off) and `SessionScreen` wires
  `scrollEnabled={listScrollEnabled(…)}` + `onTouchStart`.
- **e2e flow `57-scene3d-live.yaml`** (iPhone 17 Pro simulator, the narrow one):
  send `SCENE56` twice in one session (two scenes; the list taller than the
  screen, at its end) → both rows `-poster`, pill «Tocca per ruotare|Tap to
  rotate» → screenshot. Tap the second scene → `-live-ready`, the first is still
  `-poster` (not `-live`) → screenshot. **Swipe DOWN on the live view** (≥ 40 %
  of its height) → `-live-reset` (↺) visible, `-live` still present,
  `jump-latest` NOT visible → screenshot. Tap chip «Sera» → still live, chip
  `✓ Sera`. Tap the first scene → it is live, the second back to `-poster`
  (one live view). Tap the composer area (outside) → no `-live` anywhere. **Same
  swipe DOWN on a poster** → `jump-latest` visible (the positive control: the
  transcript scrolls after deactivation). Light + dark screenshots in Execution.
  The red: on `611c3890` the flow fails at «`-live-ready` visible» (no live
  view); the guard's red is OD1's run without it (if L1 is chosen).
- `56-scene3d.yaml` keeps passing with the ⤢ route.
- Gate: affected-only mobile e2e (56, 57) + `bun run check` green vs the clean
  lint baseline.

## Execution

*— claude-opus-5-5, 2026-12-10*

**Repro (capability missing) re-run** on the branch base: the Context's `rg`
gives 0 hits in `Scene3dBlock.tsx` and only `ready` in `page.ts`;
`git grep -e live-ready -e '"moved"' 611c3890 -- apps/mobile packages/core/src packages/core/scene3d-viewer`
→ one unrelated hit (`desktop-lease.ts`), so the base has no live view and no
`moved` reply. (The worktree needed `bun install` before the mobile tests could
resolve `@tentacle/core`.)

**Step 0, the load-bearing check (OD1) — decided L1.** Flow 57 with
`SCENE3D_LOCK_LIST = false` (L0), run `1796870981518`: `GATE FAIL — 0 passed, 1
failed` at «`scene3d-mocked-.*-live-reset` is visible». The failure screenshot
shows `jump-latest` (↓) and BOTH rows back to «Tap to rotate»: the drag on the
live WKWebView scrolled the `FlatList` (`scrollBegin` then deactivated the
view), so WebKit's `touch-action:none` does NOT stop the parent list from
scrolling. Per OD1 («Otherwise ship L1») one failing run decides it, so the
second L0 run was skipped. With `SCENE3D_LOCK_LIST = true` (L1), run
`1796871472894`: `GATE PASS — 1 passed, 0 failed (of 1; 103 s)`. That L0 run is
the guard's red, and this L1 run its green. Screenshot
`57-scene3d-live-rotated-light`: the scene was turned to a top view inside the
hairline frame, ↺ top-left, ⤢ top-right, «☝︎ Drag to rotate · pinch to zoom»,
and the transcript did not move. `57-scene3d-live-sera-dark`: after the theme
flip the view remounted on the dark background with «✓ Sera» lit (OD5).
Flow 56 (⤢ route), run `1796872051145`: `GATE PASS — 1 passed, 0 failed (of 1; 91 s)`.

**As built, in order:**
1. `page.ts:47-56` `Scene3dReply` gains `moved`; `driver.ts` `show` posts it;
   `renderer.html` regenerated (`bun run scripts/gen-scene3d-renderer.ts`). Red:
   the staleness test failed on the sha after the driver edit, then passed after
   the page was regenerated.
2. `scene3d-bridge.ts` accepts `moved` only with exactly `t`+`id` and an id we
   are waiting for. Red: the new bridge test failed (`null` returned), then passed.
3. `scene3d-live.ts` (new): `liveReduce`, `touchStamp`, `SCENE3D_LOCK_LIST = true`,
   `listScrollEnabled`, `scene3dLiveChrome`, `createScene3dLive` and the app's
   one `scene3dLive` store. Red: against a naive stub, 11 of 16 tests failed on
   their assertions, then all passed. `scene3d-display.ts`: the `explore` word
   becomes `tap`, «Tocca per ruotare» / «Tap to rotate» (red: `undefined`).
4. `Scene3dLiveView.tsx` (new), `Scene3dBlock.tsx` (live wiring),
   `Scene3dFullScreen.tsx` (`key={view.background}`), `SessionScreen.tsx`
   (root `onTouchStart` → `touchScreen`, `scrollEnabled={listScrollEnabled(…)}`,
   `scrollBegin` in `onScrollBeginDrag`, `reset` on unmount).
5. e2e: `57-scene3d-live.yaml` (new); `56-scene3d.yaml` now opens the full screen
   with ⤢ and picks «Sera» there; `run.ts` adds the flow and `SCENE2_ID`.
6. Wiring pins: `artifact-viewers-wiring` and `diagram-wiring` failed on the new
   importer (their red) and now list `Scene3dLiveView.tsx`; `scene3d-wiring` adds
   the live view to the props, flags and acceptor checks, plus a test of the exit
   wiring.
7. `changelog.d/scene3d-phone-live.added.md`.

**Mutations (`scene3d-live.test.ts`; each reverted, 18/18 green after):**
M1 `touchScreen` ignores the stamp (`s.inside !== null`) → 1 fail («a touch
outside … deactivates»); M2 `activate` keeps the previous (`s.active ?? e.id`)
→ 1 fail («activating B returns A»); M3 `release` clears any id → 2 fails. The
scroll guard's mutation is the L0 e2e run above.

**Drift from the Implementation (and why):**
- `moved` is posted on the first `change` after a `start`, not on `start`
  itself. OrbitControls fires `start` on pointer-down, so a bare tap would show
  ↺ and ↺ would not prove a rotation. It is still once per gesture.
- `scene3d-render-service.ts` (not in Files): the poster job now ignores `moved`
  as it already ignored `ready`. The new union member made the `png` access
  fail the type check, and a `moved` for the in-flight id would have finished
  the job with no PNG. New test «a moved or ready reply … does not end the
  poster job» was red (`done` with an undefined uri), now green.
- `scene3dLiveChrome` has no `poster` field: the poster always stays under the
  WebView, so a deactivation never flashes.
- ⤢, ↺ and the hint pill are siblings of the accessible `Pressable`, in an
  overlay over the box. iOS hides an accessible element's children's ids, and
  the flows need `-expand`, `-live-reset` and `-hint`. The caption stays inside.
  The pill is `accessible` (Maestro reads its text), so VoiceOver now also reads
  the hint as its own element. This is a small addition to OD7: the row's
  actions are unchanged.
- `listScrollEnabled(state, lock = SCENE3D_LOCK_LIST)` takes the lock as a
  parameter so both values can be tested. The live id is the block's testID
  `scene3d-<callId>`.
- Simulator: `0B43D716` (Pro Max, 440 pt), as the orchestrator instructed, not
  the plan's iPhone 17 Pro.
- Feature red on `611c3890` was not run on the simulator: this executor may not
  check out another commit. The static check above shows the ids the flow waits
  for do not exist there.
- OD6 mockup: kit-composed, A (recommended, marked ★) and B, light and dark, in
  `.tentacle/tmp/scene3d-phone-live/mockups/attiva-errore.inline.html`. Copying
  it to `.tentacle/mockups/scene3d/` was outside this session's writable paths,
  and it was not rendered here (headless Chrome needs approval). Unverified:
  open it in Chrome and copy it over. Variant A is built.
- L1 cost, now real: while a scene is live, a swipe elsewhere first returns it
  to its poster and does not scroll; the next swipe scrolls. The changelog says
  so. The owner judges the feel on a device.

**Checks run (narrow):** 12 test files covering the change, `201 pass, 0 fail`;
`tsc -p apps/mobile` clean; `biome check` on the 18 changed files clean. No
protocol schema changed. The full gate is the orchestrator's.

### Fix round 1

*— claude-opus-5-5, 2026-12-10*

**MEDIUM 1 (a sideways rotation also swipes the row) — FIXED.** The scene box
now tells its row at touch start that it owns the pan while live, through the
same `HScrollOwnership` context `HScrollBlock` uses:
`src/scene3d-live.ts:79` `ownsRowPan(s, id)` = `s.active === id` (pure);
`src/ui/scene3d/Scene3dBlock.tsx:65,138` reads the context and reports it from
the scene box's `onTouchStart` (caption + box + overlay; the chips keep the
row's swipe). `SwipeTime` resets the flag in its capture phase, so the report
lands for that touch only.

- **e2e red → green.** Flow 57 gains «swipe LEFT on `-live-ready` → ↺
  reappears → `row-.*-time-claimed` absent». Red on the unfixed branch, run
  `1796882354736`: `GATE FAIL — 0 passed, 1 failed` at «Assertion is false: id:
  row-.*-time-claimed is not visible» (↺ had already appeared: the scene turned
  AND the row slid). Green with the fix (app rebuilt), run `1796882627917`:
  `GATE PASS — 1 passed, 0 failed (of 1; 94 s)`.
- **Unit + wiring.** `scene3d-live.test.ts` «ownsRowPan» (2 tests: only the
  live id owns; an exit gives the pan back); `scene3d-wiring.test.ts` pins the
  context read and the `onTouchStart` report.
- **Mutations (each reverted):** M4 `ownsRowPan` → `s.active !== null` (any live
  block owns) → 1 fail; M5 → `true` → 2 fails. Dropping the report altogether is
  the unfixed code, i.e. the e2e red above.
- **Checks (narrow):** `scene3d-live`, `scene3d-wiring`, `swipe-time-wiring`,
  `artifact-viewers-wiring`, `diagram-wiring`: `58 pass, 0 fail`; `tsc -p
  apps/mobile` clean; `biome check` on the 4 changed TS files clean.

### Merge with main (10/12)

`git merge main` (main gained `feat/scene3d-gallery`) conflicted in ONE hunk,
`scene3d-render-service.ts` `receive`: this branch ignored `ready` **and
`moved`** replies for a poster job; main destructured `entry, port, stamp` from
`inFlight` (gallery poster file write + webgl reload). Kept both: the
`ready`/`moved` guard and the full destructure. Checks: 12 scene3d/gallery/
artifact test files `133 pass, 0 fail`; `tsc -p apps/mobile` clean; `biome
check` on the file clean.

*— claude-opus-5-5, 2026-12-10*

## Review

*— claude-opus-5-5, 2026-12-10* (fresh context; same model family as the planner, other model than the executor)

**Verdict: REQUEST-CHANGES** (1 MEDIUM, plausible — not device-verified).

1. **MEDIUM — a sideways rotation also swipes the row.** `Scene3dBlock.tsx:444-449` never tells
   its row that it owns the pan (`HScrollOwnership`, `ui/HScrollBlock.tsx:28`), and `SwipeTime`
   (`screens/transcript/SwipeTime.tsx:77-78`) wraps every transcript cell
   (`TranscriptCell.tsx:66`). The JS touch system sees touches that start on the WebView (the
   plan's 2nd assumption, proved by flow 57), and no JS responder sits deeper, so a LEFT drag
   on a live scene (the most natural way to turn it) passes `claimsPan` (`row-swipe.ts:49-57`,
   tool rows have a time) → the whole row slides to show the time while the scene turns. L1
   only locks the `FlatList`; flow 57 only swipes DOWN. Fix: while live, the block reports
   `owns = true` on touch start (as `HScrollBlock` does); pin it with a flow-57 step «swipe
   LEFT on the live view → `row-<key>-time-claimed` absent» (red first).

**Gate (mine):** 7 touched test files `65 pass, 0 fail`; `bun run lint` clean (3547 files);
`bun run typecheck` clean. e2e `57-scene3d-live` run `1796882050616`: `GATE PASS — 1 passed,
0 failed (of 1; 89 s)`. Red not re-run on `main` (no checkout allowed); the guard's red is
Execution's L0 run `1796870981518`. Full `bun run test` not run.

**Mutations (each reverted, tree clean):** `touchScreen` ignores the stamp → 4 fail;
`release` clears any id → 2 fail; bridge `moved` without `hasExactly` → 1 fail.

**Attacks tried:** sideways drag vs `SwipeTime` (finding 1); timeout after `ready`
(`scene3dFullStatus` keeps `ready` — holds); `moved` from the hidden poster renderer
(ignored by the service, `scene3d-render-service.ts:226` — holds); chip on an inactive row
(touchScreen drops the old view before `onPress` activates — holds); ↺ tick on remount
(page is `null` on first render, no stray `reset` — holds); privacy scan of the diff (no
IPs/hosts/key paths — holds). No §7 invariant touched (no protocol, persistence, pod path).

**Executor:** followed the plan, recorded the OD1 decision with run ids, drift stated.

### Round 2

*— claude-opus-5-5, 2026-12-10*

**Verdict: PASS.** MEDIUM 1 is fixed (`d12501d8`). The scene box reports
`ownsRowPan` through `HScrollOwnership` (`Scene3dBlock.tsx:65,138`). `SwipeTime` resets the
flag in its capture phase (`SwipeTime.tsx:109-114`) before this bubbling report, so ownership
holds for that touch only. The chips stay outside the box, so a swipe on them still reveals
the time. e2e red→green checked from the run summaries: `1796882354736` `GATE FAIL — 0 passed,
1 failed` and `1796882627917` `GATE PASS — 1 passed, 0 failed (of 1; 94 s)`. Mutation
`ownsRowPan` → always false: 1 fail; reverted, tree clean. 7 touched files `67 pass, 0 fail`;
`bun run lint` and `bun run typecheck` clean. No new HIGH/MEDIUM. Full `bun run test` is
left to the merge gate.

### Review round 3 (merge resolution)

**Verdict: PASS**

Scope: merge `5efa8bea` (main `603e7d39`, scene3d-gallery, into this branch). Three files
changed on both sides since the base `611c3890`. In each, the result is main's version plus
this branch's lines, and nothing else (`git diff 5efa8bea^2 5efa8bea`):
- `apps/mobile/src/scene3d-render-service.ts`, the only hand-resolved hunk: `receive()` keeps
  main's multi-renderer destructure `{ job, timer, entry, port, stamp }`, which the gallery
  needs for `reload(entry, port)` and `scene3dPosterPath(stamp, …)`. It also keeps the branch's
  `reply.t === "moved"` drop, so a live page's `moved` can no longer end a poster job. Nothing
  was lost from either side.
- `apps/mobile/test/scene3d-render-service.test.ts`: main's gallery tests plus the branch's
  `moved/ready` test.
- `apps/mobile/e2e/run.ts`: main's harness plus `57-scene3d-live` in `FLOWS` and
  `COMPOSE_SESSION_VARS`.

Both behaviours share one service API (`subscribe`/`state`/`request`). `Scene3dBlock.tsx` and
`ArtifactGallery.tsx` call the same signatures, and the live view runs in its own WebView
(`Scene3dLiveView`), not on a poster slot.

Results: `bun test apps/mobile/test/scene3d* artifact-gallery-wiring` gave 87 pass, 0 fail.
The full `apps/mobile/test/` run gave 6881 pass, 0 fail. `bunx tsc -p apps/mobile` and
`bun run lint` were clean.

Not verified: on-device pixels of the gallery tile and the live view after the merge. The e2e
flows `56-scene3d` and `57-scene3d-live` and the gallery flow at the merge gate cover them.

*— claude-opus-5-5, 2026-12-10*
