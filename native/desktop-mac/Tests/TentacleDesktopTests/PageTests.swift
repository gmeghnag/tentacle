import XCTest

@testable import tentacle_desktop

/// feat/never-capture-origins OD6: the `page` op's PURE parts — the url rule, the
/// breadth-first order (an iframe never shadows the page), the element limit and
/// the deadline. The AX accessors themselves need a real app and are not here.
final class PageTests: XCTestCase {
    private struct Element {
        let role: String
        let url: String?
        let children: [Int]
    }

    private let tree: [Element] = [
        // 0: the window
        Element(role: "AXWindow", url: nil, children: [1, 2]),
        // 1: a chrome group with an iframe deep inside
        Element(role: "AXGroup", url: nil, children: [3]),
        // 2: the page's own web area — shallower, so it wins
        Element(role: "AXWebArea", url: "https://vault.bitwarden.com/", children: []),
        // 3: the iframe's document
        Element(role: "AXWebArea", url: "https://evil.test/frame", children: []),
    ]

    private func search(_ root: Int, limit: Int = PAGE_WALK_LIMIT, expired: @escaping () -> Bool = { false })
        -> String?
    {
        firstWebAreaURL(
            root: root,
            limit: limit,
            expired: expired,
            children: { tree[$0].children },
            role: { tree[$0].role },
            url: { tree[$0].url }
        )
    }

    // Mutation: swap the two facts (`AXURL` before `AXDocument`) → a window with
    // both answers the stale one → red.
    func testDocumentWinsOverTheWebArea() {
        XCTAssertEqual(pageURL(document: "https://a.test/", webAreaURL: "https://b.test/"), "https://a.test/")
    }

    func testAnEmptyOrAbsentFactFallsThrough() {
        XCTAssertEqual(pageURL(document: "", webAreaURL: "https://b.test/"), "https://b.test/")
        XCTAssertEqual(pageURL(document: nil, webAreaURL: ""), nil)
        XCTAssertEqual(pageURL(document: nil, webAreaURL: nil), nil)
    }

    // Mutation: depth-first → the iframe's document answers first → red.
    func testTheOutermostWebAreaWins() {
        XCTAssertEqual(search(0), "https://vault.bitwarden.com/")
    }

    // Mutation: ignore the limit → a big page walks forever → red.
    func testTheElementLimitIsObeyed() {
        XCTAssertEqual(search(0, limit: 2), nil)
        XCTAssertEqual(search(0, limit: 3), "https://vault.bitwarden.com/")
    }

    // Mutation: ignore the deadline → a wedged app holds the helper → red.
    func testTheDeadlineStopsTheWalk() {
        XCTAssertEqual(search(0, expired: { true }), nil)
    }

    func testNoWebAreaAtAllIsNoUrl() {
        XCTAssertEqual(
            firstWebAreaURL(root: 0, children: { _ in [] }, role: { _ in "AXGroup" }, url: { _ in nil }),
            nil
        )
    }

    // Review round 1, finding 4: `AXURL` is a CFURL — an `NSURL` cast to String
    // is nil, so only `AXDocument` could ever answer and the page's own URL
    // never reached the host.
    func testAURLAttributeIsReadAsItsAddress() {
        XCTAssertEqual(urlText(URL(string: "https://vault.bitwarden.com/")), "https://vault.bitwarden.com/")
        XCTAssertEqual(urlText("https://a.test/"), "https://a.test/")
        XCTAssertEqual(urlText(nil), nil)
        XCTAssertEqual(urlText(""), nil)
        XCTAssertEqual(urlText(42), nil)
    }
}
