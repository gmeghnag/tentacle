# fix/scanner-preview-layout — «Connect a browser» camera fills only the top quarter

> **Status:** implementation (APPROVED, owner delegated the details 10/12)
> **Branch:** `fix/scanner-preview-layout`
> **Type:** fix · **Size:** S · **Blast:** contained · **Suited:** a weaker model may execute; standard in-context Review
> **Changelog:** `changelog.d/scanner-preview-layout.fixed.md` — «Connect a browser: the camera preview now fills the screen, with the viewfinder centred and a Cancel button.»

## Context

*— claude-sonnet-5-5, 2026-12-10*

Owner bug (iPhone, build 13, 10/12): on «Connect a browser» the scanner shows the
camera only in the top quarter of the screen. The viewfinder corners are cut by the
preview's bottom edge. The rest is an empty dark area under «Scan the code in your
browser». The «Pair» scanner (computer pairing) is right. Screenshot:
`.tentacle/tmp/scanner-preview-layout/owner-scanner.png` (gitignored).

**Trigger:** tapping «Scan the browser's code» on `ConnectBrowserScreen`.
**Magnitude:** the preview height is the height of the text above it — content-tied,
not a constant. Layout bug, not a state bug.
**Collateral:** the screen's own «Close» (header) sits under the camera. There is no
way to stop the camera except leaving the screen.

**Root cause:** `QrScanner` draws itself with `position: "absolute"` and
top/left/right/bottom 0 (`apps/mobile/src/scanner.tsx:197-205`: `frame`, `camera`,
`center`), so it fills its nearest positioned parent. `PairScreen` mounts it inside a
full-screen overlay (`PairScreen.tsx:433`, style `scanner` at `:488`:
absolute, all four edges 0, `palette.camera` background, Cancel bar at `insets.top + 4`
at `:438`). `ConnectBrowserScreen` mounts it as the last child of the `ScrollView`
(`ConnectBrowserScreen.tsx:333-340`). Its parent is the scroll content container
(`contentContainerStyle: { padding: 16, gap: 16 }`, `:240`, `:346`), only as tall as
the header, intro text and Scan button. The «top quarter» is that height.

**Repro (static, until the executor runs it):** `rg -n "QrScanner" -B2 -A8
apps/mobile/src/screens/ConnectBrowserScreen.tsx` shows the scanner inside
`ScrollView`; `rg -n "pair-scanner" -B1 -A12 apps/mobile/src/screens/PairScreen.tsx`
shows the full-screen wrapper it lacks. The simulator has no camera, so the black
frame is the preview. The executor takes before/after simulator screenshots (light and
dark), and pastes them here.

## Implementation

*— claude-sonnet-5-5, 2026-12-10* — **APPROVED** (owner delegated the details).
No AGENTS §7 trust rule is involved: pure layout, no protocol, persistence or pairing
logic. The scan→intake path (`onScanned`, `scan-session.ts`) is untouched.

### Load-bearing assumption

The camera layer is positioned relative to its parent, and only relative to it
(`scanner.tsx:197` `frame` and `:198` `camera` are absolute with all four edges 0).
So placing `QrScanner` in a full-screen, non-scrolling parent fixes the preview and
the viewfinder (centred by `center`, `scanner.tsx:199-206`) with no change to
`scanner.tsx`. `PairScreen` already proves this shape (`PairScreen.tsx:433-449`).

### Preconditions

- The route has `headerShown: false` (`App.tsx:3925`), so a full-screen overlay is
  the whole screen, as in `Pair`.
- Insets come from `useSafeAreaInsets()`, as in `PairScreen.tsx:98`.
- `camera.stop()` already exists and ends the live session
  (`scanner.tsx:36-41`, `:98`). It returns the flow to the `scanning` state with the
  Scan button (the overlay shows only while `camera.scanning && state.name === "scanning"`,
  `ConnectBrowserScreen.tsx:333`).
- `palette.camera` exists (`theme.ts:148`, `:210`; `#000000` in both modes, so the
  light and dark screens show the same dark camera chrome, as `Pair` does).

### Design

#### Orchestrator decisions

1. **Where the overlay lives.** *Recommended and chosen:* a new presentation
   component `ScannerOverlay` (`apps/mobile/src/ui/ScannerOverlay.tsx`) that renders
   an absolute, full-screen `View` (`palette.camera` background) holding its children
   and a top-left `GlassButton` Cancel at `insets.top + 4`. `ConnectBrowserScreen`
   renders it OUTSIDE the `ScrollView`, in a root `View style={{ flex: 1 }}`.
   Alternatives: copy `PairScreen`'s inline block (duplication); refactor `PairScreen`
   onto the new component (widens blast onto the screen the owner considers right).
   `PairScreen` is left as is; folding it in is noted as debt.
2. **Close affordance.** Cancel calls `camera.stop()` (testID
   `connect-browser-scan-close`, label «Cancel», accessibility label «Close camera»),
   like `pair-scan-close`. It does not close the screen: the person lands on the
   screen with the Scan button, where «Close» (header) is visible again.
3. **Pure module.** `apps/mobile/src/scanner-layout.ts`: `scannerOverlayVisible(
   scanning: boolean, flow: string): boolean` (true only for `scanning && flow ===
   "scanning"`, the rule now inline at `:333`) and `overlayCancelTop(insetTop:
   number): number` (`insetTop + 4`, the constant now inline at `PairScreen.tsx:438`).
   The `.tsx` files only map these to elements.

### Files

1. `apps/mobile/src/scanner-layout.ts` (new, pure).
2. `apps/mobile/src/ui/ScannerOverlay.tsx` (new, presentation).
3. `apps/mobile/src/screens/ConnectBrowserScreen.tsx`: root `View flex:1`; the
   `ScrollView` keeps its content; the `QrScanner` moves out of it into
   `<ScannerOverlay testID="connect-browser-scanner" …>` guarded by
   `scannerOverlayVisible`.
4. `apps/mobile/test/scanner-layout.test.ts` (new): the pure functions plus
   source-pinned wiring (below).
5. `apps/mobile/e2e/flows/` : a flow for the simulator screenshot (see Tests).
6. `changelog.d/scanner-preview-layout.fixed.md`.

`scanner.tsx` is not changed: it stays the one native seam and its `frame` keeps
filling whatever positioned parent it is given.

### Failure modes

- **Camera cannot start (simulator, restricted device):** `onMountError` still sets
  `mountFailed`, `camera.scanning` goes false, the overlay unmounts, and the screen's
  card/message returns. Same as today.
- **Cancel tapped:** `camera.stop()` dispatches `submit`; `scannerLive` is false;
  the overlay unmounts; the Scan button works again (no revive without a new tap,
  `scan-session.ts` rule).
- **A code is scanned:** `onScanned` dispatches `scanned` and the flow leaves
  `scanning`; the overlay unmounts through the same `scannerOverlayVisible` rule. The
  trust path (the scanned string is the only input) is untouched.
- **Small screens / large insets:** the overlay is absolute, edges 0; the Cancel top
  follows `insets.top`; the viewfinder is centred by `center` in the full area, so it
  cannot be cut off.
- **Screen backgrounded mid-scan:** unchanged (no new state).

### Tests

Bun cannot import the `.tsx` (React Native sources), so, as `scan-session-wiring.test.ts`
does, the wiring is pinned from the source text.

1. `scannerOverlayVisible`: true only for (`true`, `"scanning"`); false for
   (`false`, `"scanning"`), (`true`, `"confirm"`), (`true`, `"granted"`),
   (`true`, `"failed"`). `overlayCancelTop(0) === 4`, `overlayCancelTop(59) === 63`.
2. **Wiring (the property that kills the bug):** in `ConnectBrowserScreen.tsx`,
   `<QrScanner` is not inside the `<ScrollView …>…</ScrollView>` range, and sits
   inside `<ScannerOverlay`. `ScannerOverlay.tsx` has an absolute style with
   `top/left/right/bottom: 0` and background `palette.camera`, and a Cancel button
   wired to a `stop` prop; `ConnectBrowserScreen` passes `camera.stop`.
   **Red first:** run it on the current code, where `QrScanner` is the `ScrollView`'s
   last child and `ScannerOverlay` does not exist. It must fail on the placement
   assertion, not on an import error (write the file read with `existsSync` guarded
   reads so the failure is an assertion). Mutation check: move `QrScanner` back
   inside the `ScrollView`; the test must fail.
3. **Simulator screenshot (light + dark):** the simulator has no camera, so the
   preview is a black frame; that is enough for layout. A Maestro flow, copied from
   `20-camera-close.yaml` (camera `allow`; it already waits on the pair intake), opens
   Settings → Connect a browser, taps `connect-browser-scan`, asserts visible
   `connect-browser-scanner` and `connect-browser-scan-close`, takes a screenshot in
   light and in dark, then taps Cancel and asserts `connect-browser-scan` is visible
   again. The executor checks by eye that the black area covers the whole screen and
   the viewfinder corners are all four visible and centred, and pastes both
   screenshots' paths into Execution. If the e2e route to the screen needs a paired
   computer fixture that does not exist, say so in Execution and use the simulator
   run by hand instead; do not weaken the unit test.
4. Gate: `bun test apps/mobile/test/scanner-layout.test.ts` while iterating; then
   `bun run check` (includes `tsc -p apps/mobile`) against the clean lint baseline.

### Notes / debt

- `PairScreen` keeps its own inline overlay; folding it onto `ScannerOverlay` is a
  follow-up (not asked; the owner considers that screen right).
- Unverified until the executor runs it: the real iPhone camera. The simulator proves
  the layout only; the owner confirms on device with the next TestFlight build.

## Execution

*— claude-sonnet-5-5, 2026-12-10*

**Load-bearing check:** re-read `scanner.tsx:197-205` (frame/camera/center absolute, edges 0) and the old `ConnectBrowserScreen` placement (last child of the `ScrollView`). Holds.

**As built (in order):**
1. `apps/mobile/src/scanner-layout.ts` (new, pure): `scannerOverlayVisible`, `overlayCancelTop`.
2. `apps/mobile/test/scanner-layout.test.ts` (new). **RED first** on the old code: 2 pass / 2 fail, both on assertions (placement: `QrScanner` inside the `ScrollView`; overlay file absent → `""` lacks `position: "absolute"`). Not an import error.
3. `apps/mobile/src/ui/ScannerOverlay.tsx` (new): absolute full-screen `palette.camera` view, children, Cancel `GlassButton` at `overlayCancelTop(insets.top)` wired to `stop`.
4. `ConnectBrowserScreen.tsx`: root `<View style={styles.root}>` (`flex: 1`); `QrScanner` moved out of the `ScrollView` into `<ScannerOverlay testID="connect-browser-scanner" closeTestID="connect-browser-scan-close" stop={camera.stop}>`, guarded by `scannerOverlayVisible(camera.scanning, state.name)`. **GREEN:** 4 pass / 0 fail.
5. `apps/mobile/e2e/flows/51-connect-browser-scanner.yaml` (new; `_pair` → Settings → Connect a browser → Scan → shot light+dark → Cancel → Scan visible). Number 51 shares a prefix with `51-desktop-*` (different names; a `mv` was refused by the sandbox).
6. `changelog.d/scanner-preview-layout.fixed.md`.

**Mutation:** moved `</ScrollView>` after the overlay (QrScanner back inside the ScrollView) → 3 pass / 1 fail. It first passed wrongly because the test used `indexOf("</ScrollView>")`; changed to `lastIndexOf`, which is the correct end of the ScrollView range, and the mutant is then caught. Reverted; 4 pass.

**Drift:** none in design. Lint on the 4 changed files: clean.

**Unverified / blocked:** the simulator gate did NOT run: `scripts/e2e-gate.sh … --only 51-connect-browser-scanner` fails at once with `Cannot find module '@tentacle/client'` (this worktree has no workspace links / `apps/mobile/node_modules`). The same cause makes `tsc -p apps/mobile` report ~17k unrelated errors here (no `react-native`, `expo-camera`), so the mobile typecheck of the new files is unproven. Needs `bun install` (or the gate in a prepared worktree). Screenshots (light/dark) are therefore not taken; the e2e flow is unexecuted. Real iPhone camera: owner confirms on the next TestFlight build.

## Review

*— claude-opus-5-5, 2026-12-10* (fresh context; Anthropic model, not the executor's family)

**Verdict: APPROVE.** No HIGH/MEDIUM findings.

- Gate: `bun test apps/mobile/test/scanner-layout.test.ts` 4 pass / 0 fail; `bun run lint` clean; `bun run typecheck` clean.
- E2E: `scripts/e2e-gate.sh <sim> --only 51-connect-browser-scanner` → `GATE PASS — 1 passed, 0 failed` (flow asserts overlay + Cancel, screenshot, Cancel returns to Scan). Red on main is structural: the testIDs `connect-browser-scanner` / `connect-browser-scan-close` do not exist there.
- Premises: scanner.tsx absolute frame, `camera.stop` (scanner.tsx:122), overlay root now a flex:1 View outside the ScrollView — TRUE.
- Attacks: (1) camera mount error / Cancel / scanned → all unmount via `scannerOverlayVisible`; holds. (2) Privacy: no IPs/hosts/key paths in the diff; holds. (3) Wiring test non-vacuity by reasoning (old code has QrScanner inside the ScrollView range → assertion fails); not mutated on disk, per no-edit rule.
- Nit: the wiring test is source-text pinned, so it checks placement only, not rendered layout (screenshots cover that).
