import AppKit
import ApplicationServices
import CoreGraphics
import ScreenCaptureKit

/// The window list, from ScreenCaptureKit's `SCShareableContent`. The helper
/// reports FACTS (ids, app names, frames, focus); every judgement — which window
/// the model may see, whether it is a browser, `neverCapture` — stays on the TS
/// side (D1: "the helper only reports facts about the machine").

func windowsResult(unisolated: Bool) async throws -> [String: Any] {
    _ = try requireUsableDesktop(unisolated: unisolated)
    let content: SCShareableContent
    do {
        content = try await SCShareableContent.excludingDesktopWindows(
            true,
            onScreenWindowsOnly: false
        )
    } catch {
        throw captureFailure(error)
    }
    let focused = focusedWindowID()
    var windows: [[String: Any]] = []
    for window in content.windows {
        // Layer 0 is an ordinary application window: menus, panels, the Dock and
        // overlays live above it and are not what a person means by "a window".
        guard window.windowLayer == 0 else { continue }
        guard window.owningApplication?.processID != getpid() else { continue }
        windows.append([
            "id": String(window.windowID),
            "app": window.owningApplication?.applicationName ?? "",
            "title": window.title ?? "",
            "bounds": boundsJSON(window.frame),
            "focused": focused != nil && window.windowID == focused,
            "minimized": !window.isOnScreen,
        ])
    }
    return ["windows": windows, "displays": displaysJSON()]
}

/// The app whose window is frontmost, by its `CGWindowID` (AX, through the same
/// SPI the tree walk uses). `nil` when AX cannot say — then nothing is focused.
func focusedWindowID() -> CGWindowID? {
    guard let front = NSWorkspace.shared.frontmostApplication else { return nil }
    let application = AXUIElementCreateApplication(front.processIdentifier)
    var value: CFTypeRef?
    guard
        AXUIElementCopyAttributeValue(application, kAXFocusedWindowAttribute as CFString, &value)
            == .success,
        let element = asAXElement(value),
        let windowNumber = axWindowNumberFunction()
    else { return nil }
    var number: CGWindowID = 0
    guard windowNumber(element, &number) == .success else { return nil }
    return number
}

/// A rectangle in global points (`SCWindow.frame` is already top-left based,
/// which is the space `CGWindowListCopyWindowInfo` reports too).
func boundsJSON(_ rect: CGRect) -> [String: Double] {
    [
        "x": Double(rect.origin.x),
        "y": Double(rect.origin.y),
        "w": Double(rect.size.width),
        "h": Double(rect.size.height),
    ]
}

/// The displays and their backing scale — the tool needs the scale to reason
/// about pixel sizes, and a Retina window is 2× its point frame.
func displaysJSON() -> [[String: Any]] {
    let mainHeight = NSScreen.screens.first?.frame.height ?? 0
    return NSScreen.screens.compactMap { screen -> [String: Any]? in
        let key = NSDeviceDescriptionKey("NSScreenNumber")
        guard let number = screen.deviceDescription[key] as? NSNumber else { return nil }
        let frame = screen.frame
        return [
            "id": String(number.uint32Value),
            // NSScreen is bottom-left based; the wire's space is top-left based.
            "bounds": [
                "x": Double(frame.origin.x),
                "y": Double(mainHeight - frame.maxY),
                "w": Double(frame.size.width),
                "h": Double(frame.size.height),
            ],
            "scale": Double(screen.backingScaleFactor),
        ]
    }
}

/// A capture API failure: a revoked grant is `no_permission` (the TS side turns
/// it into a refusal), anything else is the helper's own `internal`.
func captureFailure(_ error: Error) -> HelperError {
    if !CGPreflightScreenCaptureAccess() {
        return HelperError(code: FailureCode.noPermission, message: "Screen Recording")
    }
    return HelperError(code: FailureCode.internalError, message: "\(error)")
}
