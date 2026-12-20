import ApplicationServices
import CoreGraphics
import Foundation

/// What the helper can see of the machine, as FACTS (D1: the TS side owns every
/// decision). `probe` reports them once; every op refuses on the same facts, so
/// a grant revoked mid-session stops the next capture instead of half-working.

/// The probe states (`DESKTOP_STATE_CODES` + `ok` on the TS side).
enum ProbeState: String {
    case ok
    case noDesktop = "no_desktop"
    case locked
    case noPermission = "no_permission"
}

/// The session's own facts, IO-free so the state table is testable.
struct SessionFacts: Equatable {
    var onConsole: Bool
    var screenLocked: Bool
}

/// The outcome of one look at the machine.
struct ProbeOutcome: Equatable {
    var state: ProbeState
    var detail: String?
    var screenRecording: Bool
    var accessibility: Bool
    /// fix/desktop-input-monitoring: the third grant. Only the ACTING tools need
    /// it (the event tap), so it never changes `state`: the read-only tools work
    /// without it.
    var inputMonitoring: Bool = false
    /// d3b (O4/O11): the kill switch and the input tap, as they are NOW. Absent
    /// on a D2 helper, which is why the TS schema defaults both to false.
    var controls: ControlFacts = ControlFacts(hotkey: false, inputTap: false)
    /// LV1c (additive): the media sidecar is beside this helper, so it can stream
    /// a leased window. Encoded only when true (an old TS strips it anyway).
    var stream: Bool = false
    /// feat/desktop-live-view-manual (additive): this helper accepts `arm`
    /// kind `view` (a person's view-only token). Encoded only when true; without
    /// it the daemon never offers the phone view.
    var view: Bool = false

    var json: [String: Any] {
        var object: [String: Any] = [
            "protocol": HELPER_PROTOCOL_VERSION,
            "os": "darwin",
            "state": state.rawValue,
            // Decision 3: additive, optional on the TS side, one line per grant
            // in `tentacle desktop status`.
            "grants": [
                "screenRecording": screenRecording,
                "accessibility": accessibility,
                "inputMonitoring": inputMonitoring,
            ],
            // feat/desktop-whole-pc P1: this helper pauses (`pause_show`, Resume and
            // Stop on this Mac) and judges an input by `asking` too.
            "controls": controls.json.merging(["pause": true, "judge": true]) { $1 },
        ]
        if let detail { object["detail"] = detail }
        if stream { object["stream"] = true }
        if view { object["view"] = true }
        return object
    }
}

// `CGSessionCopyCurrentDictionary()`'s keys. MEASURED on macOS 27.2: they are the
// C CONSTANT NAMES, not their values ("kCGSSessionOnConsoleKey", not "OnConsole");
// the locked flag is simply ABSENT on an unlocked screen.
private let onConsoleKey = "kCGSSessionOnConsoleKey"
private let screenLockedKey = "CGSSessionScreenIsLocked"

/// The rows of the table, from raw facts — the part worth a unit test.
func sessionFacts(_ dictionary: [String: Any]?) -> SessionFacts {
    guard let dictionary else { return SessionFacts(onConsole: false, screenLocked: false) }
    let onConsole = (dictionary[onConsoleKey] as? NSNumber)?.boolValue ?? false
    let locked = (dictionary[screenLockedKey] as? NSNumber)?.boolValue ?? false
    return SessionFacts(onConsole: onConsole, screenLocked: locked)
}

/// The state table, in the plan's order: no console session (ssh) → `no_desktop`;
/// screen locked → `locked`; a missing grant → `no_permission` naming which (both
/// are required: decision 3); else `ok`.
func probeState(
    session: SessionFacts,
    screenRecording: Bool,
    accessibility: Bool
) -> (state: ProbeState, detail: String?) {
    if !session.onConsole {
        return (.noDesktop, "no console session")
    }
    if session.screenLocked {
        return (.locked, "the screen is locked")
    }
    if !screenRecording || !accessibility {
        let missing: String
        if !screenRecording && !accessibility {
            missing = "Screen Recording and Accessibility"
        } else if !screenRecording {
            missing = "Screen Recording"
        } else {
            missing = "Accessibility"
        }
        return (.noPermission, missing)
    }
    return (.ok, nil)
}

/// The message every op refuses with when the helper could not take its own
/// identity (decision 1: it never runs attributed to the terminal).
let UNISOLATED_DETAIL = "could not take its own permission identity"

/// One look at this machine. `unisolated` forces `no_permission`: a helper still
/// attributed to the terminal has no grants of its own to report.
///
/// `controls` is passed in by the caller that owns the live controls (the reader
/// thread answers `probe`, the main thread created them); `nil` means "none
/// exist", which is what a test or a `--version`-only run sees.
func liveProbe(unisolated: Bool, controls: ControlFacts? = nil) -> ProbeOutcome {
    let facts = controls ?? ControlFacts(hotkey: false, inputTap: false)
    let screenRecording = CGPreflightScreenCaptureAccess()
    let accessibility = AXIsProcessTrusted()
    let inputMonitoring = inputMonitoringGranted()
    if unisolated {
        return ProbeOutcome(
            state: .noPermission,
            detail: UNISOLATED_DETAIL,
            screenRecording: screenRecording,
            accessibility: accessibility,
            inputMonitoring: inputMonitoring,
            controls: facts
        )
    }
    let session = sessionFacts(CGSessionCopyCurrentDictionary() as? [String: Any])
    let (state, detail) = probeState(
        session: session,
        screenRecording: screenRecording,
        accessibility: accessibility
    )
    return ProbeOutcome(
        state: state,
        detail: detail,
        screenRecording: screenRecording,
        accessibility: accessibility,
        inputMonitoring: inputMonitoring,
        controls: facts,
        stream: SidecarStreamFactory().available,
        view: true
    )
}

/// Refuse an op before it touches the OS, on the same facts `probe` reports.
func requireUsableDesktop(unisolated: Bool) throws -> ProbeOutcome {
    let outcome = liveProbe(unisolated: unisolated)
    switch outcome.state {
    case .ok:
        return outcome
    case .noPermission:
        throw HelperError(
            code: FailureCode.noPermission,
            message: outcome.detail ?? "permission missing"
        )
    case .locked:
        throw HelperError(code: FailureCode.locked, message: "the screen is locked")
    case .noDesktop:
        throw HelperError(code: FailureCode.noDesktop, message: "no console session")
    }
}

/// A failure the wire carries back verbatim (its `code` is the TS side's).
struct HelperError: Error {
    let code: String
    let message: String
    /// `dialog_choice` only (fix/desktop-sheet-dialog D3): what would be pressed,
    /// and how many chords of the request were already posted.
    var choice: DialogChoice?
    var done: Int?
    /// A typed text cut short: how many of its UTF-16 units are done (`postText`).
    var typed: Int?
    /// A name field's last newline is Return: it was NOT pressed (a Stop fell
    /// between the name and its Return).
    var returnLeft: Bool?
}
