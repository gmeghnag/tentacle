import CoreGraphics
import XCTest

@testable import tentacle_desktop

/// docs/fix/desktop-sheet-dialog.md D3 (T8): which dialog button an input would
/// press, row by row, over a tree of plain objects. No window, no grant.
private final class Node: DialogElement {
    var role: String
    var subrole = ""
    var modal = false
    var label: String
    var text = ""
    var frame: CGRect?
    weak var parent: Node?
    var children: [Node] = []
    var defaultButton: Node?

    init(_ role: String, _ label: String = "", _ children: [Node] = []) {
        self.role = role
        self.label = label
        self.children = children
        for child in children { child.parent = self }
    }
}

final class DialogChoiceTests: XCTestCase {
    private let point = CGPoint(x: 10, y: 10)

    /// TextEdit's document, its sheet «keep this document?», and its three buttons.
    private struct Scene {
        let window: Node
        let body: Node
        let sheet: Node
        let delete: Node
        let cancel: Node
        let save: Node
        let field: Node
    }

    private func scene() -> Scene {
        let delete = Node("AXButton", "Delete")
        let cancel = Node("AXButton", "Cancel")
        let save = Node("AXButton", "Save")
        let field = Node("AXTextField", "Name")
        let words = Node("AXStaticText")
        words.text = "Do you want to keep this new document?"
        let group = Node("AXGroup", "", [words, field, delete, cancel, save])
        let sheet = Node("AXSheet", "", [group])
        sheet.defaultButton = save
        let body = Node("AXTextArea", "body")
        let window = Node("AXWindow", "Untitled", [body, sheet])
        return Scene(
            window: window, body: body, sheet: sheet,
            delete: delete, cancel: cancel, save: save, field: field
        )
    }

    private func presses(
        _ press: DialogPress, at: Node? = nil, focused: Node? = nil, window: Node? = nil
    ) -> [String]? {
        dialogChoice(press, at: { at }, focused: { focused }, window: { window })?.presses
    }

    // MARK: the table

    func testAClickPressesTheButtonAtItsPointAndNothingElse() {
        let s = scene()
        XCTAssertEqual(presses(.pointer(point), at: s.delete), ["Delete"])
        // The label inside a button is the button.
        let inner = Node("AXStaticText", "Delete")
        s.delete.children = [inner]
        inner.parent = s.delete
        XCTAssertEqual(presses(.pointer(point), at: inner), ["Delete"])
        // Beside the buttons, and outside the sheet: nothing is chosen.
        XCTAssertNil(presses(.pointer(point), at: s.field))
        XCTAssertNil(presses(.pointer(point), at: s.body))
    }

    func testAContainerAnsweredForAButtonStillFindsItByFrame() {
        let s = scene()
        s.delete.frame = CGRect(x: 0, y: 0, width: 80, height: 20)
        XCTAssertEqual(presses(.pointer(point), at: s.sheet), ["Delete"])
        XCTAssertNil(presses(.pointer(CGPoint(x: 200, y: 200)), at: s.sheet))
    }

    func testAnUnreadablePointUnderADialogIsEveryButton() {
        let s = scene()
        XCTAssertEqual(presses(.pointer(point), window: s.window), ["Delete", "Cancel", "Save"])
        XCTAssertNil(presses(.pointer(point), window: Node("AXWindow", "plain")))
    }

    func testEnterPressesTheDefaultButton() {
        let s = scene()
        XCTAssertEqual(presses(.enter, focused: s.field, window: s.window), ["Save"])
        // The focus is not known: the window's open sheet has the keyboard.
        XCTAssertEqual(presses(.enter, window: s.window), ["Save"])
        // No default button is readable → any of them.
        s.sheet.defaultButton = nil
        XCTAssertEqual(presses(.enter, focused: s.field), ["Delete", "Cancel", "Save"])
    }

    func testSpaceAndTextPressTheFocusedButtonOnly() {
        let s = scene()
        XCTAssertEqual(presses(.focused, focused: s.delete), ["Delete"])
        XCTAssertNil(presses(.focused, focused: s.field))
        XCTAssertEqual(presses(.typedEnter, focused: s.field), ["Save"])
        XCTAssertEqual(presses(.typedEnter, focused: s.delete), ["Save", "Delete"])
    }

    func testAChordMayPressAnyButton() {
        let s = scene()
        XCTAssertEqual(presses(.chord, focused: s.field), ["Delete", "Cancel", "Save"])
        XCTAssertNil(presses(.chord, focused: s.body, window: Node("AXWindow", "plain")))
    }

    func testWhichInputsReachAButtonAtAll() {
        XCTAssertEqual(dialogPress(chord: "enter"), .enter)
        XCTAssertEqual(dialogPress(chord: "shift+enter"), .enter)
        XCTAssertEqual(dialogPress(chord: "space"), .focused)
        for chord in ["cmd+d", "ctrl+enter", "alt+space", "cmd+shift+z"] {
            XCTAssertEqual(dialogPress(chord: chord), .chord, chord)
        }
        for chord in ["esc", "tab", "down", "d", "shift+tab"] {
            XCTAssertNil(dialogPress(chord: chord), chord)
        }
        XCTAssertEqual(dialogPress(text: "a\nb"), .typedEnter)
        XCTAssertEqual(dialogPress(text: "ab"), .focused)
        func mouse(_ action: String) -> DialogPress? {
            dialogPress(mouse: MouseAction(action: action, x: 10, y: 10))
        }
        for action in ["click", "double", "drag"] { XCTAssertEqual(mouse(action), .pointer(point)) }
        for action in ["move", "right", "scroll"] { XCTAssertNil(mouse(action)) }
    }

    // MARK: what a dialog is

    func testEveryKindOfDialogAndNoOrdinaryWindow() {
        func inside(_ make: (Node) -> Node) -> [String]? {
            let button = Node("AXButton", "OK")
            let holder = make(button)
            _ = holder // keep the tree alive: `parent` is weak
            return withExtendedLifetime(holder) { presses(.pointer(point), at: button) }
        }
        for subrole in ["AXDialog", "AXSystemDialog"] {
            XCTAssertEqual(inside { b in
                let w = Node("AXWindow", "", [b]); w.subrole = subrole; return w
            }, ["OK"], subrole)
        }
        for subrole in ["AXApplicationDialog", "AXApplicationAlertDialog"] {
            XCTAssertEqual(inside { b in
                let g = Node("AXGroup", "", [b]); g.subrole = subrole; return g
            }, ["OK"], subrole)
        }
        XCTAssertEqual(inside { b in
            let w = Node("AXWindow", "", [b]); w.modal = true; return w
        }, ["OK"])
        XCTAssertNil(inside { b in
            let w = Node("AXWindow", "", [b]); w.subrole = "AXStandardWindow"; return w
        })
    }

    func testTheInnermostSheetHasTheKeyboard() {
        let s = scene()
        let replace = Node("AXButton", "Replace")
        let nested = Node("AXSheet", "", [replace])
        nested.defaultButton = replace
        nested.parent = s.sheet
        s.sheet.children.append(nested)
        XCTAssertEqual(presses(.enter, window: s.window), ["Replace"])
    }

    func testTheTitleBarsButtonsChooseNothing() {
        let close = Node("AXButton", "")
        close.subrole = "AXCloseButton"
        let window = Node("AXWindow", "", [close, Node("AXButton", "OK")])
        window.subrole = "AXDialog"
        XCTAssertNil(presses(.pointer(point), at: close))
        XCTAssertEqual(presses(.chord, focused: window), ["OK"])
    }

    func testAListsRowsAreNotTheDialogsButtons() {
        let s = scene()
        let list = Node("AXOutline", "", [Node("AXButton", "a file")])
        list.parent = s.sheet
        s.sheet.children.append(list)
        XCTAssertEqual(presses(.chord, focused: s.field), ["Delete", "Cancel", "Save"])
    }

    func testADialogTooLargeToReadIsUnreadableNotPartlyRead() {
        let many = (0...DIALOG_MAX_NODES).map { _ in Node("AXGroup") }
        let sheet = Node("AXSheet", "", [Node("AXButton", "Cancel")] + many)
        XCTAssertEqual(presses(.chord, focused: sheet), [])
    }

    func testTheTextIsTheDialogsOwnAndBounded() {
        let s = scene()
        func text() -> String? {
            dialogChoice(.pointer(point), at: { s.delete }, focused: { nil }, window: { nil })?.text
        }
        XCTAssertEqual(text(), "Do you want to keep this new document?")
        let long = Node("AXStaticText")
        long.text = String(repeating: "x", count: 5000)
        long.parent = s.sheet
        s.sheet.children.append(long)
        XCTAssertEqual(text()?.count, DIALOG_TEXT_MAX_CHARS)
    }

    // MARK: the refusal

    func testOnlyTheNamedButtonsPass() {
        let delete = DialogChoice(presses: ["Delete"], text: "Keep it?")
        XCTAssertNoThrow(try requireChoice(nil, named: nil))
        XCTAssertNoThrow(try requireChoice(delete, named: ["Delete"]))
        let two = DialogChoice(presses: ["Save", "Delete"], text: "")
        XCTAssertNoThrow(try requireChoice(two, named: ["Delete", "Save"]))
        XCTAssertNoThrow(try requireChoice(DialogChoice(presses: [], text: ""), named: []))

        func refused(_ found: DialogChoice?, _ named: [String]?) -> HelperError? {
            do { try requireChoice(found, named: named, done: 2) } catch { return error as? HelperError }
            return nil
        }
        let missing = refused(delete, nil)
        XCTAssertEqual(missing?.code, "dialog_choice")
        XCTAssertEqual(missing?.choice, delete)
        XCTAssertEqual(missing?.done, 2)
        XCTAssertEqual(refused(delete, ["Cancel"])?.code, "dialog_choice")
        XCTAssertEqual(refused(DialogChoice(presses: [], text: ""), nil)?.code, "dialog_choice")
        // The dialog closed meanwhile: an approved press must not hit what was under it.
        XCTAssertEqual(refused(nil, ["Delete"])?.code, "dialog_choice")
        XCTAssertNil(refused(nil, ["Delete"])?.choice)
    }

    // Mutation: skip the check on the background press → Delete is pressed → red.
    func testABackgroundPressIsCheckedBeforeItHappens() throws {
        let delete = DialogChoice(presses: ["Delete"], text: "")
        var pressed = 0
        func press(named: [String]?, stillArmed: () throws -> Void = {}) throws -> Bool {
            try pressIfChosen(delete, named: named, stillArmed: stillArmed) { pressed += 1; return true }
        }
        XCTAssertThrowsError(try press(named: nil))
        XCTAssertThrowsError(try press(named: ["Cancel"]))
        XCTAssertThrowsError(
            try press(named: ["Delete"]) { throw HelperError(code: FailureCode.stopped, message: "") }
        )
        XCTAssertEqual(pressed, 0)
        XCTAssertTrue(try press(named: ["Delete"]))
        XCTAssertEqual(pressed, 1)
    }

    func testAChordListStopsBeforeTheRefusedOneAndSaysHowFarItGot() throws {
        let latch = ActionLatch(clock: { 0 })
        _ = latch.arm(
            ArmedToken(
                token: "t", window: nil, app: "", title: "", session: "s", kind: "once", expiresAt: 10
            ),
            controls: ControlFacts(hotkey: true, inputTap: true)
        )
        var posted = 0
        func run(named: [String]?) -> HelperError? {
            do {
                try postChords(
                    ["down", "down", "enter", "down"],
                    latch: latch,
                    token: "t",
                    named: named,
                    choice: { $0 == "enter" ? DialogChoice(presses: ["Delete"], text: "") : nil },
                    post: { _ in posted += 1 }
                )
            } catch { return error as? HelperError }
            return nil
        }
        let refusal = run(named: nil)
        XCTAssertEqual(refusal?.code, "dialog_choice")
        XCTAssertEqual(refusal?.done, 2)
        XCTAssertEqual(posted, 4) // two chords, a down and an up each

        // The name is for the FIRST chord, and is spent there.
        posted = 0
        try postChords(
            ["enter", "down"],
            latch: latch,
            token: "t",
            named: ["Delete"],
            choice: { $0 == "enter" ? DialogChoice(presses: ["Delete"], text: "") : nil },
            post: { _ in posted += 1 }
        )
        XCTAssertEqual(posted, 4)
        posted = 0
        XCTAssertThrowsError(
            try postChords(
                ["enter", "enter"],
                latch: latch,
                token: "t",
                named: ["Delete"],
                choice: { _ in DialogChoice(presses: ["Delete"], text: "") },
                post: { _ in posted += 1 }
            )
        )
        XCTAssertEqual(posted, 2)
    }

    // MARK: the wire

    func testTheRequestNamesItsButtonsAndTheRefusalCarriesThem() throws {
        let line = #"{"id":1,"op":"input","input":{"kind":"keys","chords":["enter"],"choice":{"presses":["Delete"]}}}"#
        guard case let .request(request) = decodeRequest(line) else { return XCTFail("unparseable") }
        XCTAssertEqual(request.inputChoice, ["Delete"])
        let error = HelperError(
            code: FailureCode.dialogChoice,
            message: "m",
            choice: DialogChoice(presses: ["Delete"], text: "Keep it?"),
            done: 1
        )
        XCTAssertEqual(
            try encodeReply(.refused(id: 1, error)),
            #"{"error":{"choice":{"done":1,"presses":["Delete"],"text":"Keep it?"},"code":"dialog_choice","message":"m"},"id":1,"ok":false}"#
        )
        XCTAssertEqual(
            try encodeReply(.refused(id: 1, HelperError(code: "moved", message: "m"))),
            #"{"error":{"code":"moved","message":"m"},"id":1,"ok":false}"#
        )
    }
}
