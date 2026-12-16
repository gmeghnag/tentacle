import Foundation

/// The keyframe rules (docs/feat/live-lv1.md LV1a step 2, OD2). E9's #1 latency
/// item: an IDR of 133–865 KB on 1080p text is up to 1.15 s of a 6 Mbit/s link,
/// and `DataRateLimits` was accepted but not honoured. So:
///
/// * **no periodic keyframes** — an IDR only on start, on resume after hidden,
///   or on a peer request (a PLI/FIR), and requests inside
///   `KEYFRAME_COALESCE_SECONDS` of the last IDR collapse into one;
/// * **a budget of 200 ms of link** (`idrBudgetBytes`): 6 Mbit/s ⇒ 150 KB;
/// * **a QP floor that learns**: it steps up after an over-budget IDR and decays
///   after under-budget ones — the cheapest lever that reduces bytes without
///   dropping resolution;
/// * **a half-resolution IDR on start/resume**, ramping back to full size over
///   `KEYFRAME_HALF_RES_SECONDS` (a resolution change is a fresh SPS, which
///   WebRTC receivers accept) — and **the ramp END is itself an IDR**: the full
///   session's first frame after a half-res span is a forced, FLOORED IDR. Left
///   to the encoder it is VT's implicit, floorless one (measured 271 KB of a
///   150 KB budget) and, on resume, a P-frame under an older SPS that the
///   receiver cannot decode at all (docs/feat/live-lv1.md Review #1).
///
/// Pure: `(event, state, bitrate, now) → (decision, nextState)`, so the whole
/// ladder is unit-tested with no VideoToolbox session.

let KEYFRAME_BUDGET_SECONDS = 0.200
let KEYFRAME_COALESCE_SECONDS = 0.5
let KEYFRAME_QP_STEP = 4
let KEYFRAME_QP_DECAY = 2
let KEYFRAME_QP_FLOOR_MAX = 51
/// Under this fraction of the budget the floor decays; between it and the
/// budget it holds. Wide on purpose: a floor tuned just under the budget must
/// not walk itself down into overshoot (measured, E10).
let KEYFRAME_UNDER_BUDGET_RATIO = 0.5
let KEYFRAME_HALF_RES_SECONDS = 1.0
/// The stream's longest edge, and the candidate-(iii) cap for a whole stream
/// whose IDRs cannot meet the budget (chosen by `KeyframeBudgetTests`).
let STREAM_MAX_EDGE = 1440
let STREAM_FALLBACK_MAX_EDGE = 1280

/// The QP floor a stream STARTS with: candidate (i), measured on the E9 page by
/// `KeyframeBudgetTests` as the lowest floor whose full-resolution IDR fits
/// `idrBudgetBytes` at 6 Mbit/s (the `TENTACLE_KEYFRAME_SWEEP=1` table in
/// docs/feat/live-lv1.md Execution has the numbers: at 1440 px the worst
/// full-res IDR was 271 KB at floor 0, 150.2 KB at 34 and 114 KB at 38, of a
/// 150 KB budget). `KeyframePolicy` learns from there; 0 would mean the first
/// full-res IDR blows the budget.
let STREAM_START_QP_FLOOR = 38

/// A named stream profile (docs/feat/live-video-hd.md): the caps the HELPER
/// owns. The wire carries only the NAME; `.auto` is today's constants
/// byte-for-byte, `.hd` is the owner-chosen «Alta definizione».
struct StreamProfile: Equatable {
    let name: String
    let maxEdge: Int
    let fallbackEdge: Int
    let targetBps: Int
    let minBps: Int
    let maxBps: Int
    let startQpFloor: Int
    /// 0 = no half-resolution start/resume (scale 1.0 from the first frame).
    let halfResSeconds: Double

    static let auto = StreamProfile(
        name: "auto", maxEdge: STREAM_MAX_EDGE, fallbackEdge: STREAM_FALLBACK_MAX_EDGE,
        targetBps: STREAM_TARGET_BITRATE, minBps: STREAM_MIN_BITRATE, maxBps: STREAM_MAX_BITRATE,
        startQpFloor: STREAM_START_QP_FLOOR, halfResSeconds: KEYFRAME_HALF_RES_SECONDS
    )
    static let hd = StreamProfile(
        name: "hd", maxEdge: HD_STREAM_MAX_EDGE, fallbackEdge: HD_STREAM_FALLBACK_MAX_EDGE,
        targetBps: HD_STREAM_MAX_BPS, minBps: 1_000_000, maxBps: HD_STREAM_MAX_BPS,
        startQpFloor: HD_STREAM_START_QP_FLOOR, halfResSeconds: 0
    )
}

let HD_STREAM_MAX_EDGE = 2560
let HD_STREAM_FALLBACK_MAX_EDGE = 2048
let HD_STREAM_MAX_BPS = 20_000_000
/// The lowest floor whose full-res 2560 px IDR fits the 500 KB HD budget on the
/// E9 page (`KeyframeBudgetTests` HD sweep, 2026-12-16): worst IDR 501 KB at 18,
/// 477 KB at 22, 384 KB at 26.
let HD_STREAM_START_QP_FLOOR = 22

/// Anything but exactly `"hd"` is `.auto` (an unknown or garbage value never
/// upgrades a stream).
func streamProfile(_ raw: String?) -> StreamProfile {
    raw == "hd" ? .hd : .auto
}

/// What the pipeline is being asked to do next.
enum StreamKeyEvent: Equatable {
    /// The first frame of a stream.
    case start
    /// The first `complete` frame after a hidden span.
    case resume
    /// The peer asked for a keyframe (PLI/FIR).
    case keyframeRequest
    /// An ordinary submitted frame.
    case frame
    /// The encoder produced one access unit: the feedback the floor learns from.
    case accessUnit(bytes: Int, keyframe: Bool)
}

/// What the policy has learned so far. Carried by the caller (never global), so
/// two pipelines cannot teach each other.
struct KeyframeState: Equatable {
    /// `0` = no floor installed; otherwise the QP the encoder may not go below.
    var qpFloor: Int = 0
    /// When the last IDR came OUT (the coalescing window counts from there).
    var lastIdrAt: TimeInterval?
    var lastIdrBytes: Int?
    /// Until when frames are submitted at half edge (start/resume ramp).
    var halfResUntil: TimeInterval?
}

struct KeyframeDecision: Equatable {
    var forceIdr: Bool
    /// Install this QP floor just before the forced IDR, restore it after its
    /// output callback; `nil` = leave the encoder alone.
    var qpFloor: Int?
    /// Edge scale for the frame being submitted: `1` full size, `0.5` half edge.
    var scale: Double
}

/// The IDR budget: `targetBitrate × 0.200 s`, in bytes.
func idrBudgetBytes(targetBitrate: Int) -> Int {
    let bps = max(0, targetBitrate)
    return Int(Double(bps) * KEYFRAME_BUDGET_SECONDS / 8.0)
}

func keyframeDecision(
    _ event: StreamKeyEvent,
    state: KeyframeState,
    targetBitrate: Int,
    now: TimeInterval,
    halfResSeconds: Double = KEYFRAME_HALF_RES_SECONDS
) -> (KeyframeDecision, KeyframeState) {
    switch event {
    case .start, .resume:
        var next = state
        guard halfResSeconds > 0 else {
            next.halfResUntil = nil
            return (
                KeyframeDecision(forceIdr: true, qpFloor: installedFloor(state.qpFloor), scale: 1.0),
                next
            )
        }
        next.halfResUntil = now + halfResSeconds
        return (
            KeyframeDecision(forceIdr: true, qpFloor: installedFloor(state.qpFloor), scale: 0.5),
            next
        )
    case .keyframeRequest:
        let scale = keyframeScale(state, now: now)
        if rampEndDue(state, now: now) {
            // The ramp end owes an IDR whatever the coalescing window says, and
            // it is the one at full size: this request IS that IDR.
            return (
                KeyframeDecision(
                    forceIdr: true, qpFloor: installedFloor(state.qpFloor), scale: 1.0
                ),
                rampEnded(state)
            )
        }
        if let last = state.lastIdrAt, now - last < KEYFRAME_COALESCE_SECONDS {
            return (
                KeyframeDecision(forceIdr: false, qpFloor: nil, scale: scale), state
            )
        }
        return (
            KeyframeDecision(forceIdr: true, qpFloor: installedFloor(state.qpFloor), scale: scale),
            state
        )
    case .frame:
        if rampEndDue(state, now: now) {
            return (
                KeyframeDecision(
                    forceIdr: true, qpFloor: installedFloor(state.qpFloor), scale: 1.0
                ),
                rampEnded(state)
            )
        }
        return (
            KeyframeDecision(forceIdr: false, qpFloor: nil, scale: keyframeScale(state, now: now)),
            state
        )
    case let .accessUnit(bytes, keyframe):
        guard keyframe else {
            return (
                KeyframeDecision(forceIdr: false, qpFloor: nil, scale: keyframeScale(state, now: now)),
                state
            )
        }
        var next = state
        next.lastIdrAt = now
        next.lastIdrBytes = bytes
        // A half-resolution IDR is not comparable with the budget: its bytes are
        // small because of the pixel count, not the floor. Learn nothing from it.
        if let until = state.halfResUntil, now < until {
            return (
                KeyframeDecision(forceIdr: false, qpFloor: nil, scale: keyframeScale(state, now: now)),
                next
            )
        }
        let budget = idrBudgetBytes(targetBitrate: targetBitrate)
        if bytes > budget {
            next.qpFloor = min(state.qpFloor + KEYFRAME_QP_STEP, KEYFRAME_QP_FLOOR_MAX)
        } else if bytes <= Int(Double(budget) * KEYFRAME_UNDER_BUDGET_RATIO) {
            next.qpFloor = max(state.qpFloor - KEYFRAME_QP_DECAY, 0)
        }
        return (
            KeyframeDecision(forceIdr: false, qpFloor: nil, scale: keyframeScale(state, now: now)),
            next
        )
    }
}

/// The QP floor to install, or `nil` when there is nothing to raise to (0 is
/// «no floor», not «force QP 0»).
private func installedFloor(_ floor: Int) -> Int? {
    floor > 0 ? floor : nil
}

private func keyframeScale(_ state: KeyframeState, now: TimeInterval) -> Double {
    if let until = state.halfResUntil, now < until { return 0.5 }
    return 1.0
}

/// Is this the first frame after a half-res span? Then the full-resolution
/// session's first picture must be an IDR: VT's own is floorless, and on resume
/// the session emits a P-frame against pictures from before the hidden span.
private func rampEndDue(_ state: KeyframeState, now: TimeInterval) -> Bool {
    guard let until = state.halfResUntil else { return false }
    return now >= until
}

/// The ramp is over: clear it, so the ramp end is ONE IDR and not a run of them,
/// and so its (full-size) bytes teach the QP floor again.
private func rampEnded(_ state: KeyframeState) -> KeyframeState {
    var next = state
    next.halfResUntil = nil
    return next
}
