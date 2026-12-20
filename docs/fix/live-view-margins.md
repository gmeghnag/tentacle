# fix/live-view-margins — Live view: black margins right and bottom

> **Status:** execution
> **Branch:** `fix/live-view-margins`
> **Size:** S · **Blast:** contained · **Suited:** weaker model OK, standard Review (needs a Mac with two displays of different scale to verify live)
> **Changelog:** `changelog.d/live-view-margins.fixed.md`

## Context

Owner 2026-12-21: in the phone's «Watch a window» (and the model's live video) the window fills only ~77–80 % of the frame; black on the RIGHT and BOTTOM. Chrome and Terminal alike. Mac: built-in 3024x1964 Retina (scale 2, main) + external 1920x1080 at scale 1. Build 21, assistant 0.15.2+b7937392298c, helper protocol 6. The e2e flows missed it: the fake helper draws a fake window.

Symptom: trigger = every view of a window on the 1x display; magnitude = proportional (a fixed ratio, content anchored top-left); collateral = none.

### Repro

Hypothesis: the stream size uses `NSScreen.main`'s scale (`backingScale()`, Shot.swift), not the scale of the display the window is on; `SCStreamConfiguration.scalesToFit = false` then draws the window at its native pixels in the corner of a bigger frame.

1. Displays (`.tentacle/tmp/live-view-margins/disp.swift`, CGGetActiveDisplayList): `(0,0,1512,982) scale 2.0` main; `(1512,0,1920,1080) scale 1.0`.
2. Real capture of my own window: BLOCKED. A throwaway program (`repro.swift`: own magenta NSWindow on each display, SCStream, decode, find the black border) got `SCStreamErrorDomain -3801 "user declined TCCs"` from this shell: no prompt, plain refusal; I did not grant anything. So the pixel measurement is **unverified live**.
3. What the code does, measured on the numbers (test `testTheCapturePixels…` run on the old rule): a 1100x700 pt window on the external (1x → 1100x700 px) is asked at the main screen's 2x = 2200x1400, shrunk to the 1440 edge = **1440x916**. The window's real pixels fill 1100/1440 = **76.4 %** of each edge, top-left: black right and bottom. Matches the owner's 77–80 % (the exact figure depends on the window's width; any width where 2·w > 1440 gives 1440 → w/1440, e.g. 1110–1150 pt ⇒ 77–80 %).

## Implementation

- **Load-bearing assumption:** `targetPixelSize(frame:maxEdge:scale:)` is the only size rule for streams (`Stream.swift:393/398/406`) and shots (`Shot.swift:20`), and its default scale was `NSScreen.main` (`Shot.swift:66`); the window's frame (SCWindow.frame, CG top-left space) is known at the call.
- **Design:** `windowBackingScale(frame:displays:fallback:)` (pure): scale of the display holding most of the frame, else the fallback (main). `activeDisplayScales()` feeds it from CoreGraphics (bounds in the same top-left space as window frames; scale = mode pixels / points). `targetPixelSize`'s default uses it; `Drawn.swift` (page crop) too.
- **Files:** `Shot.swift`, `Drawn.swift`, `Tests/ProtocolTests.swift`.
- **Failure modes:** window on no display / no display list → old behaviour (main scale). Window across two displays → the one holding more of it. Window moved to the other display DURING a view, or resized: not handled (below).
- **Tests:** four in `ProtocolTests`: other display's scale, majority display, fallback, and the 1100x700 pt window on the 1x display requests exactly 1100x700 px.

## Execution

Red→green: with `windowBackingScale` mutated to `return fallback` (old behaviour) 3 of 4 new tests fail on the assertion (`2.0 != 1.0`; `(1440.0, 916.0) != (1100.0, 700.0)`; the 4th, fallback, is correctly green). Restored: `swift test` in `native/desktop-mac` → 478 tests, 0 failures (6 skipped). No TS touched: `bun run check` not run.

Resize/move during a view (second step): the stream follows the window. `StreamFollow.swift`: pure `followDecision` (settle 0.4 s, at most one re-size per 1.5 s, a change that reverts is forgotten); `StreamPipeline.followWindow` (Stream.swift, on the tick, looks at the window list's frame every 0.25 s, sizes it with `targetPixelSize`, so a move to the other display changes the scale too) → `WindowCapture.resize` = `SCStream.updateConfiguration` (StreamCapture.swift) → `applyResize`: encoders dropped and re-made at the new size (new SPS), old buffer dropped, next frame is an IDR (`firstFrame`), `onFormat` tells the receiver the new size. If the new encoder cannot be made the stream ends (`encoder-unavailable`). `StreamFollowTests`: 5 tests; mutations (never apply / no reset on change / no min interval) each turn one red. `swift test`: 483, 0 failures. Go sidecar untouched.

Unverified live (TCC): pixel measurement of a frame; that `updateConfiguration` really changes the delivered size mid-stream; that the sidecar/phone decoder accepts the new SPS and size without a glitch; `applyResize` and `followWindow` are not unit-tested (they need a capture). Verify on the owner's Mac: install the helper, Watch a window of Chrome on the external display; the picture must fill the frame.

## Review

(not done)
