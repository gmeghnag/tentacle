import CoreGraphics
import XCTest

@testable import tentacle_desktop

/// docs/fix/desktop-sheet-dialog.md D3 (T8): which dialog button an input would
/// press, row by row, over a tree of plain objects. No window, no grant.
final class Node: DialogElement {
    var role: String
    var subrole = ""
    var modal = false
    var label: String
    var text = ""
    var frame: CGRect?
    weak var parent: Node?
    var children: [Node] = []
    var identifier = ""
    var defaultButton: Node?
    var cancelButton: Node?

    init(_ role: String, _ label: String = "", _ children: [Node] = []) {
        self.role = role
        self.label = label
        self.children = children
        for child in children { child.parent = self }
    }

    static func == (a: Node, b: Node) -> Bool { a === b }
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
        dialogChoice(press, at: { at }, focused: { focused }, window: { window })?.presses.map(\.label)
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

    // MARK: the facts

    /// The choice a press makes in the scene, with every fact.
    private func facts(_ press: DialogPress, at: Node? = nil, focused: Node? = nil) -> DialogChoice? {
        dialogChoice(press, at: { at }, focused: { focused }, window: { nil })
    }

    // TextEdit's save sheet as measured: identifiers, and no default or cancel button.
    // The titles are Japanese: no fact depends on them.
    func testASaveSheetReportsItsIdentifiers() {
        let s = scene()
        s.sheet.identifier = "save-panel"
        s.sheet.defaultButton = nil
        s.delete.identifier = "DontSaveButton"
        s.delete.label = "削除"
        s.save.identifier = "OKButton"
        XCTAssertEqual(
            facts(.pointer(point), at: s.delete),
            DialogChoice(
                dialog: "save-panel", buttons: 3,
                presses: [DialogButton(label: "削除", id: "DontSaveButton")],
                text: "Do you want to keep this new document?"
            )
        )
    }

    // A save sheet names no default button; measured: Enter in either of its text
    // fields saves. Mutations: drop the rule, the focus, the panel or the id → red.
    func testEnterInASaveSheetsTextFieldIsItsSaveButton() {
        let s = scene()
        s.sheet.identifier = "save-panel"
        s.sheet.defaultButton = nil
        s.save.identifier = "OKButton"
        s.save.label = "保存"
        let saves = [DialogButton(label: "保存", id: "OKButton")]
        XCTAssertEqual(facts(.enter, focused: s.field)?.presses, saves)
        XCTAssertEqual(facts(.typedEnter, focused: s.field)?.presses, saves)
        // Not proven anywhere else: any of the buttons.
        XCTAssertEqual(facts(.enter, focused: s.delete)?.presses.count, 3)
        XCTAssertEqual(presses(.enter, window: s.window)?.count, 3)
        XCTAssertEqual(facts(.chord, focused: s.field)?.presses.count, 3)
        s.sheet.identifier = ""
        XCTAssertEqual(facts(.enter, focused: s.field)?.presses.count, 3)
        s.sheet.identifier = "save-panel"
        s.save.identifier = ""
        XCTAssertEqual(facts(.enter, focused: s.field)?.presses.count, 3)
    }

    // Mutation: report the cancel button as the default one, or neither → red.
    func testAnAlertReportsItsDefaultAndCancelButtons() {
        let s = scene()
        s.sheet.cancelButton = s.cancel
        for (node, id) in [(s.save, "action-button-1"), (s.cancel, "action-button-2"), (s.delete, "action-button-3")] {
            node.identifier = id
        }
        s.cancel.label = "Abbrechen"
        let all = facts(.chord, focused: s.field)
        XCTAssertEqual(all?.dialog, "")
        XCTAssertEqual(all?.buttons, 3)
        XCTAssertEqual(all?.presses, [
            DialogButton(label: "Delete", id: "action-button-3"),
            DialogButton(label: "Abbrechen", id: "action-button-2", isCancel: true),
            DialogButton(label: "Save", id: "action-button-1", isDefault: true),
        ])
        XCTAssertEqual(facts(.pointer(point), at: s.cancel)?.presses.map(\.isCancel), [true])
    }

    // One press, but the count is the dialog's. Mutation: count `presses` → red.
    func testTheCountIsTheDialogsNotThePresss() {
        let s = scene()
        XCTAssertEqual(facts(.pointer(point), at: s.save)?.buttons, 3)
        let alone = Node("AXButton", "OK")
        let sheet = Node("AXSheet", "", [alone])
        XCTAssertEqual(facts(.pointer(point), at: alone)?.buttons, 1)
        // Too large to count: not known, never «one».
        let many = (0...DIALOG_MAX_NODES).map { _ in Node("AXGroup") }
        for child in many { child.parent = sheet }
        sheet.children += many
        XCTAssertEqual(facts(.pointer(point), at: alone)?.buttons, 0)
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

    private func pressing(_ labels: String..., text: String = "") -> DialogChoice {
        DialogChoice(buttons: 3, presses: labels.map { DialogButton(label: $0) }, text: text)
    }

    // What was decided on must still hold. Mutation: compare the titles only → red.
    func testTheSameTitleWithOtherFactsIsAnotherChoice() {
        let cancel = DialogChoice(buttons: 2, presses: [DialogButton(label: "OK", isCancel: true)])
        XCTAssertNoThrow(try requireChoice(cancel, named: cancel))
        let changes: [(inout DialogChoice) -> Void] = [
            { $0.presses[0].isCancel = false },
            { $0.presses[0].isDefault = true },
            { $0.presses[0].id = "DontSaveButton" },
            { $0.buttons = 1 },
            { $0.dialog = "save-panel" },
            { $0.presses.append($0.presses[0]) },
        ]
        for (index, change) in changes.enumerated() {
            var found = cancel
            change(&found)
            XCTAssertThrowsError(try requireChoice(found, named: cancel), "\(index)")
        }
    }

    func testOnlyTheNamedButtonsPass() {
        let delete = pressing("Delete", text: "Keep it?")
        XCTAssertNoThrow(try requireChoice(nil, named: nil))
        XCTAssertNoThrow(try requireChoice(delete, named: pressing("Delete")))
        let two = pressing("Save", "Delete")
        XCTAssertNoThrow(try requireChoice(two, named: pressing("Delete", "Save")))
        XCTAssertNoThrow(try requireChoice(pressing(), named: pressing()))

        func refused(_ found: DialogChoice?, _ named: DialogChoice?) -> HelperError? {
            do { try requireChoice(found, named: named, done: 2) } catch { return error as? HelperError }
            return nil
        }
        let missing = refused(delete, nil)
        XCTAssertEqual(missing?.code, "dialog_choice")
        XCTAssertEqual(missing?.choice, delete)
        XCTAssertEqual(missing?.done, 2)
        XCTAssertEqual(refused(delete, pressing("Cancel"))?.code, "dialog_choice")
        XCTAssertEqual(refused(pressing(), nil)?.code, "dialog_choice")
        // The dialog closed meanwhile: an approved press must not hit what was under it.
        XCTAssertEqual(refused(nil, pressing("Delete"))?.code, "dialog_choice")
        XCTAssertNil(refused(nil, pressing("Delete"))?.choice)
    }

    // Mutation: skip the check on the background press → Delete is pressed → red.
    func testABackgroundPressIsCheckedBeforeItHappens() throws {
        let delete = pressing("Delete")
        var pressed = 0
        func press(named: DialogChoice?, stillArmed: () throws -> Void = {}) throws -> Bool {
            try pressIfChosen(delete, named: named, stillArmed: stillArmed) { pressed += 1; return true }
        }
        XCTAssertThrowsError(try press(named: nil))
        XCTAssertThrowsError(try press(named: pressing("Cancel")))
        XCTAssertThrowsError(
            try press(named: pressing("Delete")) { throw HelperError(code: FailureCode.stopped, message: "") }
        )
        XCTAssertEqual(pressed, 0)
        XCTAssertTrue(try press(named: pressing("Delete")))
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
        func run(named: DialogChoice?) -> HelperError? {
            do {
                try postChords(
                    ["down", "down", "enter", "down"],
                    latch: latch,
                    token: "t",
                    named: named,
                    choice: { $0 == "enter" ? pressing("Delete") : nil },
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
            named: pressing("Delete"),
            choice: { $0 == "enter" ? pressing("Delete") : nil },
            post: { _ in posted += 1 }
        )
        XCTAssertEqual(posted, 4)
        posted = 0
        XCTAssertThrowsError(
            try postChords(
                ["enter", "enter"],
                latch: latch,
                token: "t",
                named: pressing("Delete"),
                choice: { _ in pressing("Delete") },
                post: { _ in posted += 1 }
            )
        )
        XCTAssertEqual(posted, 2)
    }

    // MARK: the wire

    func testTheRequestNamesItsButtonsAndTheRefusalCarriesThem() throws {
        let button = #"{"cancel":false,"default":true,"id":"DontSaveButton","label":"削除"}"#
        let named = #""buttons":3,"dialog":"save-panel","presses":[\#(button)]"#
        func decoded(_ choice: String) -> DialogChoice? {
            let line = #"{"id":1,"op":"input","input":{"kind":"keys","chords":["enter"],"choice":\#(choice)}}"#
            guard case let .request(request) = decodeRequest(line) else { return nil }
            return request.inputChoice
        }
        let choice = DialogChoice(
            dialog: "save-panel", buttons: 3,
            presses: [DialogButton(label: "削除", id: "DontSaveButton", isDefault: true)]
        )
        XCTAssertEqual(decoded("{\(named)}"), choice)
        XCTAssertEqual(
            decoded(#"{"buttons":0,"dialog":"","presses":[]}"#), DialogChoice(buttons: 0, presses: [])
        )
        // Titles alone, or one unreadable button: nothing is named.
        XCTAssertNil(decoded(#"{"presses":["Delete"]}"#))
        XCTAssertNil(decoded(#"{"buttons":3,"dialog":"","presses":[\#(button),{"label":"x"}]}"#))

        var reported = choice
        reported.text = "Keep it?"
        let error = HelperError(code: FailureCode.dialogChoice, message: "m", choice: reported, done: 1)
        XCTAssertEqual(
            try encodeReply(.refused(id: 1, error)),
            #"{"error":{"choice":{"buttons":3,"dialog":"save-panel","done":1,"presses":[\#(button)],"text":"Keep it?"},"code":"dialog_choice","message":"m"},"id":1,"ok":false}"#
        )
        XCTAssertEqual(
            try encodeReply(.refused(id: 1, HelperError(code: "moved", message: "m"))),
            #"{"error":{"code":"moved","message":"m"},"id":1,"ok":false}"#
        )
    }
}
