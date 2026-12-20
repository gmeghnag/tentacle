import ApplicationServices
import CoreGraphics
import XCTest

@testable import tentacle_desktop

// docs/fix/desktop-sheet-dialog.md, round 4: an app that does not ANSWER is refused, one
// that has no such attribute is used as before. The real readers and the real post path
// (`postInput`, `pressNode`) run over a fake of the system's accessibility calls.

/// A fake app. Its elements are application elements of pids that do not exist: opaque
/// to the code, and told apart by `CFEqual`.
private final class FakeAX {
    let app: pid_t = 900_001
    private var attributes: [pid_t: [String: CFTypeRef]] = [:]
    /// `[element or nil: [attribute: error]]`: what a read answers instead.
    var errors: [pid_t: [String: AXError]] = [:]
    /// Every read of every element answers this.
    var all: AXError?
    var under: pid_t?
    var reads = 0
    var numbers: [pid_t: CGWindowID] = [:]
    /// The focus moves to `to` only after this many more reads of it.
    var lateFocus: (reads: Int, to: pid_t)?

    func element(_ id: pid_t) -> AXUIElement { AXUIElementCreateApplication(id) }

    func set(_ id: pid_t, _ values: [String: Any], children: [pid_t] = []) {
        var found = values.mapValues { $0 as CFTypeRef }
        if !children.isEmpty {
            found[kAXChildrenAttribute] = children.map(element) as CFArray
            for child in children { attributes[child, default: [:]][kAXParentAttribute] = element(id) }
        }
        attributes[id, default: [:]].merge(found) { $1 }
    }

    func focus(_ id: pid_t?) { attributes[app]?[kAXFocusedUIElementAttribute] = id.map(element) }

    private func id(_ element: AXUIElement) -> pid_t {
        var pid: pid_t = 0
        AXUIElementGetPid(element, &pid)
        return pid
    }

    var source: AXSource {
        AXSource(
            copy: { element, attribute in
                let id = self.id(element)
                self.reads += 1
                if attribute == kAXFocusedUIElementAttribute, let late = self.lateFocus {
                    self.lateFocus = late.reads > 0 ? (late.reads - 1, late.to) : nil
                    if late.reads == 0 { self.focus(late.to) }
                }
                if let error = self.all ?? self.errors[id]?[attribute] { return (error, nil) }
                // An attribute nobody set is one the app does not have.
                guard let value = self.attributes[id]?[attribute] else {
                    return (.attributeUnsupported, nil)
                }
                return (.success, value)
            },
            at: { _ in
                if let error = self.all { return (error, nil) }
                return self.under.map { (.success, self.element($0)) } ?? (.noValue, nil)
            },
            number: { element in
                if let error = self.all { return (error, 0) }
                return self.numbers[self.id(element)].map { (.success, $0) } ?? (.illegalArgument, 0)
            }
        )
    }
}

final class AXReadsTests: XCTestCase {
    private let fact = WindowFact(id: "775", pid: 900_001, app: "TextEdit", title: "", frame: .zero)
    private let window: pid_t = 900_002
    private let body: pid_t = 900_003
    private let sheet: pid_t = 900_004
    private let delete: pid_t = 900_005
    private let cancel: pid_t = 900_006
    private let field: pid_t = 900_007

    /// A document window, with a sheet of two buttons and a field when `dialog`.
    private func app(dialog: Bool) -> FakeAX {
        let ax = FakeAX()
        ax.set(ax.app, [kAXRoleAttribute: "AXApplication"])
        ax.set(ax.app, [kAXWindowsAttribute: [ax.element(window)] as CFArray])
        ax.numbers[window] = 775
        ax.set(window, [kAXRoleAttribute: "AXWindow"], children: dialog ? [body, sheet] : [body])
        ax.set(window, [kAXParentAttribute: ax.element(ax.app)])
        ax.set(body, [kAXRoleAttribute: "AXTextArea"])
        ax.focus(body)
        ax.under = body
        if dialog { openDialog(ax) }
        return ax
    }

    private func openDialog(_ ax: FakeAX) {
        ax.set(window, [kAXRoleAttribute: "AXWindow"], children: [body, sheet])
        ax.set(sheet, [kAXRoleAttribute: "AXSheet"], children: [field, delete, cancel])
        ax.set(field, [kAXRoleAttribute: "AXTextField"])
        ax.set(delete, [kAXRoleAttribute: "AXButton", kAXTitleAttribute: "削除"])
        ax.set(cancel, [kAXRoleAttribute: "AXButton", kAXTitleAttribute: "キャンセル"])
        ax.set(sheet, [kAXDefaultButtonAttribute: ax.element(delete)])
        ax.set(sheet, [kAXCancelButtonAttribute: ax.element(cancel)])
        ax.focus(field)
        ax.under = delete
    }

    private let click = InputPayload.mouse(MouseAction(action: "click", x: 10, y: 10))
    private let space = InputPayload.keys(["space"])
    private let enter = InputPayload.keys(["enter"])
    private let discard = InputPayload.keys(["cmd+d"])
    private var all: [InputPayload] { [click, enter, space, discard, .type("a b"), .type("a\n")] }

    private func armed() -> ActionLatch {
        let latch = ActionLatch(clock: { 0 })
        _ = latch.arm(
            ArmedToken(
                token: "t", window: nil, app: "", title: "", session: "s", kind: "once", expiresAt: 10
            ),
            controls: ControlFacts(hotkey: true, inputTap: true)
        )
        return latch
    }

    /// Sends it by the real path: the refusal, and how many events went out.
    private func send(
        _ input: InputPayload, _ ax: FakeAX, named: DialogChoice? = nil,
        onPost: @escaping (Int) -> Void = { _ in }
    ) -> (refusal: HelperError?, posted: Int) {
        var posted = 0
        do {
            _ = try postInput(
                input, fact: fact, named: named, latch: armed(), token: "t", source: ax.source,
                post: { _ in posted += 1; onPost(posted) }
            )
        } catch { return (error as? HelperError, posted) }
        return (nil, posted)
    }

    private func assertRefused(
        _ input: InputPayload, _ ax: FakeAX, _ code: String = FailureCode.internalError,
        _ note: String = "", line: UInt = #line
    ) {
        let sent = send(input, ax)
        XCTAssertEqual(sent.refusal?.code, code, "\(input) \(note)", line: line)
        XCTAssertEqual(sent.posted, 0, "\(input) \(note)", line: line)
    }

    // Mutation: do not check the reads → everything is posted → red.
    func testAnAppThatDoesNotAnswerIsRefused() {
        for error in [AXError.cannotComplete, .apiDisabled, .invalidUIElement, .failure, .illegalArgument] {
            let ax = app(dialog: true)
            ax.all = error
            for input in all {
                let refusal = send(input, ax).refusal
                XCTAssertEqual(refusal?.code, "internal", "\(input) \(error.rawValue)")
                XCTAssertTrue(refusal?.message.contains("did not answer") == true)
                assertRefused(input, ax)
            }
        }
    }

    // Each read of a hung app costs 5 s. Mutation: go on reading after a failure → red.
    func testAHungAppIsAskedOnce() {
        for input in [click, enter, space, discard] {
            let ax = app(dialog: true)
            ax.errors[field] = [kAXParentAttribute: .cannotComplete, kAXRoleAttribute: .cannotComplete]
            ax.errors[delete] = ax.errors[field]
            let before = ax.reads
            assertRefused(input, ax)
            // At most the focus, then the one that failed.
            XCTAssertLessThanOrEqual(ax.reads - before, 2, "\(input)")
        }
    }

    // The button is found, and ONE read above it fails: it may still be in a dialog.
    func testAClickWhoseParentChainBreaksIsRefused() throws {
        for (element, attribute) in [
            (delete, kAXParentAttribute), (sheet, kAXRoleAttribute), (delete, kAXRoleAttribute),
        ] {
            let ax = app(dialog: true)
            ax.errors[element] = [attribute: .cannotComplete]
            assertRefused(click, ax, FailureCode.internalError, attribute)
            var pressed = false
            XCTAssertThrowsError(
                try pressNode(
                    ax.element(delete), MouseAction(action: "click", x: 10, y: 10), fact: fact, named: nil,
                    source: ax.source, stillArmed: {}, press: { pressed = true; return true }
                )
            ) { XCTAssertEqual(($0 as? HelperError)?.code, "internal") }
            XCTAssertFalse(pressed)
        }
    }

    func testKeysWhoseFocusOrWindowIsNotReadAreRefused() {
        for (element, attribute) in [
            (pid_t(900_001), kAXFocusedUIElementAttribute), (field, kAXParentAttribute),
        ] {
            let ax = app(dialog: true)
            ax.errors[element] = [attribute: .cannotComplete]
            for input in [enter, space, discard, .type("a b")] { assertRefused(input, ax) }
        }
        // The focus is in the document; whether a sheet is up is what is not known.
        for (element, attribute) in [
            (pid_t(900_001), kAXWindowsAttribute), (window, kAXChildrenAttribute), (sheet, kAXRoleAttribute),
        ] {
            let ax = app(dialog: true)
            ax.focus(body)
            ax.errors[element] = [attribute: .cannotComplete]
            for input in [enter, space, discard] { assertRefused(input, ax) }
        }
    }

    // Mutation: count any error as a failure → nothing can be used → red.
    func testAnAppWithoutTheseAttributesIsStillUsable() throws {
        for error in [AXError.attributeUnsupported, .noValue, .notImplemented] {
            let ax = app(dialog: false)
            ax.all = error
            for input in all {
                let sent = send(input, ax)
                XCTAssertNil(sent.refusal, "\(input) \(error.rawValue)")
                XCTAssertGreaterThan(sent.posted, 0)
            }
            XCTAssertTrue(
                try pressNode(
                    ax.element(delete), MouseAction(action: "click", x: 10, y: 10), fact: fact, named: nil,
                    source: ax.source, stillArmed: {}, press: { true }
                )
            )
        }
    }

    // Finder, measured: a group whose AXSubrole answers -25200 while all the rest answers.
    func testAGetterThatFailsOnASubroleOrATextDoesNotStopAnApp() {
        let ax = app(dialog: false)
        ax.errors[body] = [kAXSubroleAttribute: .failure]
        for input in all { XCTAssertNil(send(input, ax).refusal, "\(input)") }
        let sheeted = app(dialog: true)
        sheeted.errors[field] = [kAXValueAttribute: .failure, kAXDescriptionAttribute: .failure]
        sheeted.errors[delete] = [kAXTitleAttribute: .failure]
        XCTAssertEqual(send(enter, sheeted).refusal?.code, "dialog_choice")
        // The same answer about a parent is not «no parent».
        ax.errors[body] = [kAXParentAttribute: .failure]
        assertRefused(click, ax)
    }

    // A service-owned panel: one of its two processes may have no accessibility.
    func testOneOfTwoProcessesIsEnough() {
        let ax = app(dialog: false)
        var both = fact
        both.pid = 900_099
        both.hostPid = ax.app
        ax.errors[900_099] = [
            kAXFocusedUIElementAttribute: .cannotComplete, kAXWindowsAttribute: .cannotComplete,
        ]
        XCTAssertNil(try liveDialogChoice(.focused, fact: both, source: ax.source))
        ax.errors[ax.app] = [kAXWindowsAttribute: .noValue]
        XCTAssertThrowsError(try liveDialogChoice(.focused, fact: both, source: ax.source))
    }

    // Each way in of `main.swift` is checked before its post. Mutation: drop any of them → red.
    func testEveryInputThatPressesADialogsButtonIsRefusedUnnamed() throws {
        let ax = app(dialog: true)
        for input in [click, enter, discard, .type("a\n")] {
            assertRefused(input, ax, FailureCode.dialogChoice)
        }
        var pressed = false
        XCTAssertThrowsError(
            try pressNode(
                ax.element(delete), MouseAction(action: "click", x: 10, y: 10), fact: fact, named: nil,
                source: ax.source, stillArmed: {}, press: { pressed = true; return true }
            )
        )
        XCTAssertFalse(pressed)
        ax.focus(delete)
        for input in [space, .type("a b")] { assertRefused(input, ax, FailureCode.dialogChoice) }
        // Named: it goes.
        let named = try liveDialogChoice(.enter, fact: fact, source: ax.source)
        XCTAssertEqual(named?.presses.map(\.label), ["削除"])
        XCTAssertNil(send(enter, ax, named: named).refusal)
    }

    // D3: the sheet is up and the app does not say what has the focus → any of its buttons.
    func testAnUnknownFocusUnderASheetIsEveryButton() {
        let ax = app(dialog: true)
        for focus in [nil, body] {
            ax.focus(focus)
            for input in [space, .type("a b")] {
                let refusal = send(input, ax).refusal
                XCTAssertEqual(refusal?.choice?.presses.map(\.label), ["削除", "キャンセル"])
            }
        }
        // A window that is a dialog of no buttons has nothing to press.
        let plain = app(dialog: false)
        plain.set(window, [kAXSubroleAttribute: "AXDialog"])
        plain.focus(nil)
        for input in [space, .type("a b")] { XCTAssertNil(send(input, plain).refusal) }
    }

    // MARK: Tab, then Space, in one request

    // The app takes the Tab late. Mutation: do not wait → Space goes out unasked → red.
    func testSpaceAfterATabWaitsForTheFocusToMove() {
        let ax = app(dialog: true)
        let sent = send(.keys(["tab", "space"]), ax) { posted in
            if posted == 2 { ax.lateFocus = (reads: 10, to: self.delete) }
        }
        XCTAssertEqual(sent.refusal?.code, "dialog_choice")
        XCTAssertEqual(sent.refusal?.choice?.presses.map(\.label), ["削除"])
        XCTAssertEqual(sent.refusal?.done, 1)
        XCTAssertEqual(sent.posted, 2)
    }

    func testSpaceIsNotSentWhenTheTabMovedNothing() {
        let ax = app(dialog: true)
        let sent = send(.keys(["tab", "space"]), ax)
        XCTAssertEqual(sent.refusal?.code, "internal")
        XCTAssertTrue(sent.refusal?.message.contains("the first key was already pressed") == true)
        XCTAssertEqual(sent.posted, 2)
        // No Space to come, or no dialog: nothing waits and nothing is refused.
        XCTAssertNil(send(.keys(["tab", "tab"]), ax).refusal)
        XCTAssertNil(send(.keys(["tab", "space"]), app(dialog: false)).refusal)
    }

    // The app goes busy between two keys: the refusal says what was already pressed.
    func testARefusalInTheMiddleSaysHowManyKeysWentOut() {
        let ax = app(dialog: true)
        let sent = send(.keys(["down", "down", "enter"]), ax) { if $0 == 4 { ax.all = .cannotComplete } }
        XCTAssertEqual(sent.refusal?.code, "internal")
        XCTAssertTrue(sent.refusal?.message.contains("the first 2 keys were already pressed") == true)
        XCTAssertEqual(sent.posted, 4)
    }

    // MARK: what typing says back

    /// The line the helper answers a typed `text` with, stopped after `stopAfter` events.
    private func answer(_ text: String, inNameField: Bool = true, stopAfter: Int = .max) throws -> String {
        var now: TimeInterval = 0
        let latch = ActionLatch(clock: { now })
        _ = latch.arm(
            ArmedToken(
                token: "t", window: nil, app: "", title: "", session: "s", kind: "once", expiresAt: 10
            ),
            controls: ControlFacts(hotkey: true, inputTap: true)
        )
        var events = 0
        do {
            let posted = try postPayloads(
                typedPayloads(text, inNameField: inNameField), fact: fact, named: nil, latch: latch,
                token: "t", source: app(dialog: false).source,
                post: { _ in
                    events += 1
                    if events == stopAfter { now = 1000 }
                }
            )
            return try encodeReply(.ok(id: 1, result: posted.reply(fact, raised: false)))
        } catch let error as HelperError {
            return try encodeReply(.refused(id: 1, error))
        }
    }

    // Mutations: `leftOut` not summed, or not in the reply; Return not said → red.
    func testTheReplySaysWhatWasLeftOutAndReturn() throws {
        let fields = #""app":"TextEdit","#
        XCTAssertEqual(
            try answer("\n\nname\n"),
            #"{"id":1,"ok":true,"result":{\#(fields)"leftOut":2,"pressedReturn":true,"window":"775"}}"#
        )
        XCTAssertEqual(
            try answer("\u{F728}hi", inNameField: false),
            #"{"id":1,"ok":true,"result":{\#(fields)"leftOut":1,"window":"775"}}"#
        )
        XCTAssertEqual(
            try answer("name", inNameField: false),
            #"{"id":1,"ok":true,"result":{\#(fields)"window":"775"}}"#
        )
    }

    // Mutation: the reply without its `path` line → red.
    func testTheReplySaysTheWindowWasBroughtForward() {
        XCTAssertEqual(PostedPayloads().reply(fact, raised: true)["path"] as? String, "front")
        XCTAssertNil(PostedPayloads().reply(fact, raised: false)["path"])
    }

    // A dialog opens as the name goes in: Return is refused, not stopped, and the refusal is
    // the dialog's alone. Mutation: the count written on any failure → red.
    func testARefusalBetweenANameAndItsReturnIsNotAStop() {
        let ax = app(dialog: false)
        var events = 0
        XCTAssertThrowsError(
            try postPayloads(
                typedPayloads("name\n", inNameField: true), fact: fact, named: nil, latch: armed(),
                token: "t", source: ax.source,
                post: { _ in
                    events += 1
                    if events == 2 { self.openDialog(ax) }
                }
            )
        ) { error in
            let refused = error as? HelperError
            XCTAssertEqual(refused?.code, FailureCode.dialogChoice)
            XCTAssertNil(refused?.typed)
            XCTAssertNil(refused?.returnLeft)
        }
        XCTAssertEqual(events, 2)
    }

    // The name is one pair of events. Mutations: `done` not summed, the Stop not told from
    // the rest, `returnLeft` not on the wire → red.
    func testAStopBetweenANameAndItsReturnSaysTheNameIsIn() throws {
        let stopped = #""code":"stopped","message":"the token was stopped""#
        XCTAssertEqual(
            try answer("\nname\n", stopAfter: 2),
            #"{"error":{\#(stopped),"returnLeft":true,"typed":5},"id":1,"ok":false}"#
        )
        // Cut inside the name, Return was never next; outside a name field there is none.
        let long = String(repeating: "a", count: 30)
        for inNameField in [true, false] {
            XCTAssertEqual(
                try answer(long + "\n", inNameField: inNameField, stopAfter: 2),
                #"{"error":{\#(stopped),"typed":20},"id":1,"ok":false}"#
            )
        }
    }
}
