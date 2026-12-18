import XCTest

@testable import tentacle_desktop

/// feat/never-capture-origins OD6: the `page` op's PURE parts — every outermost web
/// area counts, a frame never speaks for its page, the element limit and the
/// deadline. The AX accessors themselves need a real app and are not here.
final class PageTests: XCTestCase {
    private struct Element {
        let role: String
        var url: String?
        var children: [Element] = []
    }

    private func pages(
        _ window: Element, limit: Int = PAGE_WALK_LIMIT, expired: @escaping () -> Bool = { false }
    ) -> [String] {
        let found = outermostWebAreas(
            root: window,
            limit: limit,
            expired: expired,
            children: { $0.children },
            role: { $0.role },
            url: { $0.url }
        )
        return windowPages(document: nil, webAreas: found.urls, finished: found.finished)
    }

    private let frame = Element(role: "AXWebArea", url: "https://frame.test/")

    private func window(_ children: [Element]) -> Element {
        Element(role: "AXWindow", children: children)
    }

    // Mutation: walk into a web area → the frame is a second page → red.
    func testAFrameIsNotAPageOfItsOwn() {
        let page = Element(role: "AXWebArea", url: "https://vault.test/", children: [frame])
        XCTAssertEqual(pages(window([page])), ["https://vault.test/"])
    }

    // Review round 5, finding 2. Mutation: skip a web area with no url → its frame
    // answers for a page nobody can name → red.
    func testAPageWithNoAddressIsNotNamedByItsFrame() {
        let page = Element(role: "AXWebArea", url: nil, children: [frame])
        XCTAssertEqual(pages(window([page])), [""])
    }

    // A split view. Mutation: stop at the first page → the second is never checked → red.
    func testEveryPageSideBySideCounts() {
        let left = Element(role: "AXWebArea", url: "https://a.test/")
        let right = Element(
            role: "AXGroup", children: [Element(role: "AXWebArea", url: "https://vault.test/")]
        )
        XCTAssertEqual(pages(window([left, right])), ["https://a.test/", "https://vault.test/"])
    }

    func testNoWebAreaAtAllIsNoPage() {
        XCTAssertEqual(pages(window([Element(role: "AXGroup")])), [])
    }

    // Mutation: ignore a bound, or say the walk was whole → a page may be missed in
    // silence → red.
    func testAWalkCutShortSaysSo() {
        let page = Element(role: "AXWebArea", url: "https://a.test/")
        let full = window([page, Element(role: "AXGroup"), Element(role: "AXGroup")])
        XCTAssertEqual(pages(full, limit: 4), ["https://a.test/"])
        XCTAssertEqual(pages(full, limit: 3), ["https://a.test/", ""])
        XCTAssertEqual(pages(full, expired: { true }), [""])
    }

    // Mutation: open the tabs too → a window with many tabs is never read whole → red.
    func testManyTabsDoNotUseUpTheWalk() {
        let tab = Element(
            role: "AXRadioButton", children: Array(repeating: Element(role: "AXStaticText"), count: 20)
        )
        let strip = Element(role: "AXTabGroup", children: Array(repeating: tab, count: 300))
        let page = Element(role: "AXWebArea", url: "https://a.test/")
        XCTAssertEqual(pages(window([strip, page])), ["https://a.test/"])
    }

    func testTheDocumentNamesTheOnePageOfTheWindow() {
        let doc = "https://doc.test/"
        XCTAssertEqual(windowPages(document: doc, webAreas: [], finished: true), [doc])
        XCTAssertEqual(windowPages(document: doc, webAreas: [""], finished: true), [doc])
        XCTAssertEqual(windowPages(document: doc, webAreas: [doc], finished: true), [doc])
        XCTAssertEqual(windowPages(document: "", webAreas: [], finished: true), [])
        // Of two pages it cannot say which one it names: the nameless one stays so.
        XCTAssertEqual(
            windowPages(document: doc, webAreas: [doc, ""], finished: true), [doc, ""]
        )
        XCTAssertEqual(
            windowPages(document: doc, webAreas: ["https://a.test/"], finished: true),
            ["https://a.test/", doc]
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

    // Review round 6, low 3: the time runs out INSIDE the last read. Mutation: no check
    // on the way out → «[a]», as if the group had held nothing → red.
    func testALastReadThatRanOutOfTimeIsACutWalk() {
        let a = Element(role: "AXWebArea", url: "https://a.test/")
        var asked = 0
        let late = { () -> Bool in
            asked += 1
            return asked > 3
        }
        XCTAssertEqual(
            pages(window([a, Element(role: "AXGroup")]), expired: late), ["https://a.test/", ""]
        )
    }

    // MARK: - a browser's own panel (review round 6, finding 1)

    private let place = CGRect(x: 100, y: 80, width: 600, height: 400)
    private func parent(
        _ sheets: [(String, CGWindowID?, CGRect?)], alone: Bool = true
    ) -> String? {
        panelParent(
            number: 7, frame: place, alone: alone,
            sheets: sheets.map { (window: $0.0, sheet: SheetFact(number: $0.1, frame: $0.2)) }
        )
    }

    // Mutations, each red: ask for the number only (a service's panel has no parent);
    // take the first of two (the other window may be the vault); ignore `alone`.
    func testAPanelBelongsToTheOneWindowWithThatSheet() {
        let elsewhere = place.offsetBy(dx: 40, dy: 0)
        XCTAssertEqual(parent([("a", 7, elsewhere), ("b", 8, place)]), "a")
        XCTAssertEqual(parent([("a", 9, elsewhere), ("b", 8, place)]), "b")
        XCTAssertEqual(parent([("b", nil, place)]), "b")
        XCTAssertNil(parent([("a", 9, place), ("b", 8, place)]))
        XCTAssertNil(parent([("a", 7, place), ("b", 7, place)]))
        XCTAssertNil(parent([("b", 8, place)], alone: false))
        XCTAssertNil(parent([("a", 9, elsewhere), ("b", nil, nil)]))
        XCTAssertNil(parent([]))
    }

    // «Replace it?» is a sheet of the save sheet. Mutation: look one level down only, or
    // give back the sheet in between → red. A popover is no sheet.
    func testASheetOfASheetBelongsToTheWindow() {
        let replace = Element(role: "AXSheet", url: "replace")
        let save = Element(role: "AXSheet", url: "save", children: [replace])
        let popup = Element(role: "AXPopover", url: "popup", children: [replace])
        let browser = Element(role: "AXWindow", url: "browser", children: [save, popup])
        let other = Element(role: "AXWindow", url: "other")
        let found = sheetsOf([other, browser], children: { $0.children }, role: { $0.role })
        XCTAssertEqual(found.map { $0.sheet.url }, ["save", "replace"])
        XCTAssertEqual(found.map { $0.window.url }, ["browser", "browser"])
    }
}
