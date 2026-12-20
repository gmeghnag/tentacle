import AppKit
import ApplicationServices
import CoreGraphics
import Foundation

/// What one `input` op posts (d3b S4). PURE on the way in — the decode and the
/// chord table are what the Swift tests pin; only `post` touches the OS.
///
/// TS decides WHAT to post (`SPELLED` chords: `packages/core/src/desktop-keys.ts`
/// already refused every system chord), this side only posts it — but it posts
/// NOTHING without a live token, re-checked before every chord, chunk, click and
/// move: a person's keypress, the kill switch or a 30 s-old token stops the loop
/// midway. A DOWN already posted is finished (its up always follows): a stop
/// must never leave a synthetic key or button held down.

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

// MARK: - the focus (fix/desktop-background-windows D1)

/// How long `ensureFocus` waits for a raised window to get the keyboard: 20
/// checks, 25 ms apart (500 ms).
let FOCUS_POLL_NANOS: UInt64 = 25_000_000
let FOCUS_POLL_ATTEMPTS = 20

enum FocusOutcome: Equatable {
    /// The keyboard already reached it: nothing was done.
    case already
    /// Raised by the helper, and the keyboard reaches it now.
    case raised
    /// Raised, and still not reached in time: refuse `not_focused` — NEVER a
    /// stop (no token is touched; the person's stop is the tap's alone).
    case notFocused
}

/// PURE (the OS calls are injected): reached? → nothing. Else raise once, then
/// poll `reached` up to `attempts` times with `pause` between. A `raise` that
/// throws (the window has no AX window) propagates.
func focusOutcome(
    reached: () -> Bool,
    raise: () throws -> Void,
    pause: () async -> Void,
    attempts: Int = FOCUS_POLL_ATTEMPTS
) async throws -> FocusOutcome {
    if reached() { return .already }
    try raise()
    for _ in 0..<max(attempts, 1) {
        if reached() { return .raised }
        await pause()
    }
    return reached() ? .raised : .notFocused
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

/// Where one synthetic event goes. Injected so the tests can pin the down/up
/// pairing without posting into whatever is in front (a real post needs a TCC
/// grant and would type into the person's app).
typealias EventPoster = (CGEvent) -> Void

/// The real one: the HID tap, the only place the model's events may come from.
let postToHID: EventPoster = { $0.post(tap: .cghidEventTap) }

/// What `postText` did: `leftOut` units at the start were not typed, and the text is
/// done up to `typed` units (left out ones included).
struct TypedText: Equatable {
    let leftOut: Int
    let typed: Int
}

/// Type TEXT: a private-state source, the marker in `eventSourceUserData`, and
/// one unicode string chunk per event pair (no keycode, so an accented letter or
/// an emoji is not a layout accident).
///
/// The latch is checked once per PAIR, before its down: a stop must never land
/// between a down and its up (`the down is out, so its up always follows`).
/// A stop throws `stopped` with `typed`: how far the text got.
func postText(
    _ text: String,
    latch: ActionLatch,
    token: String,
    post: EventPoster = postToHID,
    pause: () -> Void = { usleep(1000) }
) throws -> TypedText {
    let source = eventSource()
    let cut = textEvents(text)
    var typed = cut.leftOut
    for chunk in cut.events {
        guard
            let down = CGEvent(keyboardEventSource: source, virtualKey: 0, keyDown: true),
            let up = CGEvent(keyboardEventSource: source, virtualKey: 0, keyDown: false)
        else { throw HelperError(code: FailureCode.internalError, message: "cannot make a key event") }
        for event in [down, up] {
            event.keyboardSetUnicodeString(stringLength: chunk.count, unicodeString: chunk)
            event.setIntegerValueField(.eventSourceUserData, value: DESKTOP_EVENT_MARKER)
        }
        // Both, or neither: a held-down key would join the person's next
        // keystroke to it, so the token is re-checked before the PAIR only.
        do {
            try requireArmed(latch, token)
        } catch var error as HelperError {
            error.typed = typed
            throw error
        }
        post(down)
        post(up)
        typed += chunk.count
        // A beat between chunks: a burst faster than the target can read is the
        // classic "typed nothing" bug.
        pause()
    }
    return TypedText(leftOut: cut.leftOut, typed: typed)
}

/// How long an event's text is, at most, before a control run or a surrogate pair is
/// added to it.
let TEXT_EVENT_UNITS = 20

/// A text cut into events (docs/feat/desktop-whole-pc.md, «Typed text lost»). Measured
/// on macOS: an event whose FIRST unit is a control character (a newline, CR, tab) is
/// read as that key, Return in a web form, and the rest of the event is thrown away;
/// inside an event it is text, and an event of 200 units arrives whole. So a control
/// character always goes in the event of the unit before it, a run of them whole, and a
/// surrogate pair is never split. Only a run at the very start has no unit before it:
/// it is left out (`leftOut`), and the caller says so.
struct TextEvents: Equatable {
    let leftOut: Int
    let events: [[UInt16]]
}

/// The units no event may begin with: the C0 controls, Delete, and macOS's
/// function-key codes U+F700–U+F7FF (U+F728 is Delete). An event that begins
/// with one is read as that key and the rest of it is thrown away.
func isControlUnit(_ unit: UInt16) -> Bool { unit < 0x20 || unit == 0x7F || (0xF700...0xF7FF).contains(unit) }

/// The units at the start of a text that are left out and said: the C0 controls
/// and Delete. U+F700–U+F7FF are NOT here: they are characters (icon fonts), so
/// each is typed in an event of its own instead of being dropped.
func isLeftOutUnit(_ unit: UInt16) -> Bool { unit < 0x20 || unit == 0x7F }

/// U+F700–U+F7FF: macOS function keys when an event begins with them.
func isFunctionKeyUnit(_ unit: UInt16) -> Bool { (0xF700...0xF7FF).contains(unit) }

func textEvents(_ text: String) -> TextEvents {
    let units = Array(text.utf16)
    // The leading run no event may begin with. Its LAST run of function-key
    // units is followed by text (or the end), so each of those can be an event
    // of its own; everything before it is left out, which keeps `leftOut` a
    // prefix. A function-key run followed by a control has no safe event for
    // that control: the whole run is left out too, and the caller says so.
    var leadEnd = 0
    while leadEnd < units.count, isControlUnit(units[leadEnd]) { leadEnd += 1 }
    var leftOut = leadEnd
    while leftOut > 0, isFunctionKeyUnit(units[leftOut - 1]) { leftOut -= 1 }
    var events: [[UInt16]] = []
    var index = leftOut
    while index < units.count {
        if isFunctionKeyUnit(units[index]) {
            // No unit before it can carry it: an event of it alone loses
            // nothing after it.
            events.append([units[index]])
            index += 1
            continue
        }
        var end = min(index + TEXT_EVENT_UNITS, units.count)
        // Never the second half of a pair, never a unit no event may begin with,
        // at an event's start: they go with the unit before them.
        while end < units.count, UTF16.isTrailSurrogate(units[end]) || isControlUnit(units[end]) {
            end += 1
        }
        events.append(Array(units[index..<end]))
        index = end
    }
    return TextEvents(leftOut: leftOut, events: events)
}

/// What typing `text` posts. In an app's inline name field a newline at the end
/// means «done», so it is the Return key: as a character Finder puts it in the
/// name, then refuses it with a dialog that blocks the app. Everywhere else the
/// text goes as it is (in a chat, Return may send).
func typedPayloads(_ text: String, inNameField: Bool) -> [InputPayload] {
    guard inNameField, text.last?.isNewline == true else { return [.type(text)] }
    let name = String(text.dropLast())
    return (name.isEmpty ? [] : [.type(name)]) + [.keys(["enter"])]
}

/// Does this plan press Return as a KEY (the name field's last newline)?
func payloadsPressReturn(_ payloads: [InputPayload]) -> Bool {
    payloads.contains { payload in
        if case let .keys(chords) = payload { return chords == ["enter"] }
        return false
    }
}

/// Press each chord in order (`down down enter`), re-checking the token before
/// every chord — never between a chord's down and its up (see `postText`).
///
/// `choice` says which dialog button a chord would press right now: read before
/// EACH one, because the chord before it may have opened the dialog. `named` is
/// for the FIRST chord only (TS resumes at the refused one), and is spent there.
///
/// A Space presses what has the focus, and an app may take a Tab later than the next
/// read. So with a Space still to come, each Tab in a dialog is waited for
/// (`focusWatch`); when the focus does not move, the rest is not sent.
func postChords(
    _ chords: [String],
    latch: ActionLatch,
    token: String,
    named: DialogChoice? = nil,
    choice: (String) throws -> DialogChoice? = { _ in nil },
    focusWatch: () throws -> (() -> Bool)? = { nil },
    post: EventPoster = postToHID
) throws {
    let source = eventSource()
    for (index, chord) in chords.enumerated() {
        guard let keys = chordKeys(chord) else {
            throw HelperError(code: FailureCode.badRequest, message: "unknown key chord \(chord)")
        }
        guard
            let down = CGEvent(
                keyboardEventSource: source,
                virtualKey: keys.keyCode,
                keyDown: true
            ),
            let up = CGEvent(
                keyboardEventSource: source,
                virtualKey: keys.keyCode,
                keyDown: false
            )
        else {
            throw HelperError(code: FailureCode.internalError, message: "cannot make a key event")
        }
        for event in [down, up] {
            event.flags = keys.flags
            event.setIntegerValueField(.eventSourceUserData, value: DESKTOP_EVENT_MARKER)
        }
        let spaceFollows = chords[(index + 1)...].contains { dialogPress(chord: $0) == .focused }
        var moved: (() -> Bool)?
        do {
            try requireChoice(choice(chord), named: index == 0 ? named : nil, done: index)
            moved = spaceFollows && movesFocus(chord) ? try focusWatch() : nil
        } catch let error as HelperError where error.code == FailureCode.internalError {
            throw HelperError(code: error.code, message: error.message + alreadyPressed(index))
        }
        let releases = try modifierReleases(keys.flags, source: source)
        try requireArmed(latch, token)
        post(down)
        post(up)
        for release in releases { post(release) }
        usleep(10_000)
        guard let moved else { continue }
        var waits = 0
        while !moved() {
            waits += 1
            guard waits < FOCUS_MOVE_WAITS else {
                throw HelperError(
                    code: FailureCode.internalError,
                    message: "Tab did not move the focus in that dialog, so the keys after it were not "
                        + "sent: look, then send them" + alreadyPressed(index + 1)
                )
            }
            usleep(10_000)
        }
    }
}

/// The modifier keys a chord can hold, in the order they are let go: the left key of each.
let CHORD_MODIFIER_KEYS: [(flag: CGEventFlags, key: CGKeyCode)] = [
    (.maskCommand, 55), (.maskShift, 56), (.maskControl, 59), (.maskAlternate, 58),
    (.maskSecondaryFn, 63),
]

/// One marked flags event per modifier the chord held, each letting go of its own key, the
/// last with no flag left. Measured on a Mac (2026-12-20): a chord's down and up alone leave
/// the system reporting the modifier as down, and the person's next key carries it (a `cmd+a`
/// then an `x` cut the text). Posted right after the chord's up, never skipped by a stop.
func modifierReleases(_ flags: CGEventFlags, source: CGEventSource?) throws -> [CGEvent] {
    var held = flags.intersection(CGEventFlags(CHORD_MODIFIER_KEYS.map(\.flag)))
    var releases: [CGEvent] = []
    for (flag, key) in CHORD_MODIFIER_KEYS where held.contains(flag) {
        guard let event = CGEvent(keyboardEventSource: source, virtualKey: key, keyDown: false) else {
            throw HelperError(code: FailureCode.internalError, message: "cannot make a key event")
        }
        held.remove(flag)
        event.type = .flagsChanged
        event.flags = held
        event.setIntegerValueField(.eventSourceUserData, value: DESKTOP_EVENT_MARKER)
        releases.append(event)
    }
    return releases
}

/// How often a dialog's focus is read after a Tab, 10 ms apart.
private let FOCUS_MOVE_WAITS = 50

private func movesFocus(_ chord: String) -> Bool { chord == "tab" || chord == "shift+tab" }

private func alreadyPressed(_ count: Int) -> String {
    switch count {
    case 0: return ""
    case 1: return " (the first key was already pressed)"
    default: return " (the first \(count) keys were already pressed)"
    }
}

/// The mouse op: move, click, double, right, drag or scroll at GLOBAL points the
/// caller computed (already hit-tested by the caller: `covered`).
func postMouse(
    _ mouse: MouseAction,
    latch: ActionLatch,
    token: String,
    post send: EventPoster = postToHID
) throws {
    let source = eventSource()
    let start = CGPoint(x: mouse.x, y: mouse.y)

    /// Mark and post one event, with no latch check: for a pair's `up`, and for
    /// the moves that belong to a down already out. A stop must never leave a
    /// key or a button held down (the person's next keystroke or mouse move would
    /// join it).
    func post(_ event: CGEvent?) throws {
        guard let event else {
            throw HelperError(code: FailureCode.internalError, message: "cannot make a mouse event")
        }
        event.setIntegerValueField(.eventSourceUserData, value: DESKTOP_EVENT_MARKER)
        send(event)
    }

    /// One event that holds nothing down (a move, a scroll): the latch comes
    /// first, so a stop posts it not at all.
    func postChecked(_ event: CGEvent?) throws {
        try requireArmed(latch, token)
        try post(event)
    }

    switch mouse.action {
    case "move":
        try postChecked(CGEvent(mouseEventSource: source, mouseType: .mouseMoved, mouseCursorPosition: start, mouseButton: .left))
    case "click", "double", "right":
        let button: CGMouseButton = mouse.action == "right" ? .right : .left
        let downType: CGEventType = mouse.action == "right" ? .rightMouseDown : .leftMouseDown
        let upType: CGEventType = mouse.action == "right" ? .rightMouseUp : .leftMouseUp
        try postChecked(CGEvent(mouseEventSource: source, mouseType: .mouseMoved, mouseCursorPosition: start, mouseButton: button))
        let clicks = mouse.action == "double" ? 2 : 1
        for click in 1...clicks {
            try requireArmed(latch, token)
            let down = CGEvent(mouseEventSource: source, mouseType: downType, mouseCursorPosition: start, mouseButton: button)
            down?.setIntegerValueField(.mouseEventClickState, value: Int64(click))
            let up = CGEvent(mouseEventSource: source, mouseType: upType, mouseCursorPosition: start, mouseButton: button)
            up?.setIntegerValueField(.mouseEventClickState, value: Int64(click))
            // The click's down and its up, unconditionally: the check above
            // covers both.
            try post(down)
            try post(up)
            usleep(20_000)
        }
    case "drag":
        let end = CGPoint(x: mouse.toX ?? mouse.x, y: mouse.toY ?? mouse.y)
        // One check, before the button goes down: a stop is honoured before a
        // drag starts, and never between its down and its up.
        try requireArmed(latch, token)
        try post(CGEvent(mouseEventSource: source, mouseType: .leftMouseDown, mouseCursorPosition: start, mouseButton: .left))
        try post(CGEvent(mouseEventSource: source, mouseType: .leftMouseDragged, mouseCursorPosition: end, mouseButton: .left))
        try post(CGEvent(mouseEventSource: source, mouseType: .leftMouseUp, mouseCursorPosition: end, mouseButton: .left))
    case "scroll":
        try postChecked(CGEvent(mouseEventSource: source, mouseType: .mouseMoved, mouseCursorPosition: start, mouseButton: .left))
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
        try postChecked(event)
    default:
        throw HelperError(code: FailureCode.badRequest, message: "unknown mouse action \(mouse.action)")
    }
}

// MARK: - acting on a node (fix/desktop-background-windows D2)
// Tree.swift FINDS the node (read-only); acting on it lives here, on the input
// surface (scripts/test/desktop-helper-readonly.test.ts).

/// What a list shows, as opposed to a control placed in it.
private let CONTENT_ROLES: Set<String> = [
    "AXImage", "AXStaticText", "AXCell", "AXRow", "AXGroup",
]
/// The containers where a click on an item means «select it».
private let SELECTION_ROLES: Set<String> = [
    "AXList", "AXTable", "AXOutline", "AXBrowser", "AXGrid",
]
/// Deeper than any real tree: only a parent cycle gets here.
private let MAX_ANCESTORS = 200

/// May a click on this node be an `AXPress`? Not when the element does not offer
/// one, and not for a content item in a list: Finder answers «success» to both
/// presses and selects nothing. A web page's list is layout, so it keeps the press.
/// Ancestors that cannot be read (`nil`) mean a real click; they are asked for a
/// content item only.
func pressesInBackground(
    role: String,
    offersPress: Bool,
    ancestorRoles: () -> [String]?
) -> Bool {
    guard offersPress else { return false }
    guard CONTENT_ROLES.contains(role) else { return true }
    guard let ancestors = ancestorRoles() else { return false }
    return ancestors.contains("AXWebArea") || !ancestors.contains(where: SELECTION_ROLES.contains)
}

/// The actions the element itself lists; none when they cannot be read.
func actionNames(_ element: AXUIElement) -> [String] {
    AXUIElementSetMessagingTimeout(element, AX_MESSAGING_TIMEOUT_SECONDS)
    var names: CFArray?
    guard AXUIElementCopyActionNames(element, &names) == .success else { return [] }
    return names as? [String] ?? []
}

/// What a fill of an item's name is told. The tool looks for «name of an item» in
/// it (`desktop-wire.ts`).
let ITEM_NAME_NOT_A_FIELD = "that is the name of an item, not a field"

/// Is this text the NAME of something one opens (a file in Finder), not a field to
/// fill? Finder takes a new value there, shows it, and renames nothing.
func namesAnItem(actions: [String]) -> Bool {
    actions.contains("AXOpen")
}

/// The roles above an element, nearest first, up to its window (or the web page
/// it is in); `nil` when one of them cannot be read.
func ancestorRoles(_ element: AXUIElement) -> [String]? {
    var roles: [String] = []
    var current = element
    while roles.count < MAX_ANCESTORS {
        AXUIElementSetMessagingTimeout(current, AX_MESSAGING_TIMEOUT_SECONDS)
        var value: CFTypeRef?
        guard
            AXUIElementCopyAttributeValue(current, kAXParentAttribute as CFString, &value) == .success,
            let parent = asAXElement(value)
        else { return nil }
        AXUIElementSetMessagingTimeout(parent, AX_MESSAGING_TIMEOUT_SECONDS)
        guard let role = stringAttribute(parent, kAXRoleAttribute) else { return nil }
        roles.append(role)
        if ["AXWebArea", "AXWindow", "AXApplication"].contains(role) { return roles }
        current = parent
    }
    return nil
}

/// Does a front click at the node's point reach the node? `hit` is what the
/// system finds at that point; it must be the node or lie inside it. A list row
/// scrolled under the toolbar puts the toolbar's control there instead, in the
/// same window, so `covered` alone lets that click through. No answer, or a
/// chain that cannot be followed, means it does not.
func clickReachesNode<Element>(
    hit: Element?,
    isNode: (Element) -> Bool,
    parent: (Element) -> Element?
) -> Bool {
    var current = hit
    var steps = 0
    while let element = current, steps <= MAX_ANCESTORS {
        if isNode(element) { return true }
        current = parent(element)
        steps += 1
    }
    return false
}

/// `clickReachesNode` over AX: the element the system finds at a wire point
/// (top-left of the primary display, as AX's own space), its parents.
func pointReachesElement(_ point: CGPoint, _ node: AXUIElement) -> Bool {
    let system = AXUIElementCreateSystemWide()
    AXUIElementSetMessagingTimeout(system, AX_MESSAGING_TIMEOUT_SECONDS)
    var found: AXUIElement?
    let hit = AXUIElementCopyElementAtPosition(system, Float(point.x), Float(point.y), &found) == .success
        ? found : nil
    return clickReachesNode(
        hit: hit,
        isNode: { CFEqual($0, node) },
        parent: { element in
            AXUIElementSetMessagingTimeout(element, AX_MESSAGING_TIMEOUT_SECONDS)
            var value: CFTypeRef?
            guard AXUIElementCopyAttributeValue(element, kAXParentAttribute as CFString, &value) == .success
            else { return nil }
            return asAXElement(value)
        }
    )
}

/// `AXPress` the element: `true` when the app says it did (an Electron app may
/// say so and do nothing — the model re-checks with a screenshot).
func pressElement(_ element: AXUIElement) -> Bool {
    AXUIElementPerformAction(element, kAXPressAction as CFString) == .success
}

/// SET the element's value (OD2: replaces it). `false`: the field takes none.
func setElementValue(_ element: AXUIElement, _ text: String) -> Bool {
    var settable: DarwinBoolean = false
    guard
        AXUIElementIsAttributeSettable(element, kAXValueAttribute as CFString, &settable) == .success,
        settable.boolValue
    else { return false }
    return AXUIElementSetAttributeValue(element, kAXValueAttribute as CFString, text as CFTypeRef)
        == .success
}
