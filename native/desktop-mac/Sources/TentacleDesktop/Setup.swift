import AppKit
import ApplicationServices
import CoreGraphics
import Foundation

/// `tentacle-desktop --setup` (D2 B, decision 4): ask the OS to prompt for the
/// two grants and open the two Privacy panes. It NEVER touches TCC storage (no
/// `TCC.db`, no `tccutil reset`): the person toggles, the helper only asks and
/// explains.
///
/// It runs as the DISCLAIMED helper, which is the whole point: the prompt then
/// registers `tentacle-desktop` in System Settings, not the terminal (decision 1).

let SCREEN_RECORDING_PANE =
    "x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture"
let ACCESSIBILITY_PANE =
    "x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility"

/// What a setup run reports, so the caller (and `tentacle desktop setup`) can be
/// honest about what happened without parsing OS state.
struct SetupOutcome: Equatable {
    var screenRecording: Bool
    var accessibility: Bool
    var panesOpened: Int
}

/// The two asks, in order: Screen Recording first (a prompt), Accessibility
/// with its prompt option. Both are cheap and neither toggles anything.
func requestGrants() -> (screenRecording: Bool, accessibility: Bool) {
    let screen = CGRequestScreenCaptureAccess()
    let options = [kAXTrustedCheckOptionPrompt.takeUnretainedValue() as String: true]
    let accessibility = AXIsProcessTrustedWithOptions(options as CFDictionary)
    return (screen, accessibility)
}

/// Open the Privacy panes (best effort: a Mac without the pane URL just prints).
func openPrivacyPanes() -> Int {
    var opened = 0
    for address in [SCREEN_RECORDING_PANE, ACCESSIBILITY_PANE] {
        guard let url = URL(string: address) else { continue }
        if NSWorkspace.shared.open(url) { opened += 1 }
    }
    return opened
}

/// The whole `--setup` run, with its narration on stdout (inherited stdio: this
/// runs outside Ink, the `tentacle voice` precedent).
func runSetup(unisolated: Bool) -> Int32 {
    if unisolated {
        FileHandle.standardError.write(
            Data("tentacle-desktop: \(UNISOLATED_DETAIL) — refusing to ask for grants as the terminal\n".utf8)
        )
        return 1
    }
    out("tentacle-desktop: asking macOS for the two desktop grants…")
    let grants = requestGrants()
    let opened = openPrivacyPanes()
    out("")
    out("Screen Recording: \(grants.screenRecording ? "granted" : "NOT granted")")
    out("Accessibility:    \(grants.accessibility ? "granted" : "NOT granted")")
    out("")
    if opened > 0 {
        out("System Settings is open on the Privacy panes. Toggle `tentacle-desktop` ON in both.")
    } else {
        out("Open System Settings → Privacy & Security → Screen Recording, and → Accessibility,")
        out("and toggle `tentacle-desktop` ON in both.")
    }
    out("Then restart `tentacle daemon` (or open a new session) and run `tentacle desktop status`.")
    return grants.screenRecording && grants.accessibility ? 0 : 1
}

/// One plain stdout line (never inside Ink: setup runs with inherited stdio).
func out(_ line: String) {
    FileHandle.standardOutput.write(Data((line + "\n").utf8))
}
