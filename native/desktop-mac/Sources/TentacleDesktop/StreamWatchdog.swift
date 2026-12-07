import Foundation

/// Premise A as a decision function (docs/feat/live-lv1.md LV1a step 4, from
/// E9's `checkHidden`): the stream exists only while the leased window is
/// actually visible. Pure — the OS facts come in, the decision goes out — so
/// every rule below is pinned without a Screen Recording grant.
///
/// Rules, in order:
/// 1. the OS says the stream itself stopped or suspended → `hidden`, at once
///    (a fact, not an inference);
/// 2. no frame for ≥ `STREAM_HIDDEN_AFTER_MS` **and** (the screen is locked or
///    the window is not on screen) → `hidden` with that reason;
/// 3. out of `hidden`, the first `complete` frame → `visible(resumeIdr: true)`
///    (the receiver lost the tail, so start again with an IDR);
/// 4. otherwise `noChange` — a window that is still on screen but static is
///    NEVER hidden: the constant-rate repeat keeps the receiver alive.

/// What the stream told us about the last frame it produced (`SCStreamFrameInfo.status`).
enum StreamFrameStatus: String, Equatable {
    case complete, idle, blank, suspended, stopped, started, unknown
}

/// Why the leased window is not being streamed.
enum StreamHiddenReason: String, Equatable {
    case windowHidden = "window-hidden"
    case screenLocked = "screen-locked"
    /// The stream reported `suspended` (the system paused capture).
    case suspended
    /// The stream reported `stopped` (it will not resume by itself).
    case stopped
}

enum StreamVisibility: Equatable {
    case visible
    case hidden(StreamHiddenReason)
}

enum WatchdogDecision: Equatable {
    /// Encode and send. `resumeIdr` forces a keyframe: this is the first
    /// visible frame after a hidden span.
    case visible(resumeIdr: Bool)
    case hidden(StreamHiddenReason)
    /// Nothing changed: keep doing what we were doing (no event, no re-encode).
    case noChange
}

struct StreamFacts: Equatable {
    /// The state the last decision left us in; `.visible` before the first frame.
    var current: StreamVisibility = .visible
    var msSinceLastFrame: Int = 0
    var windowOnScreen: Bool = true
    var screenLocked: Bool = false
    var lastFrameStatus: StreamFrameStatus = .complete
}

/// The staleness that makes «no pixels» mean «hidden» rather than «static».
let STREAM_HIDDEN_AFTER_MS = 250

func streamWatchdog(_ facts: StreamFacts) -> WatchdogDecision {
    if let reason = streamStatusReason(facts.lastFrameStatus) {
        return hiding(reason, from: facts.current)
    }
    if facts.msSinceLastFrame >= STREAM_HIDDEN_AFTER_MS {
        if facts.screenLocked {
            return hiding(.screenLocked, from: facts.current)
        }
        if !facts.windowOnScreen {
            return hiding(.windowHidden, from: facts.current)
        }
    }
    if case .hidden = facts.current, facts.lastFrameStatus == .complete {
        return .visible(resumeIdr: true)
    }
    return .noChange
}

private func streamStatusReason(_ status: StreamFrameStatus) -> StreamHiddenReason? {
    switch status {
    case .stopped: return .stopped
    case .suspended: return .suspended
    default: return nil
    }
}

/// The constant-rate rule (the LG rule, eval `:623`): a visible stream whose last
/// submit is a frame interval old re-submits its last frame, so a static window
/// keeps the receiver fed. Hidden ⇒ never (nothing is encoded while hidden).
func streamRepeatDue(_ visibility: StreamVisibility, msSinceLastSubmit: Int, fps: Int) -> Bool {
    guard visibility == .visible, fps > 0 else { return false }
    return msSinceLastSubmit >= 1000 / fps
}

/// One event per transition: the same reason twice is not news.
private func hiding(
    _ reason: StreamHiddenReason,
    from current: StreamVisibility
) -> WatchdogDecision {
    current == .hidden(reason) ? .noChange : .hidden(reason)
}
