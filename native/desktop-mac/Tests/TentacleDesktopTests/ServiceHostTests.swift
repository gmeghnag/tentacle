import CoreGraphics
import XCTest

@testable import tentacle_desktop

/// Which app a macOS system service's window belongs to, and whether the
/// keyboard reaches a service-owned panel (docs/fix/desktop-windows-usability.md
/// OD3). PURE: a wrong answer here shows a third-party window as another app's
/// panel, or posts input to a window nobody verified.
final class ServiceHostTests: XCTestCase {
    private let textEdit = RunningAppFact(name: "TextEdit", pid: 100)
    private let panel = "Open and Save Panel Service (TextEdit)"
    private let appleBundle = "com.apple.appkit.xpc.openAndSavePanelService"
    private let systemPath =
        "/System/Library/Frameworks/AppKit.framework/Versions/C/XPCServices/panel.xpc"

    private func host(
        name: String? = nil,
        bundleID: String? = nil,
        path: String? = nil,
        apps: [RunningAppFact]? = nil
    ) -> RunningAppFact? {
        serviceHost(
            name: name ?? panel,
            bundleID: bundleID ?? appleBundle,
            bundlePath: path ?? systemPath,
            regularApps: apps ?? [textEdit, RunningAppFact(name: "Safari", pid: 200)]
        )
    }

    // Mutation: always return nil → red.
    func testASystemServiceNamingOneRunningAppHasThatHost() {
        XCTAssertEqual(host(), textEdit)
    }

    // A host whose own name has parentheses is still the one app that matches.
    func testAHostNameWithParentheses() {
        let beta = RunningAppFact(name: "Editor (Beta)", pid: 300)
        XCTAssertEqual(host(name: "Open and Save Panel Service (Editor (Beta))", apps: [beta]), beta)
    }

    // Mutation: drop the `/System/` check → a third-party app is shown as
    // TextEdit's panel → red.
    func testANonSystemPathHasNoHost() {
        XCTAssertNil(host(path: "/Applications/Evil.app"))
        XCTAssertNil(host(path: "/Users/me/System/Evil.app"))
    }

    // Mutation: drop the `com.apple.` check → red.
    func testANonAppleBundleHasNoHost() {
        XCTAssertNil(host(bundleID: "com.evil.panel"))
        XCTAssertNil(host(bundleID: "com.applesauce.panel"))
    }

    func testMissingFactsHaveNoHost() {
        XCTAssertNil(
            serviceHost(name: panel, bundleID: nil, bundlePath: systemPath, regularApps: [textEdit]))
        XCTAssertNil(
            serviceHost(name: panel, bundleID: appleBundle, bundlePath: nil, regularApps: [textEdit]))
    }

    func testNoSuffixHasNoHost() {
        XCTAssertNil(host(name: "Open and Save Panel Service"))
        XCTAssertNil(host(name: "(TextEdit)"))
        XCTAssertNil(host(name: "Panel (TextEdit) Service"))
        XCTAssertNil(host(name: "Panel (Mail)"))
    }

    // Mutation: take the first match → one of two same-named apps → red.
    func testTwoRunningAppsWithTheNameHaveNoHost() {
        XCTAssertNil(host(apps: [textEdit, RunningAppFact(name: "TextEdit", pid: 101)]))
    }

    // MARK: - the keyboard behind a service-owned panel

    private let frame = CGRect(x: 10, y: 20, width: 600, height: 400)

    private func reaches(
        focused: CGWindowID? = nil,
        hostPid: pid_t? = 100,
        frontPid: pid_t? = 100,
        hostFrame: CGRect? = nil
    ) -> Bool {
        keyboardReaches(
            window: 7,
            frame: frame,
            hostPid: hostPid,
            focused: focused,
            frontPid: frontPid,
            hostFocusedFrame: { _ in hostFrame }
        )
    }

    func testTheFocusedWindowItselfIsReached() {
        XCTAssertTrue(reaches(focused: 7, hostPid: nil))
    }

    func testAPanelWhoseHostFocusesItsFrameIsReached() {
        XCTAssertTrue(reaches(focused: 99, hostFrame: frame))
    }

    // Mutation: skip the frame match → input goes to whatever the host app
    // focuses (the document behind the panel) → red.
    func testAnotherFrameInTheHostIsNotReached() {
        XCTAssertFalse(reaches(focused: 99, hostFrame: frame.offsetBy(dx: 50, dy: 0)))
        XCTAssertFalse(reaches(focused: 99, hostFrame: nil))
    }

    // Mutation: skip the frontmost check → red.
    func testAHostThatIsNotFrontmostIsNotReached() {
        XCTAssertFalse(reaches(frontPid: 200, hostFrame: frame))
        XCTAssertFalse(reaches(frontPid: nil, hostFrame: frame))
    }

    func testAWindowWithNoHostNeedsItsOwnFocus() {
        XCTAssertFalse(reaches(focused: 99, hostPid: nil, hostFrame: frame))
        XCTAssertFalse(reaches(focused: nil, hostPid: nil, hostFrame: frame))
    }

    // MARK: - an app that names no focused window (an inline rename field)

    /// What `focusOutcome` decides for window 7, and how often it raised it.
    private func focus(
        window: CGWindowID?,
        element: CGWindowID?
    ) async throws -> (outcome: FocusOutcome, raises: Int) {
        var raises = 0
        let outcome = try await focusOutcome(
            reached: {
                reaches(focused: resolveFocus(window: window, element: { element }), hostPid: nil)
            },
            raise: { raises += 1 },
            pause: {},
            attempts: 1
        )
        return (outcome, raises)
    }

    // Mutation: ignore the element → the raise closes the rename field → red.
    func testAFocusedElementInTheWindowIsReachedWithoutARaise() async throws {
        let result = try await focus(window: nil, element: 7)
        XCTAssertEqual(result.outcome, .already)
        XCTAssertEqual(result.raises, 0)
    }

    // Mutation: let the element win → input goes to a window without focus → red.
    func testAKnownFocusedWindowWinsOverTheElement() async throws {
        let result = try await focus(window: 99, element: 7)
        XCTAssertEqual(result.outcome, .notFocused)
        XCTAssertEqual(result.raises, 1)
    }

    // MARK: - the rename field has a small window of its own, over the main one

    /// Finder with a rename field open, as measured on macOS 27.3 (list view).
    private func renameField(
        role: String = "AXTextField",
        parentRole: String = "AXApplication",
        pid: pid_t = 300,
        frame: CGRect = CGRect(x: 606, y: 356, width: 105, height: 23)
    ) -> InlineField {
        InlineField(
            role: role,
            parentRole: parentRole,
            window: WindowFact(id: "2328", pid: pid, app: "Finder", title: "", frame: frame),
            main: WindowFact(
                id: "7", pid: 300, app: "Finder", title: "TL",
                frame: CGRect(x: 404, y: 173, width: 920, height: 436)
            )
        )
    }

    // Mutation: ignore the field → the raise closes it and the name is lost → red.
    func testARenameFieldOverTheMainWindowIsReachedWithoutARaise() async throws {
        let result = try await focus(window: nil, element: inlineFieldWindow(renameField()))
        XCTAssertEqual(result.outcome, .already)
        XCTAssertEqual(result.raises, 0)
    }

    // The field belongs to the MAIN window only: typing meant for another window
    // must still raise that one. Mutation: answer «yes» for any window → red.
    func testARenameFieldNamesTheMainWindowOnly() {
        XCTAssertEqual(inlineFieldWindow(renameField()), 7)
    }

    // A rename field is part of its window, not «a new window of the app» that
    // stops a batch of steps (`desktop_do`). Mutation: list it → red.
    func testAnOpenRenameFieldIsNotListedAsAWindow() {
        let focus = Focus(window: 7, fieldWindow: 2328)
        XCTAssertFalse(isListed(2328, layer: 0, focus: focus))
        XCTAssertTrue(isListed(7, layer: 0, focus: focus))
        XCTAssertTrue(isListed(2328, layer: 0, focus: Focus(window: 2328)))
        XCTAssertFalse(isListed(9, layer: 3, focus: focus))
    }

    // «Archive⏎» as characters: Finder answers «The name can't be used» and its
    // dialog blocks the app. Mutations: never split → red; split outside a name
    // field → red.
    func testANewlineAtTheEndOfANameIsTheReturnKey() {
        XCTAssertEqual(
            typedPayloads("Archive\n", inNameField: true), [.type("Archive"), .keys(["enter"])]
        )
        XCTAssertEqual(typedPayloads("\n", inNameField: true), [.keys(["enter"])])
        XCTAssertEqual(typedPayloads("Archive", inNameField: true), [.type("Archive")])
        XCTAssertEqual(typedPayloads("hello\n", inNameField: false), [.type("hello\n")])
    }

    func testOnlyTheNameFieldsReturnIsAKeyPress() {
        XCTAssertTrue(payloadsPressReturn(typedPayloads("Archive\n", inNameField: true)))
        XCTAssertTrue(payloadsPressReturn(typedPayloads("\n", inNameField: true)))
        XCTAssertFalse(payloadsPressReturn(typedPayloads("Archive\n", inNameField: false)))
        XCTAssertFalse(payloadsPressReturn(typedPayloads("Archive", inNameField: true)))
    }

    // LOW 4: the reply and the Stop carry «left out»; a name's Return is said.
    // Mutations: drop `leftOut` from the reply, from `postInput`'s return, or the
    // count from the Stop → red.
    func testTheReplyCarriesWhatWasLeftOutAndTheReturn() throws {
        let dir = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
            .appendingPathComponent("../../Sources/TentacleDesktop")
        let main = try String(contentsOf: dir.appendingPathComponent("main.swift"), encoding: .utf8)
        let dialog = try String(
            contentsOf: dir.appendingPathComponent("DialogChoice.swift"), encoding: .utf8
        )
        for line in [
            "if leftOut > 0 { reply[\"leftOut\"] = leftOut }",
            "if pressesReturn { reply[\"pressedReturn\"] = true }",
            "error.typed = done",
            "error.returnLeft = true",
        ] {
            XCTAssertTrue(main.contains(line), "main.swift lost: \(line)")
        }
        XCTAssertTrue(
            dialog.contains("return try postText(text, latch: latch, token: token, post: post)"),
            "postInput no longer returns what the type left out"
        )
    }

    // Each is a focus in some other small window, or an icon renamed on the desktop
    // past the window's edge. Mutations: drop each of the four conditions → red.
    func testAnythingElseInAWindowOfItsOwnIsNotARenameField() {
        XCTAssertNil(inlineFieldWindow(nil))
        XCTAssertNil(inlineFieldWindow(renameField(role: "AXButton")))
        XCTAssertNil(inlineFieldWindow(renameField(parentRole: "AXWindow")))
        XCTAssertNil(inlineFieldWindow(renameField(pid: 301)))
        XCTAssertNil(
            inlineFieldWindow(renameField(frame: CGRect(x: 1300, y: 356, width: 105, height: 23)))
        )
    }

    // An app that hangs its focused text area on the application and names no
    // focused window: the field IS the main window, and must stay listed.
    // Mutation: drop the «not the main window itself» condition → red.
    func testAFieldDrawnInTheMainWindowItselfIsNotARenameField() {
        var field = renameField()
        field.window = field.main
        XCTAssertNil(inlineFieldWindow(field))
    }

    // The wiring of the input path is AX and AppKit reads, which a unit test cannot
    // drive; these guard the call sites instead. Mutations: offers always true, the
    // fill check dropped, split everywhere, `aimsAtNode` false, the focus fallback
    // dropped, the sheet text → each red.
    func testTheInputPathCallsItsDecisionsWithTheRealFacts() throws {
        let dir = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
            .appendingPathComponent("../../Sources/TentacleDesktop")
        let main = try String(contentsOf: dir.appendingPathComponent("main.swift"), encoding: .utf8)
        let windows = try String(contentsOf: dir.appendingPathComponent("Windows.swift"), encoding: .utf8)
        for line in [
            "offersPress: actionNames(element).contains(kAXPressAction)",
            "if namesAnItem(actions: actionNames(element)) {",
            "message: ITEM_NAME_NOT_A_FIELD",
            "typedPayloads(text, inNameField: currentFocus().fieldWindow != nil)",
            "aimsAtNode: frontNode != nil",
            "unreachedNodeMessage(receiver: receiver, window: fact.id)",
        ] {
            XCTAssertTrue(main.contains(line), "main.swift lost: \(line)")
        }
        for line in [
            "return inlineFieldWindow(field)",
            "field.flatMap { CGWindowID($0.window.id) }",
        ] {
            XCTAssertTrue(windows.contains(line), "Windows.swift lost: \(line)")
        }
    }

    func testNoFocusedWindowAndNoElementIsNotReached() async throws {
        let result = try await focus(window: nil, element: nil)
        XCTAssertEqual(result.outcome, .notFocused)
        XCTAssertEqual(result.raises, 1)
    }
}
