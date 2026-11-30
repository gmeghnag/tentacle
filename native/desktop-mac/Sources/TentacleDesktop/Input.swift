import AppKit
import ApplicationServices
import CoreGraphics
import Foundation

/// What one `input` op posts (d3b S4). PURE on the way in — the decode and the
/// chord table are what the Swift tests pin; only `post` touches the OS.
///
/// TS decides WHAT to post (`SPELLED` chords: `packages/core/src/desktop-keys.ts`
/// already refused every system chord), this side only posts it — but it posts
/// NOTHING without a live token, re-checked before EVERY event: a person's
/// keypress, the kill switch or a 30 s-old token stops the loop mid-way.

// MARK: - the payload

/// A mouse op's arguments. Coordinates are GLOBAL points, computed by TS from
/// the leased window's last screenshot (the helper never guesses a target).
struct MouseAction: Equatable {
    var action: String
    var x: Double
    var y: Double
    var toX: Double?
    var toY: Double?
    var deltaX: Double?
    var deltaY: Double?
}

/// One `input` request's body.
enum InputPayload: Equatable {
    case type(String)
    case keys([String])
    case mouse(MouseAction)

    /// Does this payload write characters (so Secure Event Input / a password
    /// field must refuse it)? A pointer move into a password field is fine.
    var isTextual: Bool {
        switch self {
        case .type, .keys: return true
        case .mouse: return false
        }
    }
}

/// The wire's `input` object → a payload, or `nil` when it is not one of the
/// three shapes (the caller answers `bad_request`).
func inputPayload(_ object: [String: Any]?) -> InputPayload? {
    guard let object, let kind = object["kind"] as? String else { return nil }
    switch kind {
    case "type":
        guard let text = object["text"] as? String, !text.isEmpty else { return nil }
        return .type(text)
    case "keys":
        guard let chords = object["chords"] as? [String], !chords.isEmpty else { return nil }
        return .keys(chords)
    case "mouse":
        guard
            let action = object["action"] as? String,
            let x = (object["x"] as? NSNumber)?.doubleValue,
            let y = (object["y"] as? NSNumber)?.doubleValue
        else { return nil }
        return .mouse(
            MouseAction(
                action: action,
                x: x,
                y: y,
                toX: (object["toX"] as? NSNumber)?.doubleValue,
                toY: (object["toY"] as? NSNumber)?.doubleValue,
                deltaX: (object["deltaX"] as? NSNumber)?.doubleValue,
                deltaY: (object["deltaY"] as? NSNumber)?.doubleValue
            )
        )
    default:
        return nil
    }
}

/// The wire's `expect` bounds → a rectangle (nil when absent or malformed).
func rectFromBounds(_ object: [String: Any]?) -> CGRect? {
    guard
        let object,
        let x = (object["x"] as? NSNumber)?.doubleValue,
        let y = (object["y"] as? NSNumber)?.doubleValue,
        let w = (object["w"] as? NSNumber)?.doubleValue,
        let h = (object["h"] as? NSNumber)?.doubleValue
    else { return nil }
    return CGRect(x: x, y: y, width: w, height: h)
}

// MARK: - the keycode table

/// ANSI virtual keycodes, the one table a wrong name would post the wrong key
/// through. `packages/core/src/desktop-keys.ts` canonicalises every chord before
/// it reaches here (`cmd+shift+z`, `down`, `f11`), so this table only needs the
/// canonical spellings — and a name missing here is refused, never guessed.
let NAMED_KEY_CODES: [String: CGKeyCode] = [
    "enter": 36,
    "tab": 48,
    "esc": 53,
    "space": 49,
    "backspace": 51,
    "forwarddelete": 117,
    "up": 126,
    "down": 125,
    "left": 123,
    "right": 124,
    "home": 115,
    "end": 119,
    "pageup": 116,
    "pagedown": 121,
    "f1": 122,
    "f2": 120,
    "f3": 99,
    "f4": 118,
    "f5": 96,
    "f6": 97,
    "f7": 98,
    "f8": 100,
    "f9": 101,
    "f10": 109,
    "f11": 103,
    "f12": 111,
    "f13": 105,
    "f14": 107,
    "f15": 113,
    "f16": 106,
    "f17": 64,
    "f18": 79,
    "f19": 80,
    "f20": 90,
]

/// The printable keys, US layout: a letter or digit that needs no Shift.
let PLAIN_KEY_CODES: [String: CGKeyCode] = [
    "a": 0, "s": 1, "d": 2, "f": 3, "h": 4, "g": 5, "z": 6, "x": 7,
    "c": 8, "v": 9, "b": 11, "q": 12, "w": 13, "e": 14, "r": 15, "y": 16,
    "t": 17, "1": 18, "2": 19, "3": 20, "4": 21, "6": 22, "5": 23, "=": 24,
    "9": 25, "7": 26, "-": 27, "8": 28, "0": 29, "]": 30, "o": 31, "u": 32,
    "[": 33, "i": 34, "p": 35, "l": 37, "j": 38, "'": 39, "k": 40, ";": 41,
    "\\": 42, ",": 43, "/": 44, "n": 45, "m": 46, ".": 47, "`": 50,
]

/// The same keys WITH Shift held: `!` is `shift` + `1`, and the chord is spelled
/// `!` by TS, so the shift flag has to come from here.
let SHIFTED_KEY_CODES: [String: CGKeyCode] = [
    "!": 18, "@": 19, "#": 20, "$": 21, "%": 23, "^": 22, "&": 26, "*": 28,
    "(": 25, ")": 29, "_": 27, "+": 24, "}": 30, "{": 33, ":": 41, "\"": 39,
    "|": 42, ">": 47, "<": 43, "?": 44, "~": 50,
]

/// One key name → its code, and whether posting it needs Shift (a shifted
/// punctuation key does; a lowercase letter does not).
func keyCode(_ key: String) -> (code: CGKeyCode, needsShift: Bool)? {
    if let named = NAMED_KEY_CODES[key] { return (named, false) }
    if let plain = PLAIN_KEY_CODES[key] { return (plain, false) }
    if let shifted = SHIFTED_KEY_CODES[key] { return (shifted, true) }
    return nil
}

/// One canonical chord (`cmd+shift+z`) as the events to post.
struct ChordKeys: Equatable {
    var keyCode: CGKeyCode
    var flags: CGEventFlags
}

/// `cmd+s`, `down`, `shift+f1` → keycode + flags. `nil` when a part is not a
/// modifier or the key is not in the table: nothing is guessed into a keystroke.
func chordKeys(_ chord: String) -> ChordKeys? {
    let parts = chord.split(separator: "+", omittingEmptySubsequences: false).map(String.init)
    guard let key = parts.last, !key.isEmpty else { return nil }
    var flags: CGEventFlags = []
    for part in parts.dropLast() {
        switch part {
        case "cmd": flags.insert(.maskCommand)
        case "ctrl": flags.insert(.maskControl)
        case "alt": flags.insert(.maskAlternate)
        case "shift": flags.insert(.maskShift)
        case "fn": flags.insert(.maskSecondaryFn)
        default: return nil
        }
    }
    guard let (code, needsShift) = keyCode(key) else { return nil }
    if needsShift { flags.insert(.maskShift) }
    return ChordKeys(keyCode: code, flags: flags)
}

// MARK: - posting

/// The event source every synthetic event comes from: a private state so the
/// model's keystrokes cannot inherit a held modifier from the person's keyboard.
func eventSource() -> CGEventSource? {
    CGEventSource(stateID: .privateState) ?? CGEventSource(stateID: .combinedSessionState)
}

/// Refuse the moment a token dies: called before EVERY posted event (O3/O14).
func requireArmed(_ latch: ActionLatch, _ token: String) throws {
    guard latch.lookup(token) != nil else {
        throw HelperError(code: FailureCode.stopped, message: "the token was stopped")
    }
}

/// Type TEXT: a private-state source, the marker in `eventSourceUserData`, and
/// one unicode string chunk per event pair (no keycode, so an accented letter or
/// an emoji is not a layout accident).
func postText(_ text: String, latch: ActionLatch, token: String) throws {
    let source = eventSource()
    let units = Array(text.utf16)
    var index = 0
    while index < units.count {
        try requireArmed(latch, token)
        let chunk = Array(units[index..<min(index + 20, units.count)])
        index += chunk.count
        guard
            let down = CGEvent(keyboardEventSource: source, virtualKey: 0, keyDown: true),
            let up = CGEvent(keyboardEventSource: source, virtualKey: 0, keyDown: false)
        else { throw HelperError(code: FailureCode.internalError, message: "cannot make a key event") }
        for event in [down, up] {
            event.keyboardSetUnicodeString(stringLength: chunk.count, unicodeString: chunk)
            event.setIntegerValueField(.eventSourceUserData, value: DESKTOP_EVENT_MARKER)
            try requireArmed(latch, token)
            event.post(tap: .cghidEventTap)
        }
        // A beat between chunks: a burst faster than the target can read is the
        // classic "typed nothing" bug.
        usleep(1000)
    }
}

/// Press each chord in order (`down down enter`), re-checking the token before
/// every single event.
func postChords(_ chords: [String], latch: ActionLatch, token: String) throws {
    let source = eventSource()
    for chord in chords {
        guard let keys = chordKeys(chord) else {
            throw HelperError(code: FailureCode.badRequest, message: "unknown key chord \(chord)")
        }
        for keyDown in [true, false] {
            try requireArmed(latch, token)
            guard
                let event = CGEvent(
                    keyboardEventSource: source,
                    virtualKey: keys.keyCode,
                    keyDown: keyDown
                )
            else {
                throw HelperError(code: FailureCode.internalError, message: "cannot make a key event")
            }
            event.flags = keys.flags
            event.setIntegerValueField(.eventSourceUserData, value: DESKTOP_EVENT_MARKER)
            event.post(tap: .cghidEventTap)
        }
        usleep(10_000)
    }
}

/// The mouse op: move, click, double, right, drag or scroll at GLOBAL points the
/// caller computed (already hit-tested by the caller: `covered`).
func postMouse(_ mouse: MouseAction, latch: ActionLatch, token: String) throws {
    let source = eventSource()
    let start = CGPoint(x: mouse.x, y: mouse.y)

    func post(_ event: CGEvent?) throws {
        guard let event else {
            throw HelperError(code: FailureCode.internalError, message: "cannot make a mouse event")
        }
        event.setIntegerValueField(.eventSourceUserData, value: DESKTOP_EVENT_MARKER)
        try requireArmed(latch, token)
        event.post(tap: .cghidEventTap)
    }

    switch mouse.action {
    case "move":
        try post(CGEvent(mouseEventSource: source, mouseType: .mouseMoved, mouseCursorPosition: start, mouseButton: .left))
    case "click", "double", "right":
        let button: CGMouseButton = mouse.action == "right" ? .right : .left
        let downType: CGEventType = mouse.action == "right" ? .rightMouseDown : .leftMouseDown
        let upType: CGEventType = mouse.action == "right" ? .rightMouseUp : .leftMouseUp
        try post(CGEvent(mouseEventSource: source, mouseType: .mouseMoved, mouseCursorPosition: start, mouseButton: button))
        let clicks = mouse.action == "double" ? 2 : 1
        for click in 1...clicks {
            try requireArmed(latch, token)
            let down = CGEvent(mouseEventSource: source, mouseType: downType, mouseCursorPosition: start, mouseButton: button)
            down?.setIntegerValueField(.mouseEventClickState, value: Int64(click))
            try post(down)
            let up = CGEvent(mouseEventSource: source, mouseType: upType, mouseCursorPosition: start, mouseButton: button)
            up?.setIntegerValueField(.mouseEventClickState, value: Int64(click))
            try post(up)
            usleep(20_000)
        }
    case "drag":
        let end = CGPoint(x: mouse.toX ?? mouse.x, y: mouse.toY ?? mouse.y)
        try post(CGEvent(mouseEventSource: source, mouseType: .leftMouseDown, mouseCursorPosition: start, mouseButton: .left))
        try post(CGEvent(mouseEventSource: source, mouseType: .leftMouseDragged, mouseCursorPosition: end, mouseButton: .left))
        try post(CGEvent(mouseEventSource: source, mouseType: .leftMouseUp, mouseCursorPosition: end, mouseButton: .left))
    case "scroll":
        try post(CGEvent(mouseEventSource: source, mouseType: .mouseMoved, mouseCursorPosition: start, mouseButton: .left))
        guard
            let event = CGEvent(
                scrollWheelEvent2Source: source,
                units: .line,
                wheelCount: 2,
                wheel1: Int32(mouse.deltaY ?? 0),
                wheel2: Int32(mouse.deltaX ?? 0),
                wheel3: 0
            )
        else {
            throw HelperError(code: FailureCode.internalError, message: "cannot make a scroll event")
        }
        event.location = start
        try post(event)
    default:
        throw HelperError(code: FailureCode.badRequest, message: "unknown mouse action \(mouse.action)")
    }
}
