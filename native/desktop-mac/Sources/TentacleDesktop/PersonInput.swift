import AppKit
import CoreGraphics
import Foundation

// feat/desktop-whole-pc P1 (the owner, 2026-12-19): WHEN a person's input takes
// the computer back. It pauses if they touch the keyboard or trackpad while
// tentacle is typing or clicking, or if they use the app it is controlling; it
// does not if they answer one of its questions, go back to Terminal, or work in
// another app between one step and the next. ⌃⌥⎋ always closes everything.
//
// ONE pure decision (`touchVerdict`), its whole table tested, applied in ONE
// place (`DesktopControl.tapFired`). Whatever cannot be known counts as the
// person's input.

/// What kind of touch one tap event is.
enum TouchKind: Equatable {
    /// A key pressed, a mouse button down, a pinch or a rotate.
    case press
    /// A key or a modifier let go: it counts only when its press did.
    case release
    /// A held key's auto-repeat: between two steps it goes with its press; while a
    /// step acts it lands in what the step writes, so it counts.
    case repeated
    /// The wheel or a two-finger scroll: a touch on what is under the pointer.
    case scroll
    /// Moving between apps and Spaces, never a touch IN one: a swipe, ⌘Tab, ⌃→, and a
    /// modifier by itself (the first half of ⌘Tab; the key that follows is judged).
    case navigation
}

/// The app a touch goes to: the one in front for a key, the one under the pointer
/// for a click or a scroll (a click on Terminal's window comes BEFORE Terminal is in
/// front, and so does a click into the controlled app).
enum TouchedApp: Equatable {
    /// An app a live token acts on.
    case controlled
    /// Some other app (Terminal, a browser the model does not drive, …).
    case other
    /// Unreadable, or a token whose app could not be named: in doubt.
    case unknown
}

enum TouchVerdict: Equatable {
    case ignore
    /// The person's input: the acting tokens go, TS pauses (`stopped{user-input}`).
    case pause
    /// ⌃⌥⎋: everything ends.
    case end
}

struct TouchFacts: Equatable {
    /// Marked as the helper's own (`DESKTOP_EVENT_MARKER`).
    var ours: Bool
    /// The kill chord ⌃⌥⎋.
    var killChord: Bool
    /// Any acting token is live.
    var armed: Bool
    var kind: TouchKind
    /// A release or a repeat only: did its press count? `nil` = never seen.
    var pressCounted: Bool?
    /// An `input` op is between its start and its reply (typing, clicking).
    var acting: Bool
    var app: TouchedApp
    /// One of the model's questions is open in a terminal (`asking`, before its deadline).
    var asking: Bool
}

/// THE rule. Point 4 of the owner's brief holds by construction: marked events
/// are dropped before anything else (a person's own event is never marked: the
/// helper marks only what it posts), and `asking` is read only when NOTHING acts,
/// so neither the helper's input nor a question the model raised can hide a real
/// input that lands while a step acts.
func touchVerdict(_ facts: TouchFacts) -> TouchVerdict {
    if facts.ours { return .ignore }
    if facts.killChord { return .end }
    if !facts.armed { return .ignore }
    // A release whose press did not count (a key held across the arm, the second
    // half of the key that answered a question) is no new touch: it writes nothing.
    if facts.kind == .release, facts.pressCounted == false { return .ignore }
    if facts.acting { return .pause }
    if facts.kind == .repeated, facts.pressCounted == false { return .ignore }
    if facts.kind == .navigation { return .ignore }
    switch facts.app {
    case .unknown:
        return .pause
    case .controlled:
        return facts.asking ? .ignore : .pause
    case .other:
        return .ignore
    }
}

// MARK: - reading one event (pure)

/// The trackpad gestures that move between apps and Spaces (raw NSEvent types).
let NAVIGATION_GESTURE_TYPES: Set<UInt64> = [
    UInt64(NSEvent.EventType.swipe.rawValue),
    UInt64(NSEvent.EventType.gesture.rawValue),
    UInt64(NSEvent.EventType.beginGesture.rawValue),
    UInt64(NSEvent.EventType.endGesture.rawValue),
]

/// The device flag each modifier key sets while it is down (left and right).
let MODIFIER_KEY_FLAGS: [Int64: CGEventFlags] = [
    56: .maskShift, 60: .maskShift,
    59: .maskControl, 62: .maskControl,
    58: .maskAlternate, 61: .maskAlternate,
    55: .maskCommand, 54: .maskCommand,
    57: .maskAlphaShift,
    63: .maskSecondaryFn,
]

/// Escape's virtual key code.
let ESCAPE_KEY_CODE: Int64 = 53

/// ⌘Tab, ⌃ with an arrow, and the Mission Control key: the keys that only move
/// between apps and Spaces. (TS refuses to post any of them for the model.)
func isNavigationChord(keyCode: Int64, flags: CGEventFlags) -> Bool {
    switch keyCode {
    case 48: return flags.contains(.maskCommand)
    case 123, 124, 125, 126: return flags.contains(.maskControl)
    case 160: return true
    default: return false
    }
}

/// One tap event's kind. `flagsChanged` is a modifier going down when its flag is now
/// set; an unknown modifier key reads as a press (in doubt: a touch).
func touchKind(
    type: CGEventType, keyCode: Int64, flags: CGEventFlags, autorepeat: Bool = false
) -> TouchKind {
    switch type {
    case .keyDown:
        if autorepeat { return .repeated }
        return isNavigationChord(keyCode: keyCode, flags: flags) ? .navigation : .press
    case .leftMouseDown, .rightMouseDown, .otherMouseDown:
        return .press
    case .keyUp:
        return .release
    case .flagsChanged:
        guard let flag = MODIFIER_KEY_FLAGS[keyCode] else { return .press }
        return flags.contains(flag) ? .navigation : .release
    case .scrollWheel:
        return .scroll
    default:
        return NAVIGATION_GESTURE_TYPES.contains(UInt64(type.rawValue)) ? .navigation : .press
    }
}

/// ⌃⌥⎋ pressed, with no ⌘ or ⇧ (the Carbon hotkey's exact chord).
func isKillChord(type: CGEventType, keyCode: Int64, flags: CGEventFlags) -> Bool {
    guard type == .keyDown, keyCode == ESCAPE_KEY_CODE else { return false }
    return flags.contains(.maskControl) && flags.contains(.maskAlternate)
        && !flags.contains(.maskCommand) && !flags.contains(.maskShift)
}

/// One app against the apps the live tokens act on. `controlled` holds each
/// window-scoped token's app (`nil`: it could not be named).
func touchedApp(_ pid: pid_t?, controlled: [pid_t?]) -> TouchedApp {
    guard let pid else { return .unknown }
    if controlled.contains(pid) { return .controlled }
    return controlled.contains(where: { $0 == nil }) ? .unknown : .other
}

/// The app a pointer event goes to. `owner`: the window under the pointer (`nil`: none
/// could be read). The menu bar is the window server's, but its menus are the front
/// app's; this helper's own icon is no app the model controls.
func pointedApp(
    _ owner: WindowOwner?, own: pid_t, front: pid_t?, controlled: [pid_t?]
) -> TouchedApp {
    guard let owner else { return .unknown }
    if owner.pid == own { return .other }
    return touchedApp(owner.isWindowServer ? front : owner.pid, controlled: controlled)
}

/// Who owns a window: its app (a service's panel belongs to the app it works for).
struct WindowOwner: Equatable {
    var pid: pid_t
    var isWindowServer = false
}

/// The window under a wire point, by the system's own hit test. MAIN THREAD.
@MainActor
func windowOwner(at point: CGPoint) -> WindowOwner? {
    guard let number = clickReceiver(point), number > 0,
        let rows = CGWindowListCopyWindowInfo(.optionIncludingWindow, CGWindowID(number))
            as? [[String: Any]],
        let row = rows.first,
        let pid = (row[kCGWindowOwnerPID as String] as? NSNumber)?.int32Value
    else { return nil }
    if row[kCGWindowOwnerName as String] as? String == "Window Server" {
        return WindowOwner(pid: pid, isWindowServer: true)
    }
    return WindowOwner(pid: hostOfProcess(pid, regularApps: regularRunningApps())?.pid ?? pid)
}

// MARK: - what the tap remembers

/// The keys down (modifiers too), and whether each press counted. Only keys: the tap sees no
/// mouse-up. Every press is remembered, armed or not, so a key held across an arm
/// is known not to have counted.
struct PressMemory {
    private var down: [Int64: Bool] = [:]

    mutating func pressed(_ key: Int64, counted: Bool) {
        // A repeat of a key already down keeps the first press's verdict, unless
        // this one counts.
        down[key] = (down[key] ?? false) || counted
    }

    /// Is `key` down, and did its press count (`nil`: never seen)? A repeat asks.
    func counted(_ key: Int64) -> Bool? { down[key] }

    /// The release of `key`: did its press count (`nil`: never seen)?
    mutating func released(_ key: Int64) -> Bool? {
        down.removeValue(forKey: key)
    }
}

/// The model's open questions (`asking`), each with its deadline: a close that
/// never comes ends at the deadline, so a lost close cannot keep inputs uncounted.
struct QuestionBook {
    private var open: [String: TimeInterval] = [:]
    /// The longest a question may stay open without being renewed.
    static let maxOpen: TimeInterval = 30 * 60

    mutating func set(_ id: String, open isOpen: Bool, expiresIn: TimeInterval, now: TimeInterval) {
        if isOpen, expiresIn > 0 {
            open[id] = now + min(expiresIn, Self.maxOpen)
        } else {
            open.removeValue(forKey: id)
        }
    }

    mutating func asking(now: TimeInterval) -> Bool {
        open = open.filter { $0.value > now }
        return !open.isEmpty
    }
}

/// The `input` word of a `stopped{user-input}` event (the TS `DesktopInputKind`).
func inputWord(type: CGEventType) -> String {
    switch type {
    case .keyDown, .keyUp, .flagsChanged:
        return "key"
    case .leftMouseDown, .rightMouseDown, .otherMouseDown:
        return "click"
    case .scrollWheel:
        return "scroll"
    default:
        return "gesture"
    }
}

/// R's virtual key code: ⌃⌥R resumes a pause.
let RESUME_KEY_CODE: Int64 = 15

/// ⌃⌥R pressed, with no ⌘ or ⇧.
func isResumeChord(type: CGEventType, keyCode: Int64, flags: CGEventFlags) -> Bool {
    guard type == .keyDown, keyCode == RESUME_KEY_CODE else { return false }
    return flags.contains(.maskControl) && flags.contains(.maskAlternate)
        && !flags.contains(.maskCommand) && !flags.contains(.maskShift)
}

/// How long a person's ⌃⌥R, seen by the tap, vouches for the hotkey that follows.
let RESUME_CHORD_WINDOW: TimeInterval = 1.0

/// The tap's memory around `touchVerdict` (thread-safe: the tap runs on the main
/// run loop, the ops on their own tasks). It decides nothing itself.
final class TouchJudge: @unchecked Sendable {
    private let lock = NSLock()
    private var presses = PressMemory()
    private var questions = QuestionBook()
    private var acting = 0
    private var resumeChordAt: TimeInterval?

    /// The tap was off for a while: what it missed is unknown.
    func forgetPresses() {
        lock.lock()
        presses = PressMemory()
        lock.unlock()
    }

    /// An `input` op starts / ends (balanced: `defer`).
    func beginActing() {
        lock.lock()
        acting += 1
        lock.unlock()
    }

    func endActing() {
        lock.lock()
        acting = max(0, acting - 1)
        lock.unlock()
    }

    var isActing: Bool {
        lock.lock()
        defer { lock.unlock() }
        return acting > 0
    }

    /// The `asking` op: a question opened or closed.
    func asking(_ id: String, open: Bool, expiresIn: TimeInterval, now: TimeInterval) {
        lock.lock()
        questions.set(id, open: open, expiresIn: expiresIn, now: now)
        lock.unlock()
    }

    /// The tap saw a person's (unmarked) ⌃⌥R.
    func noteResumeChord(now: TimeInterval) {
        lock.lock()
        resumeChordAt = now
        lock.unlock()
    }

    /// Did a person press ⌃⌥R just now? Taken once: one press, one resume.
    func takeResumeChord(now: TimeInterval) -> Bool {
        lock.lock()
        defer { lock.unlock() }
        guard let at = resumeChordAt, now - at >= 0, now - at <= RESUME_CHORD_WINDOW else {
            return false
        }
        resumeChordAt = nil
        return true
    }

    /// One event's verdict. `key`: its key code, for key events only. A person's
    /// press is remembered with its verdict, so its release and repeats follow it.
    func verdict(
        ours: Bool, killChord: Bool, armed: Bool, kind: TouchKind, key: Int64?,
        app: TouchedApp, now: TimeInterval
    ) -> TouchVerdict {
        lock.lock()
        defer { lock.unlock() }
        var pressCounted: Bool?
        if let key, !ours {
            if kind == .release { pressCounted = presses.released(key) }
            if kind == .repeated { pressCounted = presses.counted(key) }
        }
        let verdict = touchVerdict(
            TouchFacts(
                ours: ours, killChord: killChord, armed: armed, kind: kind,
                pressCounted: pressCounted, acting: acting > 0, app: app,
                asking: questions.asking(now: now)
            )
        )
        // Every key going down, a modifier and ⌘Tab's Tab too: their releases come.
        if let key, !ours, kind == .press || kind == .navigation {
            presses.pressed(key, counted: verdict == .pause)
        }
        return verdict
    }
}
