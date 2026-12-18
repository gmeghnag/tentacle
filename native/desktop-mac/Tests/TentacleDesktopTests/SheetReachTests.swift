import CoreGraphics
import XCTest

@testable import tentacle_desktop

/// docs/fix/desktop-sheet-dialog.md D1 (T1): a click or a key for a window also
/// reaches that window's sheets, and nothing else. The trees and numbers are the
/// ones measured on a Mac (step 0). No window, no grant.
final class SheetReachTests: XCTestCase {
    private let point = CGPoint(x: 342, y: 454)
    private let delete = Node("AXButton", "Delete")
    private let leased = WindowFact(id: "775", pid: 100, app: "TextEdit", title: "", frame: .zero)

    /// A document window with one sheet.
    private func document(sheet: Node) -> Node { Node("AXWindow", "Untitled", [sheet]) }

    private func window(_ id: Int, pid: pid_t = 100, host: pid_t? = nil) -> WindowFact {
        WindowFact(id: String(id), pid: pid, app: "", title: "", frame: .zero, hostPid: host)
    }

    /// Both gates for window 775: `focused` is the front app's focused window,
    /// `hit` the element under the point, `receiver` the window that takes the click.
    private func gates(
        on leasedElement: Node,
        focused: Node,
        focusedNumber: CGWindowID,
        hit: Node,
        receiver: WindowFact?,
        frontPid: pid_t = 100
    ) -> [Bool] {
        let keyboard = keyboardReaches(
            window: 775,
            frame: .zero,
            hostPid: nil,
            focused: focusedNumber,
            frontPid: frontPid,
            ownerPid: leased.pid,
            hostFocusedFrame: { _ in nil },
            sheetFocused: { _ in sheetBelongs(focused) { $0 === leasedElement } }
        )
        let click = uncovered(
            [point],
            window: leased.id,
            receiver: { _ in receiver.flatMap { Int($0.id) } ?? 4242 },
            sheet: { _, _ in
                sheetReceives(
                    receiver,
                    leased: leased,
                    inSheet: { sheetBelongs(hit) { $0 === leasedElement } }
                )
            }
        )
        return [keyboard, click]
    }

    // TextEdit's save sheet: the sheet's AX number (778) is the receiver too.
    // Mutation: either gate compares numbers only → red.
    func testTheSaveSheetOfTheWindowIsReached() {
        let sheet = Node("AXSheet", "save", [Node("AXSplitGroup", "", [delete])])
        let document = document(sheet: sheet)
        XCTAssertEqual(
            gates(on: document, focused: sheet, focusedNumber: 778, hit: delete, receiver: window(778)),
            [true, true]
        )
    }

    // An `NSAlert` sheet: AX says 822, the click goes to 823.
    // Mutation: accept only the sheet's AX number → red.
    func testAnAlertSheetWithAnotherReceiverNumberIsReached() {
        let sheet = Node("AXSheet", "alert", [delete])
        let document = document(sheet: sheet)
        XCTAssertEqual(
            gates(on: document, focused: sheet, focusedNumber: 822, hit: delete, receiver: window(823)),
            [true, true]
        )
    }

    // Mutation: stop at the first sheet's parent → red.
    func testASheetOnASheetIsReached() {
        let inner = Node("AXSheet", "alert", [delete])
        let outer = Node("AXSheet", "alert", [inner])
        let document = document(sheet: outer)
        XCTAssertEqual(
            gates(on: document, focused: inner, focusedNumber: 836, hit: delete, receiver: window(837)),
            [true, true]
        )
    }

    // Mutation: accept any sheet of the process → red.
    func testASheetOfAnotherWindowIsRefused() {
        let sheet = Node("AXSheet", "save", [delete])
        let other = document(sheet: sheet)
        let mine = Node("AXWindow", "Mine")
        XCTAssertEqual(
            gates(on: mine, focused: sheet, focusedNumber: 778, hit: delete, receiver: window(778)),
            [false, false]
        )
        XCTAssertEqual(other.children.count, 1)
    }

    // A panel of the same app over the sheet: what is under the point is the
    // panel's own. Mutation: accept any window of the process → red.
    func testAnotherWindowOfTheAppIsRefused() {
        let sheet = Node("AXSheet", "alert", [delete])
        let document = document(sheet: sheet)
        let panel = Node("AXWindow", "Other")
        XCTAssertEqual(
            gates(on: document, focused: panel, focusedNumber: 854, hit: panel, receiver: window(854)),
            [false, false]
        )
        // The leased window itself is not a sheet of itself.
        XCTAssertFalse(sheetBelongs(document) { $0 === document })
    }

    // Another app in front, a banner over the sheet. Mutation: skip the process
    // check → red.
    func testAnotherProcessIsRefused() {
        let sheet = Node("AXSheet", "save", [delete])
        let document = document(sheet: sheet)
        XCTAssertEqual(
            gates(
                on: document, focused: sheet, focusedNumber: 778, hit: delete,
                receiver: window(41, pid: 200), frontPid: 200
            ),
            [false, false]
        )
    }

    // Off screen, on another layer, or the helper's own: no row, no answer.
    func testAReceiverInNoListIsRefusedUnread() {
        var read = 0
        XCTAssertFalse(sheetReceives(nil, leased: leased) { read += 1; return true })
        XCTAssertFalse(sheetReceives(window(9, pid: 200), leased: leased) { read += 1; return true })
        XCTAssertEqual(read, 0)
    }

    // A system service working for the app may own the sheet's window.
    func testAServiceWorkingForTheAppMayReceive() {
        XCTAssertTrue(sheetReceives(window(9, pid: 300, host: 100), leased: leased) { true })
        XCTAssertFalse(sheetReceives(window(9, pid: 300, host: 400), leased: leased) { true })
    }

    // The sheets are read only when the plain answer is no.
    func testAPlainWindowNeverReadsItsSheets() {
        XCTAssertTrue(
            uncovered([point], window: "775", receiver: { _ in 775 }) { _, _ in
                XCTFail("read"); return false
            }
        )
        XCTAssertTrue(
            keyboardReaches(
                window: 775, frame: .zero, hostPid: nil, focused: 775, frontPid: 100, ownerPid: 100,
                hostFocusedFrame: { _ in nil },
                sheetFocused: { _ in XCTFail("read"); return false }
            )
        )
    }

    // Mutation: accept a receiver of 0 through the sheet → red.
    func testNoReceiverIsCoveredWhateverTheSheetSays() {
        XCTAssertFalse(uncovered([point], window: "775", receiver: { _ in nil }) { _, _ in true })
        XCTAssertFalse(uncovered([point], window: "775", receiver: { _ in 0 }) { _, _ in true })
    }

    // A drag from the sheet onto a banner. Mutation: check the first point only → red.
    func testADragMustEndInTheSheetToo() {
        let end = CGPoint(x: 1560, y: 90)
        XCTAssertFalse(
            uncovered([point, end], window: "775", receiver: { $0 == end ? 41 : 778 }) { _, number in
                number == 778
            }
        )
    }

    // A parent that is its own ancestor must not hang the helper.
    func testAParentCycleEnds() {
        let a = Node("AXSheet")
        let b = Node("AXSheet", "", [a])
        a.children = [b]
        b.parent = a
        XCTAssertFalse(sheetBelongs(a) { _ in false })
    }
}
