import AppKit
import ApplicationServices
import Foundation

/// Where a window is that no screen shows (docs/feat/desktop-whole-pc.md, P3). macOS lists
/// it all the same, with one flag for every reason, and accessibility does not list a
/// window of another Space at all.
enum OffScreen: String {
    case minimized
    /// Its app is hidden (cmd+H).
    case hidden
    /// On another Space: another desktop, or another app's full screen is in front.
    case space
    /// Nobody can say: mostly a window its app never showed.
    case unknown
}

/// On which Spaces a window is. A window its app never showed is on none.
struct SpacesOfWindow: Equatable {
    var current = false
    var other = false
}

func offScreen(
    appHidden: Bool, spaces: SpacesOfWindow?, minimized: () -> Bool
) -> OffScreen {
    if appHidden { return .hidden }
    if let spaces, !spaces.current { return spaces.other ? .space : .unknown }
    return minimized() ? .minimized : .unknown
}

/// Why no screen shows this window now.
func offScreen(_ window: WindowFact, minimized: () -> Bool) -> OffScreen {
    offScreen(
        appHidden: NSRunningApplication(processIdentifier: window.pid)?.isHidden == true,
        spaces: CGWindowID(window.id).flatMap(spacesOf), minimized: minimized
    )
}

/// How long one app may take to say which of its windows are minimized: the list has 5 s.
private let MINIMIZED_TIMEOUT_SECONDS: Float = 0.25

/// The minimized windows of one app, by number.
func minimizedWindows(_ pid: pid_t) -> Set<CGWindowID> {
    let application = AXUIElementCreateApplication(pid)
    AXUIElementSetMessagingTimeout(application, MINIMIZED_TIMEOUT_SECONDS)
    var value: CFTypeRef?
    guard
        AXUIElementCopyAttributeValue(application, kAXWindowsAttribute as CFString, &value) == .success,
        let windows = value as? [Any], let numberOf = axWindowNumberFunction()
    else { return [] }
    var found: Set<CGWindowID> = []
    for window in windows.compactMap({ asAXElement($0 as CFTypeRef) }) where isMinimized(window) {
        var number: CGWindowID = 0
        if numberOf(window, &number) == .success { found.insert(number) }
    }
    return found
}

func isMinimized(_ window: AXUIElement) -> Bool {
    var value: CFTypeRef?
    return AXUIElementCopyAttributeValue(window, kAXMinimizedAttribute as CFString, &value) == .success
        && (value as? NSNumber)?.boolValue == true
}

// MARK: - the window server's own answer

private typealias ConnectionFn = @convention(c) () -> Int32
private typealias SpacesFn = @convention(c) (Int32, Int32, CFArray) -> Unmanaged<CFArray>?

private func symbol<Function>(_ name: String, _ type: Function.Type) -> Function? {
    dlsym(UnsafeMutableRawPointer(bitPattern: -2), name).map { unsafeBitCast($0, to: type) }
}

private let connection = symbol("CGSMainConnectionID", ConnectionFn.self)
private let spacesForWindows = symbol("CGSCopySpacesForWindows", SpacesFn.self)

/// Read only, and not public: `nil` when this macOS does not export it, and then a window
/// on another Space is `unknown`. Masks measured on macOS 27.3 (2026-12-19).
func spacesOf(_ window: CGWindowID) -> SpacesOfWindow? {
    guard let connection, let spacesForWindows else { return nil }
    let on = { (mask: Int32) -> Bool in
        let found = spacesForWindows(connection(), mask, [NSNumber(value: window)] as CFArray)
        return ((found?.takeRetainedValue() as? [Any])?.isEmpty ?? true) == false
    }
    return SpacesOfWindow(current: on(5), other: on(6))
}
