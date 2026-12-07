import CoreGraphics
import Foundation
import XCTest

@testable import tentacle_desktop

/// `CGWindowListCopyWindowInfo` rows carry `kCGWindowBounds` as CoreGraphics'
/// own dictionary (`X`/`Y`/`Width`/`Height`), not the wire's `x/y/w/h`.
final class WindowRowsTests: XCTestCase {
    private func row(layer: Int = 0, pid: Int32 = 500, bounds: [String: Any]? = [
        "X": 10, "Y": 20, "Width": 300, "Height": 200,
    ]) -> [String: Any] {
        var r: [String: Any] = [
            kCGWindowNumber as String: NSNumber(value: 42),
            kCGWindowOwnerPID as String: NSNumber(value: pid),
            kCGWindowOwnerName as String: "Notes",
            kCGWindowName as String: "Shopping",
            kCGWindowLayer as String: NSNumber(value: layer),
        ]
        if let bounds { r[kCGWindowBounds as String] = bounds }
        return r
    }

    func testFactFromCGShapedRow() {
        let fact = windowFact(fromRow: row(), ownPid: 1)
        XCTAssertEqual(fact?.id, "42")
        XCTAssertEqual(fact?.pid, 500)
        XCTAssertEqual(fact?.app, "Notes")
        XCTAssertEqual(fact?.title, "Shopping")
        XCTAssertEqual(fact?.frame, CGRect(x: 10, y: 20, width: 300, height: 200))
        XCTAssertNil(fact?.hostPid)
    }

    func testFrameKeepsEveryLayer() {
        let frame = windowFrame(fromRow: row(layer: 25))
        XCTAssertEqual(frame?.id, "42")
        XCTAssertEqual(frame?.layer, 25)
        XCTAssertEqual(frame?.frame, CGRect(x: 10, y: 20, width: 300, height: 200))
    }

    func testFactFiltersLayerAndOwnPid() {
        XCTAssertNil(windowFact(fromRow: row(layer: 25), ownPid: 1))
        XCTAssertNil(windowFact(fromRow: row(pid: 7), ownPid: 7))
        // the hit test still sees the helper's own window
        XCTAssertNotNil(windowFrame(fromRow: row(pid: 7)))
    }

    func testMissingBoundsIsNil() {
        XCTAssertNil(windowFact(fromRow: row(bounds: nil), ownPid: 1))
        XCTAssertNil(windowFrame(fromRow: row(bounds: nil)))
    }

    func testCGBoundsParserIsNotTheWireParser() {
        XCTAssertNil(rectFromCGBounds(["x": 10, "y": 20, "w": 300, "h": 200]))
        XCTAssertNil(rectFromCGBounds(["X": 10, "Y": 20]))
        XCTAssertNil(rectFromCGBounds(nil))
        XCTAssertEqual(
            rectFromCGBounds(["X": 10, "Y": 20, "Width": 300, "Height": 200]),
            CGRect(x: 10, y: 20, width: 300, height: 200)
        )
    }
}
