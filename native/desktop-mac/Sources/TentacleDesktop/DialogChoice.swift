import ApplicationServices
import CoreGraphics
import Foundation

/// Which dialog button would this input press? (docs/fix/desktop-sheet-dialog.md D3)
///
/// Only the helper knows, at the moment it acts. It reports FACTS — the dialog's
/// identifier, its buttons' identifiers and roles — and judges nothing: the TS side
/// decides which button is asked about (`packages/core/src/desktop-dialog.ts`). An input
/// that would press a button the request did not name is refused `dialog_choice`
/// before anything is posted.
///
/// READ-ONLY: nothing here acts. The rule is PURE over `DialogElement`, so the
/// tests run it on a tree of their own.

/// One button as the wire reports it. The title is for the person to read.
struct DialogButton: Hashable {
    var label: String
    var id: String = ""
    var isDefault = false
    var isCancel = false

    var json: [String: Any] {
        ["label": label, "id": id, "default": isDefault, "cancel": isCancel]
    }
}

/// What an input would press, and in which dialog. `presses` empty: a dialog whose
/// buttons cannot be read. `buttons`: how many it has, 0 when that is not known.
struct DialogChoice: Equatable {
    var dialog: String = ""
    var buttons: Int
    var presses: [DialogButton]
    /// Shown to the person; never compared.
    var text: String = ""

    /// The same dialog and buttons, in any order.
    func isSameChoice(as other: DialogChoice) -> Bool {
        func counted(_ buttons: [DialogButton]) -> [DialogButton: Int] {
            buttons.reduce(into: [:]) { $0[$1, default: 0] += 1 }
        }
        return dialog == other.dialog && buttons == other.buttons
            && counted(presses) == counted(other.presses)
    }

    var json: [String: Any] {
        ["dialog": dialog, "buttons": buttons, "presses": presses.map(\.json), "text": text]
    }
}

/// The wire's `input.choice` → what the request names (nil when absent or malformed).
func namedChoice(_ object: [String: Any]?) -> DialogChoice? {
    guard
        let object,
        let dialog = object["dialog"] as? String,
        let buttons = (object["buttons"] as? NSNumber)?.intValue,
        let raw = object["presses"] as? [[String: Any]]
    else { return nil }
    let presses = raw.compactMap { one -> DialogButton? in
        guard
            let label = one["label"] as? String,
            let id = one["id"] as? String,
            let isDefault = one["default"] as? Bool,
            let isCancel = one["cancel"] as? Bool
        else { return nil }
        return DialogButton(label: label, id: id, isDefault: isDefault, isCancel: isCancel)
    }
    guard presses.count == raw.count else { return nil }
    return DialogChoice(dialog: dialog, buttons: buttons, presses: presses)
}

/// One accessibility element as the rule reads it.
protocol DialogElement: Equatable {
    var role: String { get }
    var subrole: String { get }
    /// A window's `AXModal`.
    var modal: Bool { get }
    /// The title, else the description ("" when it has neither).
    var label: String { get }
    /// `AXIdentifier` ("" when it has none): the same in every language.
    var identifier: String { get }
    /// A static text's words.
    var text: String { get }
    var frame: CGRect? { get }
    var parent: Self? { get }
    var children: [Self] { get }
    /// `AXDefaultButton`: what Return presses.
    var defaultButton: Self? { get }
    /// `AXCancelButton`.
    var cancelButton: Self? { get }
}

/// How one input reaches a button.
enum DialogPress: Equatable {
    /// The pointer goes down at a point (or on a node whose centre it is).
    case pointer(CGPoint)
    /// Return, or a text with a newline in it.
    case enter
    /// Space, or a text: the focused button, if a button has the focus.
    case focused
    /// A text with a newline: both of the above.
    case typedEnter
    /// A chord with cmd, ctrl or alt: any button may own it.
    case chord
}

/// The D3 table: what one chord may press (`nil`: no button — esc, tab, arrows,
/// a plain character).
func dialogPress(chord: String) -> DialogPress? {
    let parts = chord.split(separator: "+", omittingEmptySubsequences: false).map(String.init)
    if parts.dropLast().contains(where: { ["cmd", "ctrl", "alt"].contains($0) }) { return .chord }
    switch parts.last {
    case "enter": return .enter
    case "space": return .focused
    default: return nil
    }
}

func dialogPress(text: String) -> DialogPress {
    text.contains(where: \.isNewline) ? .typedEnter : .focused
}

func dialogPress(mouse: MouseAction) -> DialogPress? {
    switch mouse.action {
    case "click", "double", "drag": return .pointer(CGPoint(x: mouse.x, y: mouse.y))
    default: return nil
    }
}

/// Deeper than any real tree: only a parent cycle gets here.
let MAX_PARENTS = 200
/// A dialog's own part is small. One larger than this is «unreadable», never
/// «it has only these buttons».
let DIALOG_MAX_NODES = 400
let DIALOG_TEXT_MAX_CHARS = 1000

/// A list's rows are content, not the dialog's buttons (an open panel's files).
private let LIST_ROLES: Set<String> = ["AXList", "AXTable", "AXOutline", "AXBrowser", "AXGrid"]
/// The window's own title-bar buttons choose nothing.
private let TITLE_BAR_SUBROLES: Set<String> = [
    "AXCloseButton", "AXMinimizeButton", "AXZoomButton", "AXFullScreenButton",
]

func isDialog<E: DialogElement>(_ element: E) -> Bool {
    if element.role == "AXSheet" { return true }
    let subrole = element.subrole
    if subrole == "AXApplicationDialog" || subrole == "AXApplicationAlertDialog" { return true }
    guard element.role == "AXWindow" else { return false }
    return subrole == "AXDialog" || subrole == "AXSystemDialog" || element.modal
}

/// The nearest dialog an element is in (itself included).
func enclosingDialog<E: DialogElement>(_ element: E?) -> E? {
    var current = element
    var steps = 0
    while let here = current, steps <= MAX_PARENTS {
        if isDialog(here) { return here }
        current = here.parent
        steps += 1
    }
    return nil
}

/// The sheet on top of a window: a sheet can hold a sheet, and the innermost one
/// has the keyboard.
func innermostSheet<E: DialogElement>(_ window: E?) -> E? {
    var found: E?
    var current = window
    var steps = 0
    while let here = current, steps <= MAX_PARENTS {
        current = here.children.first { $0.role == "AXSheet" }
        if let current { found = current }
        steps += 1
    }
    return found
}

func isChoiceButton<E: DialogElement>(_ element: E) -> Bool {
    element.role == "AXButton" && !TITLE_BAR_SUBROLES.contains(element.subrole)
}

/// The button an element is, or is inside of, without leaving its dialog.
private func enclosingButton<E: DialogElement>(_ element: E?) -> E? {
    var current = element
    var steps = 0
    while let here = current, steps <= MAX_PARENTS, !isDialog(here) {
        if isChoiceButton(here) { return here }
        current = here.parent
        steps += 1
    }
    return nil
}

/// A dialog's own buttons and words, breadth first, so its buttons come before
/// anything deep. `buttons` is nil when it is too large to read whole.
func dialogParts<E: DialogElement>(_ dialog: E) -> (buttons: [E]?, text: String) {
    var buttons: [E] = []
    var words: [String] = []
    var queue = dialog.children
    var next = 0
    while next < queue.count {
        if next >= DIALOG_MAX_NODES { return (nil, dialogText(words)) }
        let element = queue[next]
        next += 1
        if isChoiceButton(element) {
            buttons.append(element)
            continue
        }
        if element.role == "AXStaticText", !element.text.isEmpty { words.append(element.text) }
        if !LIST_ROLES.contains(element.role) { queue.append(contentsOf: element.children) }
    }
    return (buttons, dialogText(words))
}

private func dialogText(_ words: [String]) -> String {
    String(words.joined(separator: " ").prefix(DIALOG_TEXT_MAX_CHARS))
}

/// What Return presses. A save sheet names no default button, but its identifiers
/// tell it: with the focus in one of its text fields Return is `OKButton` (measured
/// in both fields). Anywhere else in it that is not proven, so it stays unknown.
private func returnButton<E: DialogElement>(_ dialog: E, focused: E?) -> E? {
    if let standard = dialog.defaultButton { return standard }
    guard dialog.identifier == "save-panel", focused?.role == "AXTextField" else { return nil }
    let saves = (dialogParts(dialog).buttons ?? []).filter { $0.identifier == "OKButton" }
    return saves.count == 1 ? saves.first : nil
}

/// PURE: what `press` would press, or `nil` when it presses no dialog button.
/// `at`: the element the system finds at the pointer (or the node it names).
/// `focused`: the element with the keyboard. `window`: the window the input is
/// for. Each is read only when the press needs it.
///
/// A dialog whose button cannot be told from the others is ALL its buttons; one
/// whose buttons cannot be read is an empty list (the TS side asks).
func dialogChoice<E: DialogElement>(
    _ press: DialogPress,
    at: () -> E?,
    focused: () -> E?,
    window: () -> E?
) -> DialogChoice? {
    func chosen(_ dialog: E, _ one: [E]?) -> DialogChoice {
        let parts = dialogParts(dialog)
        let standard = dialog.defaultButton
        let cancel = dialog.cancelButton
        return DialogChoice(
            dialog: dialog.identifier,
            buttons: parts.buttons?.count ?? 0,
            presses: (one ?? parts.buttons ?? []).map {
                DialogButton(
                    label: $0.label,
                    id: $0.identifier,
                    isDefault: $0 == standard,
                    isCancel: $0 == cancel
                )
            },
            text: parts.text
        )
    }

    if case let .pointer(point) = press {
        guard let hit = at() else {
            // Nothing readable under the pointer: if a dialog is up, it may be any button.
            let top = window()
            return (innermostSheet(top) ?? enclosingDialog(top)).map { chosen($0, nil) }
        }
        guard let dialog = enclosingDialog(hit) else { return nil }
        if let button = enclosingButton(hit) { return chosen(dialog, [button]) }
        // Some apps answer with the container: a button's own frame still counts.
        guard let buttons = dialogParts(dialog).buttons else { return chosen(dialog, nil) }
        let under = buttons.first { $0.frame?.contains(point) == true }
        return under.map { chosen(dialog, [$0]) }
    }

    let holder = focused()
    let top = enclosingDialog(holder) == nil ? window() : nil
    guard let dialog = enclosingDialog(holder) ?? innermostSheet(top) ?? enclosingDialog(top)
    else { return nil }
    let button = enclosingButton(holder)
    switch press {
    case .focused:
        return button.map { chosen(dialog, [$0]) }
    case .enter:
        return chosen(dialog, returnButton(dialog, focused: holder).map { [$0] })
    case .typedEnter:
        guard let standard = returnButton(dialog, focused: holder) else { return chosen(dialog, nil) }
        return chosen(dialog, [standard] + [button].compactMap { $0 }.filter { $0 != standard })
    case .chord, .pointer:
        return chosen(dialog, nil)
    }
}

/// May this input go on? Only when what it would press is exactly what the request
/// named: no dialog and no name, or the same dialog and buttons. A name with no
/// dialog left is refused too, so an approved press never hits what was underneath.
func requireChoice(_ found: DialogChoice?, named: DialogChoice?, done: Int? = nil) throws {
    switch (found, named) {
    case (nil, nil): return
    case let (found?, named?) where found.isSameChoice(as: named): return
    default: break
    }
    throw HelperError(
        code: FailureCode.dialogChoice,
        message: "that presses a button of a dialog",
        choice: found,
        done: done
    )
}

/// The background press of a node, in its one safe order: the dialog's button is
/// checked, then the token, and only then `press`. `false`: the app took no press.
func pressIfChosen(
    _ found: DialogChoice?,
    named: DialogChoice?,
    stillArmed: () throws -> Void,
    press: () -> Bool
) throws -> Bool {
    try requireChoice(found, named: named)
    try stillArmed()
    return press()
}

// MARK: - over AX

/// The tree walk's own `children`, under a name `LiveElement` does not shadow.
private func childElements(_ element: AXUIElement) -> [AXUIElement] { children(element) }

/// A live element. Every read has the helper's own AX deadline.
struct LiveElement: DialogElement {
    let element: AXUIElement

    init(_ element: AXUIElement) {
        AXUIElementSetMessagingTimeout(element, AX_MESSAGING_TIMEOUT_SECONDS)
        self.element = element
    }

    static func == (a: LiveElement, b: LiveElement) -> Bool { CFEqual(a.element, b.element) }

    private func other(_ attribute: String) -> LiveElement? {
        var value: CFTypeRef?
        guard AXUIElementCopyAttributeValue(element, attribute as CFString, &value) == .success
        else { return nil }
        return asAXElement(value).map(LiveElement.init)
    }

    var role: String { stringAttribute(element, kAXRoleAttribute) ?? "" }
    var subrole: String { stringAttribute(element, kAXSubroleAttribute) ?? "" }
    var modal: Bool { boolAttribute(element, kAXModalAttribute) ?? false }
    var label: String {
        let title = stringAttribute(element, kAXTitleAttribute) ?? ""
        return title.isEmpty ? stringAttribute(element, kAXDescriptionAttribute) ?? "" : title
    }
    var identifier: String { stringAttribute(element, kAXIdentifierAttribute) ?? "" }
    var text: String { stringAttribute(element, kAXValueAttribute) ?? label }
    var frame: CGRect? { frameOf(element) }
    var parent: LiveElement? { other(kAXParentAttribute) }
    var children: [LiveElement] { childElements(element).map(LiveElement.init) }
    var defaultButton: LiveElement? { other(kAXDefaultButtonAttribute) }
    var cancelButton: LiveElement? { other(kAXCancelButtonAttribute) }
    /// An application's `AXFocusedWindow`: its innermost sheet while one is up.
    var focusedWindow: LiveElement? { other(kAXFocusedWindowAttribute) }
}

/// What the system finds at a wire point.
func elementAt(_ point: CGPoint) -> LiveElement? {
    let system = AXUIElementCreateSystemWide()
    AXUIElementSetMessagingTimeout(system, AX_MESSAGING_TIMEOUT_SECONDS)
    var found: AXUIElement?
    guard
        AXUIElementCopyElementAtPosition(system, Float(point.x), Float(point.y), &found) == .success
    else { return nil }
    return found.map(LiveElement.init)
}

/// `dialogChoice` on the live desktop, for an input to this window. `node`: the
/// element a background press goes to; without it a click is looked up by point.
func liveDialogChoice(
    _ press: DialogPress?,
    fact: WindowFact,
    node: AXUIElement? = nil
) -> DialogChoice? {
    guard let press else { return nil }
    return dialogChoice(
        press,
        at: {
            if let node { return LiveElement(node) }
            if case let .pointer(point) = press { return elementAt(point) }
            return nil
        },
        focused: {
            // A service-owned panel: either process may know the focused element.
            for pid in [fact.pid, fact.hostPid].compactMap({ $0 }) {
                let application = LiveElement(AXUIElementCreateApplication(pid)).element
                var value: CFTypeRef?
                let read = AXUIElementCopyAttributeValue(
                    application, kAXFocusedUIElementAttribute as CFString, &value
                )
                if read == .success, let element = asAXElement(value) { return LiveElement(element) }
            }
            return nil
        },
        window: {
            CGWindowID(fact.id).flatMap { number in
                findWindowElement(
                    owner: fact.pid,
                    host: fact.hostPid,
                    id: number,
                    fallbackTitle: fact.title,
                    fallbackFrame: fact.frame
                )
            }.map(LiveElement.init)
        }
    )
}
