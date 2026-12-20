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
    /// 0 is an ordinary app window.
    var layer = 0
    /// Is it drawn on a screen now? Not when minimized, hidden, or on another Space.
    var onScreen = true
    /// The app a service-owned panel works for (`serviceHost`), if any.
    var hostPid: pid_t? = nil
}

/// The on-screen windows, front to back, layer 0 (ordinary app windows) only and
/// never the helper's own. This is what the ACTING ops read (a window to focus,
/// close or type into); the hit test is `clickReceiver`, over every layer.
func windowFacts() -> [WindowFact] {
    windowList([.optionOnScreenOnly, .excludeDesktopElements], windowFact(fromRow:ownPid:))
}

/// Every window of every app, on screen or not, in every layer, never the helper's own:
/// what the READING ops go by. The window server answers it, so no list and no check waits
/// for the capture service (docs/feat/desktop-whole-pc.md, P2).
func allWindowFacts() -> [WindowFact] {
    windowList([.optionAll, .excludeDesktopElements], windowRow)
}

private func windowList(
    _ options: CGWindowListOption, _ fact: ([String: Any], pid_t) -> WindowFact?
) -> [WindowFact] {
    guard let raw = CGWindowListCopyWindowInfo(options, kCGNullWindowID) as? [[String: Any]]
    else { return [] }
    let own = getpid()
    return raw.compactMap { fact($0, own) }
}

/// The window a reading op names, on screen or not.
func listedWindow(_ window: String) throws -> (CGWindowID, WindowFact) {
    guard let wanted = CGWindowID(window) else {
        throw HelperError(code: FailureCode.noSuchWindow, message: "not a window id: \(window)")
    }
    guard let fact = allWindowFacts().first(where: { $0.id == String(wanted) }) else {
        throw HelperError(code: FailureCode.noSuchWindow, message: "window \(window) is gone")
    }
    return (wanted, fact)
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
    windowRow(row, ownPid: ownPid).flatMap { $0.layer == 0 ? $0 : nil }
}

/// The same of any layer.
func windowRow(_ row: [String: Any], ownPid: pid_t) -> WindowFact? {
    guard
        let number = (row[kCGWindowNumber as String] as? NSNumber)?.uint32Value,
        let pid = (row[kCGWindowOwnerPID as String] as? NSNumber)?.int32Value,
        pid != ownPid,
        let layer = (row[kCGWindowLayer as String] as? NSNumber)?.intValue,
        let frame = rectFromCGBounds(row[kCGWindowBounds as String] as? [String: Any])
    else { return nil }
    return WindowFact(
        id: String(number),
        pid: pid_t(pid),
        app: row[kCGWindowOwnerName as String] as? String ?? "",
        title: row[kCGWindowName as String] as? String ?? "",
        frame: frame,
        layer: layer,
        onScreen: (row[kCGWindowIsOnscreen as String] as? NSNumber)?.boolValue ?? false
    )
}

/// The one window an op names, with its host (asked for that process only).
/// `offScreen`: also one that no screen shows now.
func windowFact(_ id: String, offScreen: Bool = false) -> WindowFact? {
    let facts = offScreen ? allWindowFacts().filter { $0.layer == 0 } : windowFacts()
    guard var fact = facts.first(where: { $0.id == id }) else { return nil }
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

/// The number of the window that would receive a click at this wire point, over
/// every layer and app: the system's own hit test, so a window that lets clicks
/// through is not an answer. `nil` without a screen.
@MainActor
func clickReceiver(_ point: CGPoint) -> Int? {
    guard let primary = NSScreen.screens.first else { return nil }
    return NSWindow.windowNumber(
        at: appKitPoint(point, primaryHeight: primary.frame.height),
        belowWindowWithWindowNumber: 0
    )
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

/// How long a window may take to come back to the screen: a change of Space is an
/// animation, and an app may be slow to answer. By the clock: one look alone can take
/// 60 ms, and 80 of them made 6.5 s (measured).
let BRING_BACK_SECONDS: TimeInterval = 2

/// Bring the window to the front and give it the keyboard, the way clicking its
/// title bar does: `AXRaise` on the window, then activate its app. A window that no
/// screen shows is brought back first (`waysBack`); this is the one op that takes the
/// person to another Space. `stillArmed` is asked between its steps: a pause or a stop
/// meanwhile refuses the rest. The wait itself is not cut short.
func focusResult(_ fact: WindowFact, stillArmed: () throws -> Void) async throws -> [String: Any] {
    var fact = fact
    if !fact.onScreen {
        fact = try await broughtBack(
            fact,
            shown: { windowFact(fact.id).flatMap { windowElement($0) == nil ? nil : $0 } },
            ways: waysBack(fact),
            pause: { try? await Task.sleep(nanoseconds: FOCUS_POLL_NANOS) },
            stillArmed: stillArmed
        )
        try stillArmed()
    }
    try raiseWindow(fact)
    return ["window": fact.id, "app": fact.app]
}

/// The helper's own words: TS tells the model what they mean.
let NOT_ON_SCREEN = "not on the screen"

/// Why accessibility does not give a window that is open: it lists none of another Space
/// (measured), and an app may keep one of its own back. Never «no such window», which made
/// a model start the app again (docs/fix/desktop-hand-test.md, a).
func noAXWindow(_ fact: WindowFact) -> HelperError {
    if !fact.onScreen {
        return HelperError(code: FailureCode.notFocused, message: "window \(fact.id) is \(NOT_ON_SCREEN)")
    }
    return HelperError(
        code: FailureCode.internalError,
        message: "window \(fact.id) is open, but its app does not show it to accessibility"
    )
}

/// The window once a screen shows it, each way tried in turn; else `not_focused`.
func broughtBack(
    _ fact: WindowFact,
    shown: () -> WindowFact?,
    ways: [() -> Void],
    pause: () async -> Void,
    clock: () -> TimeInterval = { ProcessInfo.processInfo.systemUptime },
    stillArmed: () throws -> Void = {}
) async throws -> WindowFact {
    if let now = shown() { return now }
    // Before the first too: the app's menus were read meanwhile.
    for bring in ways {
        try stillArmed()
        bring()
        if let now = await waited(BRING_BACK_SECONDS, pause: pause, clock: clock, for: shown) { return now }
    }
    // A touch during the last wait is a pause, and the model must hear of that one.
    try stillArmed()
    throw HelperError(code: FailureCode.notFocused, message: "window \(fact.id) is \(NOT_ON_SCREEN)")
}

/// Look until there is an answer, for `seconds` by the clock.
func waited<Answer>(
    _ seconds: TimeInterval, pause: () async -> Void, clock: () -> TimeInterval,
    for look: () -> Answer?
) async -> Answer? {
    let end = clock() + seconds
    repeat {
        if let answer = look() { return answer }
        await pause()
    } while clock() < end
    return nil
}

/// Bring the app to the front, its window out of the Dock first. That alone shows the
/// Space of the window the app used LAST (docs/fix/desktop-hand-test.md, a), so a window
/// of another Space, which accessibility does not give, is asked for by its own item in
/// the app's Window menu: the one public way to name it.
private func waysBack(_ fact: WindowFact) -> [() -> Void] {
    let app = fact.hostPid ?? fact.pid
    let activate: () -> Void = { NSRunningApplication(processIdentifier: app)?.activate() }
    if let element = windowElement(fact) {
        return [{
            if isMinimized(element) {
                AXUIElementSetAttributeValue(element, kAXMinimizedAttribute as CFString, kCFBooleanFalse)
            }
            activate()
        }]
    }
    let items = itemsOfWindow(titled: fact.title, in: windowMenuItems(of: app))
    guard !items.isEmpty else { return [activate] }
    return items.map { item in
        {
            AXUIElementPerformAction(item.element, kAXPressAction as CFString)
            activate()
        }
    }
}

struct WindowMenuItem<Element> {
    let identifier: String
    let title: String
    let element: Element
}

/// What AppKit's own Window menu calls the items that show one window each, whatever the
/// language. Nothing else in a menu is ever pressed.
let SHOW_WINDOW_ITEM = "makeKeyAndOrderFront:"

/// Windows of one title have one item each, and nothing says which is which: each is
/// tried, up to this many (2 s each, in the 30 s of an act).
let SAME_TITLE_MAX = 4

func itemsOfWindow<Element>(
    titled title: String, in items: [WindowMenuItem<Element>]
) -> [WindowMenuItem<Element>] {
    guard !title.isEmpty else { return [] }
    return Array(items.filter { $0.identifier == SHOW_WINDOW_ITEM && $0.title == title }.prefix(SAME_TITLE_MAX))
}

/// The items of the app's menus, from the right (the Window menu is next to the last) up to
/// the first menu that lists windows. An app that does not answer is asked once (`AXReads`).
private func windowMenuItems(of pid: pid_t) -> [WindowMenuItem<AXUIElement>] {
    let app = AXUIElementCreateApplication(pid)
    AXUIElementSetMessagingTimeout(app, AX_MESSAGING_TIMEOUT_SECONDS)
    let reads = AXReads()
    guard let bar = asAXElement(reads.value(app, kAXMenuBarAttribute)) else { return [] }
    for top in children(bar, reads).reversed() {
        let items = children(top, reads).flatMap { children($0, reads) }.map {
            WindowMenuItem(
                identifier: stringAttribute($0, kAXIdentifierAttribute, reads) ?? "",
                title: stringAttribute($0, kAXTitleAttribute, reads) ?? "",
                element: $0
            )
        }
        if items.contains(where: { $0.identifier == SHOW_WINDOW_ITEM }) { return items }
    }
    return []
}

private func windowElement(_ fact: WindowFact) -> AXUIElement? {
    CGWindowID(fact.id).flatMap {
        findWindowElement(
            owner: fact.pid, host: fact.hostPid, id: $0,
            fallbackTitle: fact.title, fallbackFrame: fact.frame
        )
    }
}

/// `AXRaise` + main + activate its app (fix/desktop-background-windows D1: also
/// what an `input` does by itself when its window is not in front). Posts no
/// CGEvent, so the tap never reads it as the person.
func raiseWindow(_ fact: WindowFact) throws {
    guard let element = windowElement(fact) else {
        throw noAXWindow(fact)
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
/// ⌘W chord, which would close whatever happens to be frontmost. `closed`: is it gone?
func closeResult(_ fact: WindowFact, stillArmed: () throws -> Void) async throws -> [String: Any] {
    guard let element = windowElement(fact) else { throw noAXWindow(fact) }
    // Read again for the press: a window that leaves full screen gets another button.
    let readButton = { asAXElement(AXReads().value(element, kAXCloseButtonAttribute)) }
    guard readButton() != nil else {
        throw HelperError(
            code: FailureCode.badRequest,
            message: "window \(fact.id) has no close button"
        )
    }
    let outcome = try await closedWindow(
        button: {
            readButton().map { button in { AXUIElementPerformAction(button, kAXPressAction as CFString) } }
        },
        gone: { isGone(fact) },
        settled: { windowFact(fact.id).map { $0.frame != fact.frame } == true },
        fullScreen: { boolAttribute(element, FULL_SCREEN) == true },
        leaveFullScreen: {
            AXUIElementSetAttributeValue(element, FULL_SCREEN as CFString, kCFBooleanFalse)
        },
        pause: { try? await Task.sleep(nanoseconds: FOCUS_POLL_NANOS) },
        stillArmed: stillArmed
    )
    let listed = windowFact(fact.id, offScreen: true) != nil
    return [
        "window": fact.id, "app": fact.app,
        "closed": outcome == .closed || !listed, "pressed": outcome != .notPressed,
    ]
}

enum CloseOutcome {
    case closed
    /// Pressed, and still there: its app may be asking something first.
    case open
    /// Still on its way out of full screen: nothing was pressed, it may be tried again.
    case notPressed
}

private let FULL_SCREEN = "AXFullScreen"

/// How long a pressed window may take to go, and how long one may take to leave full screen
/// (an animation).
let CLOSE_SECONDS: TimeInterval = 1.5
let LEAVE_FULL_SCREEN_SECONDS: TimeInterval = 4
/// It is out when it stays on the screen so long with its new frame: as the animation begins
/// it says already that it is not in full screen, and then it is on no Space for a moment.
let SETTLED_SECONDS: TimeInterval = 0.5

/// Press ONCE, and look whether the window goes. Never a second time: while the first close
/// is still on its way, another one hung TextEdit for good (measured,
/// docs/fix/desktop-hand-test.md). In full screen the button may do nothing, so the window
/// leaves it first. Nothing is done after a pause or a stop. `button` reads the close button,
/// which a slow app may take seconds to give, and answers its press.
func closedWindow(
    button: () -> (() -> Void)?,
    gone: () -> Bool,
    settled: () -> Bool,
    fullScreen: () -> Bool,
    leaveFullScreen: () -> Void,
    pause: () async -> Void,
    clock: () -> TimeInterval = { ProcessInfo.processInfo.systemUptime },
    stillArmed: () throws -> Void
) async throws -> CloseOutcome {
    if fullScreen() {
        try stillArmed()
        leaveFullScreen()
        // On no Space for a moment, as a closed one: only when it is back can `gone` tell.
        var since: TimeInterval?
        let left = await waited(LEAVE_FULL_SCREEN_SECONDS, pause: pause, clock: clock) { () -> Bool? in
            guard !fullScreen(), settled() else {
                since = nil
                return nil
            }
            let now = clock()
            since = since ?? now
            return now - (since ?? now) >= SETTLED_SECONDS ? true : nil
        }
        // One that does not leave at all is pressed as it is; one on its way is not pressed.
        guard left == true || fullScreen() else {
            try stillArmed()
            return .notPressed
        }
    }
    let press = button()
    try stillArmed()
    guard let press else { return .notPressed }
    press()
    return await waited(CLOSE_SECONDS, pause: pause, clock: clock) { gone() ? .closed : nil } ?? .open
}

/// Is a window that was on the screen gone? An app may keep a closed window without showing
/// it anywhere: that one is on no Space. In the Dock, hidden or on another Space it is open.
private func isGone(_ fact: WindowFact) -> Bool {
    guard let now = windowFact(fact.id, offScreen: true) else { return true }
    return !now.onScreen && offScreen(now) { windowElement(now).map(isMinimized) == true } == .unknown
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

/// `identity`: what the running app is, so the person's OK covers its windows.
func launchReply(app: String, pid: pid_t, name: String?, identity: [String: Any]) -> [String: Any] {
    var reply: [String: Any] = ["app": app, "pid": Int(pid), "identity": identity]
    if let name, !name.isEmpty { reply["name"] = name }
    return reply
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
        return launchReply(
            app: app, pid: running.processIdentifier, name: running.localizedName,
            identity: identityOfProcess(running.processIdentifier).json
        )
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
