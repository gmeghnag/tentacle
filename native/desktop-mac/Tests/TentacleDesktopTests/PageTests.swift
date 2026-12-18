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

    // MARK: - the browser's own page, a slow first read, a sleeping tree (owner 2026-12-18; round 8)

    /// A text field's value is `url`: nil → unreadable, "" → empty, anything else → text.
    private func read(
        _ window: Element, limit: Int = PAGE_WALK_LIMIT, failed: @escaping () -> Bool = { false }
    ) -> PageRead {
        pageRead(
            root: window, limit: limit, expired: { false }, failed: failed,
            children: { $0.children }, role: { $0.role }, url: { $0.url },
            fieldState: { element in
                guard let value = element.url else { return .unreadable }
                return value.isEmpty ? .empty : .text
            }
        )
    }

    private func field(_ value: String?) -> Element { Element(role: "AXTextField", url: value) }
    private func toolbar(_ fields: [Element]) -> Element {
        Element(role: "AXToolbar", children: fields)
    }

    /// The browser's controls: a toolbar holding an EMPTY address field.
    private var controls: Element { toolbar([field("")]) }

    // Safari's start page: a toolbar with its address field EMPTY, no web area. Positive
    // proof. Mutations: a field with text → red; a field outside the toolbar → red; no
    // field → red; an unreadable field → red; a web area → red.
    func testTheBrowsersOwnPageNeedsAnEmptyAddressFieldInItsToolbar() {
        let start = window([controls] + Array(repeating: Element(role: "AXGroup"), count: 80))
        XCTAssertTrue(read(start).isOwnCandidate)
        // A field with text is a page being loaded (the first window of a restored Safari).
        XCTAssertFalse(read(window([toolbar([field("https://vault.test/")])])).isOwnCandidate)
        // A field that cannot be read.
        XCTAssertFalse(read(window([toolbar([field(nil)])])).isOwnCandidate)
        // No field at all (Safari's Settings window): a toolbar proves nothing.
        XCTAssertFalse(read(window([toolbar([])])).isOwnCandidate)
        // A field outside any toolbar (a search field in a table's header).
        XCTAssertFalse(read(window([field("")])).isOwnCandidate)
        // One field with text among empty ones.
        XCTAssertFalse(read(window([toolbar([field(""), field("x")])])).isOwnCandidate)
        // A page that is there, even one whose address is not readable yet.
        XCTAssertFalse(read(window([controls, Element(role: "AXWebArea", url: nil)])).isOwnCandidate)
        // A field in a group inside the toolbar still counts as the toolbar's.
        let deep = toolbar([Element(role: "AXGroup", children: [field("")])])
        XCTAssertTrue(read(window([deep])).isOwnCandidate)
    }

    // A walk that was cut, or one in which a read did not answer, is never whole.
    // Mutation: ignore `failed` → a failed read passes for «no page» → red.
    func testACutWalkOrAFailedReadIsNeverTheBrowsersOwnPage() {
        let long = toolbar([field(""), Element(role: "AXGroup"), Element(role: "AXGroup")])
        let cutShort = read(window([long, Element(role: "AXGroup")]), limit: 5)
        XCTAssertFalse(cutShort.finished)
        XCTAssertEqual(cutShort.toolbarFields, [.empty])
        XCTAssertFalse(cutShort.isOwnCandidate)
        var asked = 0
        let failing = read(window([controls, Element(role: "AXGroup")]), failed: {
            asked += 1
            return asked >= 2
        })
        XCTAssertFalse(failing.finished)
        XCTAssertFalse(failing.isOwnCandidate)
        XCTAssertFalse(read(window([controls]), failed: { true }).finished)
    }

    func testTheSystemsAnswerAboutTheFieldIsOnlyEmptyOrNot() {
        XCTAssertEqual(fieldState(error: .success, value: ""), .empty)
        XCTAssertEqual(fieldState(error: .noValue, value: nil), .empty)
        XCTAssertEqual(fieldState(error: .success, value: nil), .empty)
        XCTAssertEqual(fieldState(error: .success, value: "https://a.test/"), .text)
        XCTAssertEqual(fieldState(error: .success, value: 7), .unreadable)
        for error in [AXError.cannotComplete, .invalidUIElement, .failure, .attributeUnsupported] {
            XCTAssertEqual(fieldState(error: error, value: nil), .unreadable)
        }
    }

    // Firefox: 5-6 nodes, no web area, no toolbar. Proves nothing: not its own page,
    // and a tree to wake. A tree with its controls is not asleep.
    func testANearlyEmptyTreeProvesNothingAndIsAskedToWake() {
        let sleeping = read(window(Array(repeating: Element(role: "AXGroup"), count: 4)))
        XCTAssertFalse(sleeping.isOwnCandidate)
        XCTAssertTrue(sleeping.isNearlyEmpty)
        XCTAssertFalse(read(window([controls])).isNearlyEmpty)
        XCTAssertFalse(read(window([Element(role: "AXWebArea", url: "https://a.test/")])).isNearlyEmpty)
        let big = read(window(Array(repeating: Element(role: "AXGroup"), count: 40)))
        XCTAssertFalse(big.isNearlyEmpty)
    }

    private func look(_ window: Element, document: String? = nil) -> PageLook {
        PageLook(read: read(window), document: document)
    }

    /// A clock and a script of reads; every wait is recorded and advances the clock.
    private final class Scene {
        var reads: [PageLook]
        var waits: [Double] = []
        var woken = 0
        var now = 0.0
        init(_ reads: [PageLook]) { self.reads = reads }
        func settle(patient: Bool = true) -> (look: PageLook, count: Int) {
            var count = 0
            let found = settledLook(
                patient: patient,
                read: {
                    count += 1
                    self.now += 0.02
                    return self.reads.count > 1 ? self.reads.removeFirst() : self.reads[0]
                },
                wake: { _ in self.woken += 1 },
                wait: { self.waits.append($0); self.now += $0 },
                elapsed: { self.now }
            )
            return (found, count)
        }
    }

    // Round 8, finding 1. The tree is not built yet: toolbar and a field, no web area; the
    // second read has the page. Mutation: own after ONE read → red.
    func testAPageNotBuiltYetIsNotTheBrowsersOwnPageAfterTheSecondRead() {
        let unbuilt = look(window([controls]))
        let built = look(window([controls, Element(role: "AXWebArea", url: "https://vault.test/")]))
        let scene = Scene([unbuilt, built])
        let (found, count) = scene.settle()
        XCTAssertEqual(count, 2)
        XCTAssertEqual(found.pages, ["https://vault.test/"])
        XCTAssertFalse(found.isOwn)
    }

    // A field that has text only on the second read is a page being loaded.
    func testAFieldThatFillsBetweenTheTwoReadsIsNotOwn() {
        let empty = look(window([controls]))
        let filled = look(window([toolbar([field("https://vault.test/")])]))
        let (found, count) = Scene([empty, filled]).settle()
        XCTAssertGreaterThanOrEqual(count, 2)
        XCTAssertFalse(found.isOwn)
    }

    // The start page: two reads in a row are the candidate, and only then is it own.
    // Mutations: one read is enough → red; no second read when time is short → still not own.
    func testTheBrowsersOwnPageIsConfirmedByTwoReads() {
        let scene = Scene([look(window([controls]))])
        let (found, count) = scene.settle()
        XCTAssertEqual(count, 2)
        XCTAssertTrue(found.isOwn)
        XCTAssertLessThan(scene.now, PAGE_TOTAL_SECONDS)
        // No time for the second read: unknown, never own.
        let late = Scene([look(window([controls]))])
        late.now = PAGE_TOTAL_SECONDS
        let (alone, readsAlone) = late.settle()
        XCTAssertEqual(readsAlone, 1)
        XCTAssertFalse(alone.isOwn)
        // A panel does not wait for a second read, and is never own.
        let panel = Scene([look(window([controls]))])
        XCTAssertFalse(panel.settle(patient: false).look.isOwn)
        // The document names the page: not the browser's own.
        let named = PageLook(read: read(window([controls])), document: "https://a.test/")
        XCTAssertFalse(Scene([named]).settle().look.isOwn)
    }

    // Safari: no address on the first query, the address on the next.
    func testAFirstReadWithAWebAreaAndNoAddressIsReadAgain() {
        let loading = look(window([controls, Element(role: "AXWebArea", url: nil)]))
        let loaded = look(window([controls, Element(role: "AXWebArea", url: "https://a.test/")]))
        let scene = Scene([loading, loaded])
        let (found, count) = scene.settle()
        XCTAssertEqual(found.pages, ["https://a.test/"])
        XCTAssertEqual(count, 2)
        XCTAssertEqual(scene.woken, 0)
    }

    // «Well under a second in total».
    func testTheRetryIsBoundedWellUnderASecond() {
        let never = look(window([controls, Element(role: "AXWebArea", url: nil)]))
        let scene = Scene([never])
        let (found, count) = scene.settle()
        XCTAssertEqual(found.pages, [""])
        XCTAssertLessThanOrEqual(count, 1 + PAGE_RETRY_PAUSES.count)
        XCTAssertLessThan(scene.now, 0.8)
        XCTAssertLessThan(PAGE_TOTAL_SECONDS, 1.0)
        let slow = Scene([never])
        slow.now = PAGE_TOTAL_SECONDS
        XCTAssertEqual(slow.settle().count, 1)
    }

    // Mutations: retry when the answer is whole; when a bound cut the walk; for a panel.
    func testNothingIsReadAgainWhenItNeedsNoMore() {
        let whole = look(window([controls, Element(role: "AXWebArea", url: "https://a.test/")]))
        XCTAssertEqual(Scene([whole]).settle().count, 1)
        let cut = PageLook(read: read(window([controls, Element(role: "AXGroup")]), limit: 2), document: nil)
        XCTAssertEqual(Scene([cut]).settle().count, 1)
        let nameless = look(window([controls, Element(role: "AXWebArea", url: nil)]))
        XCTAssertEqual(Scene([nameless]).settle(patient: false).count, 1)
        let named = look(window([Element(role: "AXWebArea", url: nil)]), document: "https://a.test/")
        XCTAssertEqual(Scene([named]).settle().count, 1)
        // A failed read is not read again.
        let failed = PageLook(read: read(window([controls]), failed: { true }), document: nil)
        XCTAssertEqual(Scene([failed]).settle().count, 1)
    }

    // Firefox. A tree nearly empty is woken, ONCE per look, and read again.
    func testASleepingTreeIsWokenAndReadAgain() {
        let asleep = look(window(Array(repeating: Element(role: "AXGroup"), count: 4)))
        let awake = look(window([controls, Element(role: "AXWebArea", url: "https://a.test/")]))
        let scene = Scene([asleep, awake])
        XCTAssertEqual(scene.settle().look.pages, ["https://a.test/"])
        XCTAssertEqual(scene.woken, 1)
        let stays = Scene([asleep])
        XCTAssertEqual(stays.settle().look.pages, [])
        XCTAssertEqual(stays.woken, 1)
        let loading = Scene([look(window([controls, Element(role: "AXWebArea", url: nil)]))])
        _ = loading.settle()
        XCTAssertEqual(loading.woken, 0)
    }

    // At most once per process.
    func testAnApplicationIsWokenOnceForTheLifeOfTheHelper() {
        let ledger = WakeLedger()
        XCTAssertTrue(ledger.claim(pid: 41))
        XCTAssertFalse(ledger.claim(pid: 41))
        XCTAssertTrue(ledger.claim(pid: 42))
        XCTAssertFalse(ledger.claim(pid: 42))
    }
}
