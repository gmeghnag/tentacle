import AppKit
import ApplicationServices
import CoreGraphics
import Foundation

/// The acting ops' OS side (d3b S4): focus, close, launch, clipboard — and the
/// two facts every op re-checks first (the window's frame, the focused field).
///
/// Each function is one op's body. The token, the `moved` rule, the hit test and
/// the latch belong to the caller (`main.swift`), which is where the ORDER of
/// the checks is decided and can be read in one place.

// MARK: - window facts

/// One window as the acting ops need it: its owner, frame and title, all read
/// from `CGWindowListCopyWindowInfo` (no ScreenCaptureKit round trip, so an
/// action does not wait on a capture).
struct WindowFact {
    var id: String
    var pid: pid_t
    var app: String
    var title: String
    var frame: CGRect
    /// The app a service-owned panel works for (`serviceHost`), if any.
    var hostPid: pid_t? = nil
}

/// The on-screen windows, front to back, layer 0 (ordinary app windows) only and
/// never the helper's own. This is what the ACTING ops read (a window to focus,
/// close or type into); the hit test is `windowFrames` and keeps every layer.
func windowFacts() -> [WindowFact] {
    let options: CGWindowListOption = [.optionOnScreenOnly, .excludeDesktopElements]
    guard let raw = CGWindowListCopyWindowInfo(options, kCGNullWindowID) as? [[String: Any]]
    else { return [] }
    let own = getpid()
    return raw.compactMap { windowFact(fromRow: $0, ownPid: own) }
}

/// Parses a `CGRect` from CoreGraphics' own bounds dictionary (keys `X`, `Y`,
/// `Width`, `Height` — what `kCGWindowBounds` holds). NOT the wire parser:
/// `rectFromBounds` reads the request's `x/y/w/h`; the two must not be merged.
func rectFromCGBounds(_ object: [String: Any]?) -> CGRect? {
    guard let object else { return nil }
    return CGRect(dictionaryRepresentation: object as CFDictionary)
}

/// One `CGWindowListCopyWindowInfo` row as an acting-op window: layer 0, not
/// the helper's own (`ownPid`), with a parseable frame; host left unset.
func windowFact(fromRow row: [String: Any], ownPid: pid_t) -> WindowFact? {
    guard
        let number = (row[kCGWindowNumber as String] as? NSNumber)?.uint32Value,
        let pid = (row[kCGWindowOwnerPID as String] as? NSNumber)?.int32Value,
        pid != ownPid,
        let layer = (row[kCGWindowLayer as String] as? NSNumber)?.intValue,
        layer == 0,
        let frame = rectFromCGBounds(row[kCGWindowBounds as String] as? [String: Any])
    else { return nil }
    return WindowFact(
        id: String(number),
        pid: pid_t(pid),
        app: row[kCGWindowOwnerName as String] as? String ?? "",
        title: row[kCGWindowName as String] as? String ?? "",
        frame: frame
    )
}

/// One row as a hit-test frame: every layer, the helper's own windows included.
func windowFrame(fromRow row: [String: Any]) -> WindowFrame? {
    guard
        let number = (row[kCGWindowNumber as String] as? NSNumber)?.uint32Value,
        let layer = (row[kCGWindowLayer as String] as? NSNumber)?.intValue,
        let frame = rectFromCGBounds(row[kCGWindowBounds as String] as? [String: Any])
    else { return nil }
    return WindowFrame(id: String(number), frame: frame, layer: layer)
}

/// The one window an op names, with its host (asked for that process only).
func windowFact(_ id: String) -> WindowFact? {
    guard var fact = windowFacts().first(where: { $0.id == id }) else { return nil }
    fact.hostPid = hostOfProcess(fact.pid, regularApps: regularRunningApps())?.pid
    return fact
}

/// A window's AX element: asked of its owner, then of the host app when a
/// service owns it.
func findWindowElement(
    owner: pid_t,
    host: pid_t?,
    id: CGWindowID,
    fallbackTitle: String,
    fallbackFrame: CGRect
) -> AXUIElement? {
    for pid in [owner, host].compactMap({ $0 }) {
        let application = AXUIElementCreateApplication(pid)
        AXUIElementSetMessagingTimeout(application, AX_MESSAGING_TIMEOUT_SECONDS)
        let element = findWindowElement(
            application,
            id: id,
            fallbackTitle: fallbackTitle,
            fallbackFrame: fallbackFrame
        )
        if let element { return element }
    }
    return nil
}

/// The hit test's view of the screen: EVERY on-screen window, front to back —
/// any layer, the helper's own windows included. Whatever is frontmost at a
/// point is what a click reaches, so nothing may be filtered out here: a
/// notification banner, another app's floating panel, the Dock, the indicator
/// and its open menu are all things the model must never click through.
func windowFrames() -> [WindowFrame] {
    let options: CGWindowListOption = [.optionOnScreenOnly, .excludeDesktopElements]
    guard let raw = CGWindowListCopyWindowInfo(options, kCGNullWindowID) as? [[String: Any]]
    else { return [] }
    return raw.compactMap(windowFrame(fromRow:))
}

/// Is the app's focused field a password field? (The second refusal; Secure
/// Event Input is checked on its own.)
func focusedFieldIsPassword(_ pid: pid_t) -> Bool {
    let application = AXUIElementCreateApplication(pid)
    AXUIElementSetMessagingTimeout(application, AX_MESSAGING_TIMEOUT_SECONDS)
    var value: CFTypeRef?
    guard
        AXUIElementCopyAttributeValue(
            application,
            kAXFocusedUIElementAttribute as CFString,
            &value
        ) == .success,
        let element = asAXElement(value)
    else { return false }
    let role = stringAttribute(element, kAXRoleAttribute) ?? ""
    let subrole = stringAttribute(element, kAXSubroleAttribute) ?? ""
    return role == "AXSecureTextField" || subrole == "AXSecureTextField"
}

// MARK: - focus

/// Bring the window to the front and give it the keyboard, the way clicking its
/// title bar does: `AXRaise` on the window, then activate its app.
func focusResult(window: String, expect: CGRect?) throws -> [String: Any] {
    guard let fact = windowFact(window) else {
        throw HelperError(code: FailureCode.noSuchWindow, message: "window \(window) is gone")
    }
    if frameMoved(expect: expect, actual: fact.frame) {
        throw HelperError(
            code: FailureCode.moved,
            message: "the window moved or resized since its screenshot"
        )
    }
    try raiseWindow(fact)
    return ["window": fact.id, "app": fact.app]
}

/// `AXRaise` + main + activate its app (fix/desktop-background-windows D1: also
/// what an `input` does by itself when its window is not in front). Posts no
/// CGEvent, so the tap never reads it as the person.
func raiseWindow(_ fact: WindowFact) throws {
    guard let number = CGWindowID(fact.id) else {
        throw HelperError(code: FailureCode.noSuchWindow, message: "not a window id: \(fact.id)")
    }
    guard
        let element = findWindowElement(
            owner: fact.pid,
            host: fact.hostPid,
            id: number,
            fallbackTitle: fact.title,
            fallbackFrame: fact.frame
        )
    else {
        throw HelperError(code: FailureCode.noSuchWindow, message: "window \(fact.id) has no AX window")
    }
    AXUIElementPerformAction(element, kAXRaiseAction as CFString)
    AXUIElementSetAttributeValue(
        element,
        kAXMainAttribute as CFString,
        kCFBooleanTrue
    )
    // Activating a view service does nothing: its host is the app to bring up.
    NSRunningApplication(processIdentifier: fact.hostPid ?? fact.pid)?.activate()
}

// MARK: - close

/// Press the window's own close button (so the app may ask to save) — never a
/// ⌘W chord, which would close whatever happens to be frontmost.
func closeResult(window: String) throws -> [String: Any] {
    guard let fact = windowFact(window) else {
        throw HelperError(code: FailureCode.noSuchWindow, message: "window \(window) is gone")
    }
    guard let number = CGWindowID(fact.id) else {
        throw HelperError(code: FailureCode.noSuchWindow, message: "not a window id: \(window)")
    }
    guard
        let element = findWindowElement(
            owner: fact.pid,
            host: fact.hostPid,
            id: number,
            fallbackTitle: fact.title,
            fallbackFrame: fact.frame
        )
    else {
        throw HelperError(code: FailureCode.noSuchWindow, message: "window \(window) has no AX window")
    }
    var button: CFTypeRef?
    guard
        AXUIElementCopyAttributeValue(element, kAXCloseButtonAttribute as CFString, &button)
            == .success,
        let closeButton = asAXElement(button)
    else {
        throw HelperError(
            code: FailureCode.badRequest,
            message: "window \(window) has no close button"
        )
    }
    AXUIElementPerformAction(closeButton, kAXPressAction as CFString)
    return ["window": fact.id, "app": fact.app]
}

// MARK: - launch

/// An app by bundle id or name, as a URL. Only `/Applications`,
/// `/System/Applications` and `~/Applications`, never a path the model typed.
func applicationURL(_ app: String) -> URL? {
    let workspace = NSWorkspace.shared
    if app.contains("."), !app.contains("/"),
       let byId = workspace.urlForApplication(withBundleIdentifier: app)
    {
        return byId
    }
    let name = app.hasSuffix(".app") ? app : "\(app).app"
    let directories: [URL] = [
        URL(fileURLWithPath: "/Applications"),
        URL(fileURLWithPath: "/System/Applications"),
        URL(fileURLWithPath: "/System/Applications/Utilities"),
        FileManager.default.homeDirectoryForCurrentUser.appendingPathComponent("Applications"),
    ]
    for directory in directories {
        let candidate = directory.appendingPathComponent(name)
        if FileManager.default.fileExists(atPath: candidate.path) { return candidate }
    }
    // A nested app (`/Applications/Utilities/Terminal.app`) a person would call
    // by name: one level down, by hand, keeps the search bounded.
    for directory in directories {
        let entries = (try? FileManager.default.contentsOfDirectory(
            at: directory,
            includingPropertiesForKeys: nil
        )) ?? []
        for entry in entries {
            let candidate = entry.appendingPathComponent(name)
            if FileManager.default.fileExists(atPath: candidate.path) { return candidate }
        }
    }
    return nil
}

/// Launch an app, argv as an ARRAY (never a shell string), and report its pid.
func launchResult(app: String, args: [String]) async throws -> [String: Any] {
    guard let url = applicationURL(app) else {
        throw HelperError(code: FailureCode.badRequest, message: "no app named \(app)")
    }
    let configuration = NSWorkspace.OpenConfiguration()
    configuration.arguments = args
    do {
        let running = try await NSWorkspace.shared.openApplication(
            at: url,
            configuration: configuration
        )
        // fix/desktop-background-windows D6: the RUNNING app's name — what its
        // windows are listed under — whatever spelling launched it.
        var reply: [String: Any] = ["app": app, "pid": Int(running.processIdentifier)]
        if let name = running.localizedName, !name.isEmpty { reply["name"] = name }
        return reply
    } catch {
        throw HelperError(code: FailureCode.internalError, message: "launch failed: \(error)")
    }
}

// MARK: - clipboard

/// The pasteboard's text. Untrusted by definition (any app put it there): the TS
/// side frames it as such.
func clipboardReadResult() async -> [String: Any] {
    let text = await MainActor.run {
        NSPasteboard.general.string(forType: .string) ?? ""
    }
    return ["text": text]
}

func clipboardWriteResult(text: String) async throws -> [String: Any] {
    let written = await MainActor.run { () -> Bool in
        let pasteboard = NSPasteboard.general
        pasteboard.clearContents()
        return pasteboard.setString(text, forType: .string)
    }
    guard written else {
        throw HelperError(code: FailureCode.internalError, message: "the pasteboard refused it")
    }
    return ["text": text]
}
