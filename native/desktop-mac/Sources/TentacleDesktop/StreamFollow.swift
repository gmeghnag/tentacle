import CoreGraphics
import Foundation

/// A live view follows its window: when the window's pixel size changes (a resize, or a
/// move to a display of another scale) the capture and the encoder are re-sized, so the
/// picture never keeps black borders (fix/live-view-margins).
///
/// What the follower knows between two looks. Carried by the caller, never global.
struct FollowState: Equatable {
    /// The size seen last time that differs from the applied one, and since when.
    var pending: CGSize?
    var since: TimeInterval = 0
    /// When a re-size was last applied (a drag is not a storm of reconfigurations).
    var lastApplied: TimeInterval = -.infinity
}

enum FollowDecision: Equatable {
    case keep
    case apply(CGSize)
}

/// A window must hold its new size this long before the stream follows it.
let FOLLOW_SETTLE_SECONDS = 0.4
/// At most one re-size per this span, however the window moves.
let FOLLOW_MIN_INTERVAL_SECONDS = 1.5

/// Pure: `applied` is the size the encoder runs, `wanted` what the window's frame means
/// now (`targetPixelSize` with its display's scale).
func followDecision(
    applied: CGSize, wanted: CGSize, state: FollowState, now: TimeInterval,
    settle: TimeInterval = FOLLOW_SETTLE_SECONDS, minInterval: TimeInterval = FOLLOW_MIN_INTERVAL_SECONDS
) -> (FollowDecision, FollowState) {
    var next = state
    guard wanted != applied, wanted.width >= 1, wanted.height >= 1 else {
        next.pending = nil
        return (.keep, next)
    }
    if state.pending != wanted {
        // Still moving (or just changed): wait for it to hold still.
        next.pending = wanted
        next.since = now
        return (.keep, next)
    }
    guard now - state.since >= settle, now - state.lastApplied >= minInterval else { return (.keep, next) }
    next.pending = nil
    next.lastApplied = now
    return (.apply(wanted), next)
}

/// The window's frame now (points, top-left space), from the window list; nil = gone.
func currentWindowFrame(_ windowID: CGWindowID) -> CGRect? {
    guard
        let rows = CGWindowListCopyWindowInfo([.optionIncludingWindow], windowID) as? [[String: Any]],
        let bounds = rows.first?[kCGWindowBounds as String] as? NSDictionary
    else { return nil }
    return CGRect(dictionaryRepresentation: bounds)
}

enum FrameAdmission: Equatable {
    case accept, drop
    /// Of the size being switched to: kept for the first picture after the switch.
    case hold
}

/// Pure: which frame may reach an encoder. While a re-size is under way nothing is
/// encoded (the encoder still has the old size); afterwards only frames of `fullSize`
/// (some of the old size are still queued).
func frameAdmission(size: CGSize, fullSize: CGSize, resizeTarget: CGSize?, strict: Bool) -> FrameAdmission {
    if let resizeTarget { return size == resizeTarget ? .hold : .drop }
    if strict, size != fullSize { return .drop }
    return .accept
}
