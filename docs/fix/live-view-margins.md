# fix/live-view-margins — Live view: black margins right and bottom

> **Status:** done pending live check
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

Review fixes (third step): (1) `frameAdmission` (pure, StreamFollow.swift) used in `step`: while a re-size is under way nothing is encoded; afterwards only frames of `fullSize`. (2) `appliedEdge` (the edge `fullSize` was really made with, incl. the HD fallback) is what the follow sizes with, so a refused HD size is never forced. (3) the first frame of the new size seen during the switch is held and encoded as an IDR at `applyResize` (a static window gets its picture); if the OS sends none, only the stale watchdog covers it. (4) one `ScreenKitCapture.configuration(size:)` for start and re-size. Seam: the pipeline's existing injected `lookup`/`makeEncoder`/`clock` plus a new `frameOf`; `StreamFollowPipelineTests` (4 tests). RED on mutations: admission always accept → (1) red; follow with `maxEdge` → (2) red (resizes to 2560, stream ends); held buffer dropped → (3) red (timeout). `swift test`: 487, 0 failures.

Unverified live (TCC): pixel measurement of a frame; that `updateConfiguration` really changes the delivered size mid-stream; that the sidecar/phone decoder accepts the new SPS and size without a glitch. Verify on the owner's Mac: install the helper, Watch a window of Chrome on the external display; the picture must fill the frame.

## Review

**Verdict: REQUEST-CHANGES** for commit 2 (follow); commit 1 (display scale) is **APPROVE**. Reviewer: claude-sonnet-5-5, fresh context, same model family as the executor (shared blind spots possible). Live capture NOT done (TCC refuses this shell; I never captured or read any owner window).

### Gate
`swift test --package-path native/desktop-mac`: **483 tests, 6 skipped, 0 failures**. No TS touched, so `bun run check` not run. Branch diff vs merge-base: 9 files (the `docs/eval/live-video-turn.md` delete in `git diff main` is main moving on, not this branch).

### Premise table
| Premise | |
|---|---|
| Root cause: 1100x700 pt on a 1x display, asked at main 2x -> 2200x1400 -> shrunk to 1440 edge = 1440x916; real pixels 1100/1440 = 76.4 % top-left | TRUE by arithmetic (`Shot.swift:49-62`, `targetPixelSize`); pixel measurement itself unverified live |
| `targetPixelSize` is the only size rule | TRUE (Stream.swift prepareEncoders / Shot / Drawn) |
| Display = most area of the frame, else main (`Shot.swift` windowBackingScale) | TRUE; window on an unplugged display -> no intersection -> main scale (the OS has moved it anyway); window across two displays -> larger part (SCK's own scale for a spanning window is unknown) |
| Scaled «More space» modes | OK: scale = mode.pixelWidth/mode.width = 2 for HiDPI modes, same as `NSScreen.backingScaleFactor`; CGDisplayBounds and CGWindow/SCWindow frames share the global top-left space |
| `onFormat` repeated is safe for the daemon | TRUE: `packages/tools/src/desktop.ts:2375` only updates entry quality/width/height; no mobile code reads live width/height (grep) |
| Sidecar accepts an SPS/size change | TRUE by precedent: `media-sidecar` passes AUs through, no SPS cache; a scale change already means a new SPS (`Stream.swift:727-729`). The phone decoder is unverified |

### Findings
1. **IMPORTANT - frames of the wrong size meet the wrong encoder** (`Stream.swift:604-618`, `step` at 632, `encode` at ~700). Order: `updateConfiguration` returns on a Task thread, then `queue.async applyResize`. New-size frames already queued on `queue` before `applyResize` are encoded by the OLD-size encoder; old-size frames queued after it (capture queue depth 6) by the NEW one. Nothing checks `CVPixelBufferGetWidth/Height == fullSize` (`PixelScaler` only reads the buffer's own size for scale<1). What VideoToolbox does with a mismatched buffer (error, drop, hardware scale) is unknown: at best a few dropped frames, at worst a garbled IDR. Fix: in `step`, drop `pixels` whose size != `fullSize` (also covers the half-res path), plus a test through the `lookup`/fake-capture seam.
2. **IMPORTANT - regression when the HD size was refused** (`Stream.swift:413-424` vs `587`). `prepareEncoders` can set `fullSize` to the HD *fallback* edge without changing `maxEdge`; `followWindow` then computes `wanted` with `maxEdge` != applied, forever: 0.4 s after start the capture is re-sized to the refused HD size, `applyResize` cannot make the encoder, the stream ends `encoder-unavailable` (a stream that worked before this commit). Fix: keep the edge actually applied (`appliedEdge`) and use it in `followWindow`.
3. **MEDIUM - static window after a resize may never send a picture** (`Stream.swift:608-615`): `lastBuffer = nil` and the IDR waits for the next delivered frame; if SCK does not deliver one after `updateConfiguration` for a window that does not change, the receiver keeps the old picture while `format` already says the new size. Only a real capture tells; cheap hardening: ask the capture for a refresh, or accept the first new-size frame and watch the stale timer.
4. **LOW** - `resize` (`StreamCapture.swift:167-177`) copies the whole configuration from `init`: one builder would stop the two drifting. A failed resize retries every >=1.5 s forever (trace only). `CGWindowListCopyWindowInfo` runs on `queue` every 0.25 s (cheap, but a hung encoder already holds it). A minimised window's bounds are not checked (`kCGWindowBounds` keeps the old frame, likely harmless).

### Threads / state
`follow`, `lastLook`, `resizing`, `fullSize`, `encoders` are touched only on `queue` (tick, `applyResize`, `step`); `prepareEncoders` writes `fullSize` before the tick exists. `resizing` is reset on every path (failure, stop). `lifecycle.current` takes the lifecycle lock. No data race found. Stale AUs of the dropped encoders delivered after `applyResize` are possible (VT callbacks hop to `queue`): harmless with the IDR following, but they travel after `format`.

### Mutations (each reverted, tree clean afterwards)
- Commit 1: `windowBackingScale` picks the SMALLEST overlap -> `testAWindowAcrossTwoDisplaysTakesTheOneHoldingMostOfIt` fails (2.0 != 1.0). Executor's `return fallback` mutation also red (reported, not re-run).
- Commit 2: removed the min-interval clause in `followDecision` -> `testTwoResizesAreSpacedApart` fails (0.6 < 1.5).

### Attacks tried
1. Window spanning two displays / unplugged display / scaled modes: holds (above).
2. Poll vs `updateConfiguration` vs encoder rebuild race: finding 1.
3. Follow loop with a refused HD encoder: finding 2 (real loop/stop).
4. Phone side: no protocol change needed (sidecar passthrough, daemon tolerant of repeated `format`); phone decoder behaviour and aspect-fit unverified.
5. Thread safety of the new state: nothing found.
6. `applyResize`/`followWindow` untested wiring: **needs a seam now** - both are short, but findings 1 and 2 live exactly there and are only caught by a pipeline test with the existing fake `lookup` capture (override `resize`, feed a differently sized buffer, assert no encode of it and the HD-fallback case does not resize). Add those with the fixes.

### What only a real capture can verify
That the frame fills the window (no black) on the 1x external; that `updateConfiguration` delivers the new size; the phone decoder switching on the new SPS; a static window's picture after a resize; a drag across displays.

### Executor behaviour
Root cause and the display rule are right and well tested; the follow step added unrequested-in-the-bug scope without the pipeline test that would have found findings 1-2, and the doc says honestly what is unverified.

*— claude-sonnet-5-5, 2026-12-21*

### Merge check of the fixes (c4e2c90b8)

Findings 1–3 are addressed: `frameAdmission` gates every delivered frame in `step`; `followWindow` sizes with `appliedEdge`; the first new-size frame seen during the switch is held and encoded at `applyResize`. Finding 4: one configuration builder now; the retry of a failed re-size is unchanged (LOW, left). The wiring has pipeline tests (`StreamFollowPipelineTests`, 4). `swift test`: 487 tests, 6 skipped, 0 failures. The executor's mutations were not re-run.

**Owner's live check: PENDING** — a real capture of a window on the external 1x display, and a resize during a view. It needs the new helper on the owner's assistant and a TCC re-grant (morning of 2026-12-21).

*— claude-sonnet-5-5, 2026-12-21*
