import CoreGraphics
import Foundation
import XCTest

@testable import tentacle_desktop

/// fix/desktop-background-windows: a window that is not in front is raised by
/// the helper (never a stop), and a node is acted on only when it is still the
/// node the caller saw. Pure: no TCC grant, no OS call.
final class BackgroundTests: XCTestCase {
    // MARK: D1 — the focus

    private func outcome(
        reachedAfter: Int?,
        raiseThrows: Bool = false
    ) async throws -> (FocusOutcome, raises: Int, checks: Int) {
        var raises = 0
        var checks = 0
        let result = try await focusOutcome(
            reached: {
                checks += 1
                guard let after = reachedAfter else { return false }
                return raises > 0 && checks > after
            },
            raise: {
                raises += 1
                if raiseThrows {
                    throw HelperError(code: FailureCode.noSuchWindow, message: "gone")
                }
            },
            pause: {},
            attempts: 5
        )
        return (result, raises, checks)
    }

    func testAWindowAlreadyReachedIsNotRaised() async throws {
        var raises = 0
        let result = try await focusOutcome(
            reached: { true },
            raise: { raises += 1 },
            pause: {}
        )
        XCTAssertEqual(result, .already)
        XCTAssertEqual(raises, 0)
    }

    // Mutation: return `.notFocused` right after the raise (no poll) → red.
    func testAWindowBehindIsRaisedOnceAndThenReached() async throws {
        let (result, raises, _) = try await outcome(reachedAfter: 3)
        XCTAssertEqual(result, .raised)
        XCTAssertEqual(raises, 1)
    }

    // The refusal is an OUTCOME, not a stop: `focusOutcome` holds no control and
    // no latch, so it cannot clear a token (D1; the old `requireFocus` called
    // `stopAll(focusLost)` — `StopReason.focusLost` no longer exists).
    func testAWindowThatNeverComesForwardIsNotFocusedNotStopped() async throws {
        let (result, raises, checks) = try await outcome(reachedAfter: nil)
        XCTAssertEqual(result, .notFocused)
        XCTAssertEqual(raises, 1)
        // The first check, the polls, and one last look.
        XCTAssertEqual(checks, 7)
    }

    func testARaiseThatFailsPropagates() async {
        do {
            _ = try await outcome(reachedAfter: nil, raiseThrows: true)
            XCTFail("expected a throw")
        } catch let error as HelperError {
            XCTAssertEqual(error.code, FailureCode.noSuchWindow)
        } catch {
            XCTFail("unexpected \(error)")
        }
    }

    // MARK: D2 — the node

    func testTheWireNodeDecodes() {
        let line = """
        {"id":1,"op":"input","token":"t","window":"7","input":{"kind":"mouse","action":"click","x":1,"y":2,\
        "node":{"i":3,"pid":42,"role":"AXButton","name":"OK","bounds":{"x":10,"y":20,"w":30,"h":40},"maxNodes":800}}}
        """
        guard case let .request(request) = decodeRequest(line) else {
            return XCTFail("not decoded")
        }
        XCTAssertEqual(
            request.inputNode,
            NodeRef(
                i: 3, pid: 42, role: "AXButton", name: "OK",
                bounds: CGRect(x: 10, y: 20, width: 30, height: 40), maxNodes: 800
            )
        )
        XCTAssertFalse(request.inputNodeMalformed)
        XCTAssertNil(nodeRef(["i": 3, "role": "AXButton"]))
        XCTAssertNil(nodeRef(["i": -1, "role": "x", "bounds": ["x": 0, "y": 0, "w": 1, "h": 1], "maxNodes": 1]))
        // feat/desktop-target-recheck: no name, or no pid → not a whole reference.
        XCTAssertNil(nodeRef(["i": 3, "pid": 42, "role": "x", "bounds": ["x": 0, "y": 0, "w": 1, "h": 1], "maxNodes": 1]))
        XCTAssertNil(nodeRef(["i": 3, "name": "n", "role": "x", "bounds": ["x": 0, "y": 0, "w": 1, "h": 1], "maxNodes": 1]))
        let bad = """
        {"id":2,"op":"input","token":"t","window":"7","input":{"kind":"mouse","action":"click","x":1,"y":2,"node":{"i":3,"pid":42,"role":"AXButton","bounds":{"x":10,"y":20,"w":30,"h":40},"maxNodes":800}}}
        """
        guard case let .request(malformed) = decodeRequest(bad) else {
            return XCTFail("not decoded")
        }
        XCTAssertNil(malformed.inputNode)
        XCTAssertTrue(malformed.inputNodeMalformed)
    }

    // Mutation: compare the role only (or loosen 1.0 to 2) → a case below goes red.
    func testANodeIsTheSameOnlyWithItsIdentityAndPlace() {
        let ref = NodeRef(
            i: 0, pid: 42, role: "AXButton", name: "OK",
            bounds: CGRect(x: 10, y: 20, width: 30, height: 40), maxNodes: 10
        )
        func differs(
            pid: Int = 42, role: String = "AXButton", name: String = "OK", frame: CGRect? = CGRect(x: 10, y: 20, width: 30, height: 40)
        ) -> [String] {
            nodeDifference(ref, pid: pid, role: role, name: name, frame: frame)
        }
        XCTAssertEqual(differs(), [])
        XCTAssertEqual(differs(name: "Cancel"), ["name"])
        XCTAssertEqual(differs(frame: CGRect(x: 11, y: 21, width: 29, height: 41)), [])
        XCTAssertEqual(differs(frame: CGRect(x: 11.01, y: 20, width: 30, height: 40)), ["frame"])
        XCTAssertEqual(differs(frame: CGRect(x: 10, y: 20, width: 30, height: 38.99)), ["frame"])
        XCTAssertEqual(differs(frame: nil), ["frame"])
        XCTAssertEqual(differs(pid: 7), ["pid"])
        XCTAssertEqual(differs(role: "AXTextField"), ["role"])
        XCTAssertEqual(
            differs(pid: 7, role: "AXTextField", name: "x", frame: CGRect(x: 60, y: 20, width: 30, height: 40)),
            ["pid", "role", "name", "frame"]
        )
    }

    // MARK: a click on a list item selects it, so it is a real click

    private func presses(_ role: String, offered: Bool = true, in ancestors: [String]?) -> Bool {
        pressesInBackground(role: role, offersPress: offered, ancestorRoles: { ancestors })
    }

    // Finder's file names (list and column view) are text fields that do not list
    // `AXPress`, answer «success» to it and select nothing. Mutation: ignore what
    // the element offers → red.
    func testAnElementThatOffersNoPressIsClickedForReal() {
        XCTAssertFalse(presses("AXTextField", offered: false, in: ["AXCell", "AXRow", "AXOutline", "AXWindow"]))
        XCTAssertFalse(presses("AXTextField", offered: false, in: ["AXGroup", "AXList", "AXBrowser", "AXWindow"]))
        // No list, no web page and no control role makes a press that is not offered work.
        XCTAssertFalse(presses("AXButton", offered: false, in: ["AXGroup", "AXWindow"]))
        XCTAssertFalse(presses("AXGroup", offered: false, in: ["AXWebArea"]))
        XCTAssertTrue(presses("AXTextField", in: ["AXGroup", "AXWindow"]))
    }

    // Finder's icons answer «success» to a press and select nothing. Mutation:
    // press everything in the background → red.
    func testAContentItemInsideAListIsClickedForReal() {
        XCTAssertFalse(presses("AXImage", in: ["AXList", "AXScrollArea", "AXWindow"]))
        for role in ["AXImage", "AXStaticText", "AXCell", "AXRow", "AXGroup"] {
            for list in ["AXList", "AXTable", "AXOutline", "AXBrowser", "AXGrid"] {
                XCTAssertFalse(presses(role, in: ["AXGroup", list, "AXWindow"]), "\(role) in \(list)")
            }
        }
    }

    // Finder's file names take a value, show it, and rename nothing, so the tool
    // reported a rename that never happened. Mutation: fill them anyway → red.
    func testTheNameOfAnItemIsNotAFieldToFill() {
        XCTAssertTrue(namesAnItem(actions: ["AXOpen", "AXShowMenu", "AXConfirm"]))
        // A form's field, also one in a list's row.
        XCTAssertFalse(namesAnItem(actions: ["AXShowMenu", "AXConfirm"]))
        XCTAssertFalse(namesAnItem(actions: []))
    }

    // Mutation: send everything inside a list down the front path → red.
    func testAControlInsideAListKeepsTheBackgroundPress() {
        XCTAssertTrue(presses("AXButton", in: ["AXCell", "AXRow", "AXTable", "AXWindow"]))
        XCTAssertTrue(presses("AXCheckBox", in: ["AXOutline", "AXWindow"]))
    }

    func testAContentItemOutsideAnyListKeepsTheBackgroundPress() {
        XCTAssertTrue(presses("AXImage", in: ["AXGroup", "AXWindow"]))
    }

    // A web page's list is layout, not a selection. Mutation: drop the web
    // exception → red.
    func testAWebPagesListKeepsTheBackgroundPress() {
        XCTAssertTrue(presses("AXGroup", in: ["AXList", "AXGroup", "AXWebArea"]))
    }

    // Mutation: read «unknown» as «in no list» → red.
    func testAContentItemWithUnreadableAncestorsIsClickedForReal() {
        XCTAssertFalse(presses("AXImage", in: nil))
    }

    // MARK: a front click on a node must land on that node

    /// A window 0 with a toolbar 1 (its button 2) and a list 3, whose row 4
    /// holds the text 5. A cycle 6 ↔ 7 stands for a broken parent chain.
    private let parents: [Int: Int] = [1: 0, 2: 1, 3: 0, 4: 3, 5: 4, 6: 7, 7: 6]

    private func reaches(hit: Int?, node: Int) -> Bool {
        clickReachesNode(hit: hit, isNode: { $0 == node }, parent: { self.parents[$0] })
    }

    func testAClickOnTheNodeOrInsideItReachesIt() {
        XCTAssertTrue(reaches(hit: 4, node: 4))
        XCTAssertTrue(reaches(hit: 5, node: 4))
    }

    // The row scrolled under the toolbar: its centre is the toolbar's button.
    // Mutation: accept any hit in the same window → red.
    func testARowUnderTheToolbarIsNotReached() {
        XCTAssertFalse(reaches(hit: 2, node: 4))
        XCTAssertFalse(reaches(hit: 0, node: 4))
    }

    // Mutation: accept the node's ancestors (the list itself) → red.
    func testTheListAroundTheNodeIsNotTheNode() {
        XCTAssertFalse(reaches(hit: 3, node: 4))
    }

    // Mutation: read «no answer» as reached → red.
    func testNoHitAndABrokenChainAreNotReached() {
        XCTAssertFalse(reaches(hit: nil, node: 4))
        XCTAssertFalse(reaches(hit: 6, node: 4))
    }

    /// A tiny tree: 0 → (1 → (2, 3), 4).
    private let kids: [Int: [Int]] = [0: [1, 4], 1: [2, 3]]

    // The index is the tree's own pre-order numbering (`walk`). Mutation: walk
    // breadth-first → node 2 is 4 → red.
    func testTheNthNodeIsThePreOrderOneUnderTheSameCap() {
        let nth = { (index: Int, cap: Int) in
            preorderNth(0, index: index, cap: cap) { self.kids[$0] ?? [] }
        }
        XCTAssertEqual((0..<5).map { nth($0, 10) }, [0, 1, 2, 3, 4])
        // Past the cap the tree never showed it.
        XCTAssertNil(nth(3, 3))
        XCTAssertNil(nth(5, 10))
        XCTAssertNil(nth(-1, 10))
    }
}
