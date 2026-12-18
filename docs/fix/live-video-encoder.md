# live-video-encoder

Type: fix · Size: S · Blast: contained · Suited: Sonnet

## Context
The phone's live view of a Mac window connects, then shows «No picture yet · Connection lost»; helper: `live connected 1440x1011`, 0.3 s later `live stop reason=failed detail=encoder`; sidecar `end cause=stop`. Evidence: `.tentacle/tmp/qa-1812-b21/`. The simulator journey passes because it uses a recorded sender, not the real capture and encode.

*— claude-sonnet-5-5, 2026-12-18*

## Implementation
- Load-bearing finding: `detail=encoder` is only the default at `LiveStreams.swift` (`sidecarDetail ?? "encoder"`). A failed end with `entry.detail == nil` means the pipeline stopped itself (`StreamPipeline.stop()` from inside): `didStopWithError` (capture died), or `stillLeased()` false. A refused `startCapture` would say `capture` (`endFailed`), and a lease end would say `lease-ended`, so by elimination the OS ended the capture. Which error: not known.
- Design: the pipeline records the first stop's cause (`lease`, `capture-<code>`), `LiveStreams` reads it into the stop detail and writes `helper live stop failed detail=…` to the helper log. The stream's size is rounded down to even on both edges (`streamPixelSize`), as `scaledSize` already does for the half-resolution encoder: a 505.5 pt window on 2x is 1011 px.
- Files: `Stream.swift`, `LiveStreams.swift`, tests `StreamLifecycleTests.swift` (`StreamStopCauseTests`), `LiveStreamsTests.swift`, `EncoderFirstFrameTests.swift`.

## Execution
- Encoder stage: the helper's real `VideoEncoder` (hardware, low latency) returns the first keyframe from a synthetic frame at 1440x1011, 1440x1012, 901x601, 1172x976, both profiles, scale 1 and 0.5. So the encoder, odd height included, is NOT the cause. `EncoderFirstFrameTests` pins that (green before and after; it is the gap closer, not a red test).
- Real capture to encode: a driver built from the helper's sources got `no_permission` (Screen Recording is not granted to a freshly built binary here), so the real capture was not run. The installed helper was not driven (arming takes the desktop lock and the indicator).
- Red: `StreamStopCauseTests` did not compile against the old code (no `stopCause`, `captureStopped(error)`, `streamPixelSize`); green now. `LiveStreamsTests` + lifecycle + profile + keyframe: green.
- Unverified: the actual error code of the capture stop, and whether the even rounding removes it. Next run of the real helper prints `helper live stop failed detail=capture-<code>` (or `lease`) in `helper.log`.

## Review
Pending (fresh context).
