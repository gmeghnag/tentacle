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
    let regular = regularRunningApps()
    // One lookup per process, not per window (a Mac lists well over a hundred).
    var hosts: [pid_t: RunningAppFact?] = [:]
    var identities: [pid_t: [String: Any]] = [:]
    let identityJSON = { (pid: pid_t) -> [String: Any] in
        let known = identities[pid] ?? identityOfProcess(pid).json
        identities[pid] = known
        return known
    }
    var windows: [[String: Any]] = []
    for window in content.windows {
        // Layer 0 is an ordinary application window: menus, panels, the Dock and
        // overlays live above it and are not what a person means by "a window".
        guard window.windowLayer == 0 else { continue }
        guard window.owningApplication?.processID != getpid() else { continue }
        var row = ownedReply(
            window: window.windowID,
            app: window.owningApplication?.applicationName,
            identity: window.owningApplication.map { identityJSON($0.processID) } ?? [:]
        )
        row["id"] = row.removeValue(forKey: "window")
        row["title"] = window.title ?? ""
        row["bounds"] = boundsJSON(window.frame)
        row["focused"] = focused != nil && window.windowID == focused
        row["minimized"] = !window.isOnScreen
        if let pid = window.owningApplication?.processID {
            let host = hosts[pid] ?? hostOfProcess(pid, regularApps: regular)
            hosts[pid] = host
            if let host { row["host"] = hostReply(host, identity: identityJSON(host.pid)) }
        }
        windows.append(row)
    }
    return ["windows": windows, "displays": displaysJSON()]
}

/// What every reply about a window says of its owner. The identity is not
/// optional: without it the TS side refuses the window.
func ownedReply(window: CGWindowID, app: String?, identity: [String: Any]) -> [String: Any] {
    ["window": String(window), "app": app ?? "", "identity": identity]
}

/// A panel's `host`, with its own identity.
func hostReply(_ host: RunningAppFact, identity: [String: Any]) -> [String: Any] {
    ["app": host.name, "identity": identity]
}

/// The app whose window is frontmost, by its `CGWindowID` (AX, through the same
/// SPI the tree walk uses). `nil` when AX cannot say — then nothing is focused.
func focusedWindowID() -> CGWindowID? {
    guard let front = NSWorkspace.shared.frontmostApplication else { return nil }
    let application = AXUIElementCreateApplication(front.processIdentifier)
    return resolveFocus(
        window: windowNumber(of: application, kAXFocusedWindowAttribute),
        element: { focusedElementWindowID(front.processIdentifier) }
    )
}

/// The focused window, or the window of the focused element when the app names
/// no focused window (Finder while its inline rename field is open: raising the
/// window then would close the field). A known focused window always wins.
func resolveFocus(window: CGWindowID?, element: () -> CGWindowID?) -> CGWindowID? {
    window ?? element()
}

/// The window that holds the app's focused element, `nil` when AX cannot say.
private func focusedElementWindowID(_ pid: pid_t) -> CGWindowID? {
    let application = AXUIElementCreateApplication(pid)
    AXUIElementSetMessagingTimeout(application, AX_MESSAGING_TIMEOUT_SECONDS)
    var value: CFTypeRef?
    guard
        AXUIElementCopyAttributeValue(application, kAXFocusedUIElementAttribute as CFString, &value)
            == .success,
        let element = asAXElement(value)
    else { return nil }
    AXUIElementSetMessagingTimeout(element, AX_MESSAGING_TIMEOUT_SECONDS)
    return windowNumber(of: element, kAXWindowAttribute)
        ?? windowNumber(of: element, kAXTopLevelUIElementAttribute)
}

/// The `CGWindowID` of the window an element's attribute names, `nil` when AX
/// cannot say.
private func windowNumber(of element: AXUIElement, _ attribute: String) -> CGWindowID? {
    var value: CFTypeRef?
    guard
        AXUIElementCopyAttributeValue(element, attribute as CFString, &value) == .success,
        let window = asAXElement(value),
        let numberOf = axWindowNumberFunction()
    else { return nil }
    var number: CGWindowID = 0
    guard numberOf(window, &number) == .success else { return nil }
    return number
}

/// The frame of ONE app's AX focused window, `nil` when AX cannot say.
func focusedWindowFrame(_ pid: pid_t) -> CGRect? {
    let application = AXUIElementCreateApplication(pid)
    AXUIElementSetMessagingTimeout(application, AX_MESSAGING_TIMEOUT_SECONDS)
    var value: CFTypeRef?
    guard
        AXUIElementCopyAttributeValue(application, kAXFocusedWindowAttribute as CFString, &value)
            == .success,
        let element = asAXElement(value)
    else { return nil }
    return frameOf(element)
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

// MARK: - service-owned panels

/// A running app a service's window can belong to.
struct RunningAppFact: Equatable {
    var name: String
    var pid: pid_t
}

/// The app a macOS system service works for. An open/save panel is its own
/// process, named «Open and Save Panel Service (Host)». Only an Apple service
/// under the SIP-protected `/System/` may claim a host, and only when exactly
/// ONE regular running app has that name; anything else has no host.
func serviceHost(
    name: String,
    bundleID: String?,
    bundlePath: String?,
    regularApps: [RunningAppFact]
) -> RunningAppFact? {
    guard
        let bundleID, bundleID.hasPrefix("com.apple."),
        let bundlePath, bundlePath.hasPrefix("/System/")
    else { return nil }
    let named = regularApps.filter { app in
        let suffix = " (\(app.name))"
        return name.hasSuffix(suffix) && name.count > suffix.count
    }
    return named.count == 1 ? named.first : nil
}

/// `serviceHost` on a live process, as AppKit describes it (the CG owner name
/// has no «(Host)» suffix, so both sides read this one).
func hostOfProcess(_ pid: pid_t, regularApps: [RunningAppFact]) -> RunningAppFact? {
    guard let process = NSRunningApplication(processIdentifier: pid) else { return nil }
    return serviceHost(
        name: process.localizedName ?? "",
        bundleID: process.bundleIdentifier,
        bundlePath: process.bundleURL?.path,
        regularApps: regularApps
    )
}

/// The apps a person sees in the Dock, by localized name.
func regularRunningApps() -> [RunningAppFact] {
    NSWorkspace.shared.runningApplications.compactMap { app -> RunningAppFact? in
        guard app.activationPolicy == .regular, let name = app.localizedName else { return nil }
        return RunningAppFact(name: name, pid: app.processIdentifier)
    }
}

/// Does the keyboard reach this window? Either it is the focused one, or it is a
/// service-owned panel whose host is frontmost AND that host's focused window has
/// exactly this frame, or its app (or host) is frontmost with a sheet of this very
/// window focused (`sheetFocused`). Anything unknown is «no».
func keyboardReaches(
    window: CGWindowID,
    frame: CGRect,
    hostPid: pid_t?,
    focused: CGWindowID?,
    frontPid: pid_t?,
    ownerPid: pid_t? = nil,
    hostFocusedFrame: (pid_t) -> CGRect?,
    sheetFocused: (pid_t) -> Bool = { _ in false }
) -> Bool {
    if focused == window { return true }
    if let frontPid, frontPid == ownerPid || frontPid == hostPid, sheetFocused(frontPid) {
        return true
    }
    guard let hostPid, frontPid == hostPid, let hostFrame = hostFocusedFrame(hostPid)
    else { return false }
    return closeEnough(hostFrame, frame)
}

/// A capture API failure: a revoked grant is `no_permission` (the TS side turns
/// it into a refusal), anything else is the helper's own `internal`.
func captureFailure(_ error: Error) -> HelperError {
    if !CGPreflightScreenCaptureAccess() {
        return HelperError(code: FailureCode.noPermission, message: "Screen Recording")
    }
    return HelperError(code: FailureCode.internalError, message: "\(error)")
}
