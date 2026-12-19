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
        var loaded: Bool?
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
        return windowPages(
            document: nil, webAreas: found.urls, finished: found.finished, fields: []
        ).pages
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

    // Review round 11, finding 4: a pane whose page was loading when Chrome was first asked
    // gives no web area, and the document is the other pane's. Mutations, each red: do not
    // count the selected tabs; count those of the page, or of every list together; no tab at all is a page missing.
    func testEachSelectedTabHasAPage() {
        let page = Element(role: "AXWebArea", url: "https://a.test/")
        func tabs(_ selected: Bool...) -> Element {
            Element(role: "AXTabGroup", children: selected.map { on in
                Element(role: PAGE_TAB_ROLE, loaded: on)
            })
        }
        func shown(_ children: [Element], document: String? = "https://a.test/") -> [String] {
            let read = pageRead(
                root: window(children), children: { $0.children }, role: { $0.role },
                url: { $0.url }, selected: { $0.loaded == true }
            )
            return PageLook(read: read, document: document).pages
        }
        XCTAssertEqual(shown([tabs(true, false), page]), ["https://a.test/"])
        XCTAssertEqual(shown([tabs(true, true), page]), ["https://a.test/", ""])
        XCTAssertTrue(shown([tabs(true, true)]).contains(""))
        XCTAssertEqual(shown([tabs(true, true)], document: nil), [""])
        XCTAssertEqual(shown([tabs(true, true), page, page]).filter(\.isEmpty), [])
        // Chrome's offer to translate the page has a list of tabs of its own (measured).
        XCTAssertEqual(shown([tabs(true), tabs(true, false), page]), ["https://a.test/"])
        // The browser's own page, and a window with no tabs.
        XCTAssertEqual(shown([tabs(true, false)], document: nil), [])
        XCTAssertEqual(shown([page]), ["https://a.test/"])
        // A choice in the page is not a tab.
        let choices = Element(role: "AXWebArea", url: "https://a.test/", children: [tabs(true, true)])
        XCTAssertEqual(shown([tabs(true), choices]), ["https://a.test/"])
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
        let named = { (document: String, areas: [String]) in
            windowPages(
                document: document, webAreas: areas, finished: true, fields: [.text("doc.test")]
            ).pages
        }
        XCTAssertEqual(named(doc, []), [doc])
        XCTAssertEqual(named(doc, [""]), [doc])
        XCTAssertEqual(named(doc, [doc]), [doc])
        XCTAssertEqual(named("", []), [])
        // Of two pages it cannot say which one it names: the nameless one stays so.
        XCTAssertEqual(named(doc, [doc, ""]), [doc, ""])
        XCTAssertEqual(named(doc, ["https://a.test/"]), ["https://a.test/", doc])
    }

    // Round 9, measured in Chrome: from the moment the next page is drawn until it has
    // LOADED (5 s and more), `AXDocument` still names the page before; only the address
    // field has the new one. Mutation: trust the document alone → the listed page is
    // read as the ordinary one → red.
    func testADocumentNoWebAreaConfirmsNeedsTheAddressFieldToAgree() {
        let doc = "https://ordinary.test/a?b#c"
        func said(_ fields: [FieldState], _ document: String? = nil, areas: [String] = [])
            -> (pages: [String], loading: Bool)
        {
            windowPages(document: document ?? doc, webAreas: areas, finished: true, fields: fields)
        }
        for same in ["ordinary.test/a?b#c", "https://www.ordinary.test/", "ORDINARY.test", " ordinary.test "] {
            XCTAssertEqual(said([.text(same)]).pages, [doc], same)
            XCTAssertFalse(said([.text(same)]).loading, same)
        }
        // Between two pages: both sites count.
        let between = said([.text("vault.test/#/login")])
        XCTAssertEqual(between.pages, [doc, "https://vault.test/"])
        XCTAssertTrue(between.loading)
        XCTAssertEqual(said([.text("http://vault.test:81/x")]).pages, [doc, "http://vault.test:81/"])
        // It names no site, is empty, cannot be read, or is not there: nothing is proved.
        for none in [[.text("how to bake")], [.empty], [.unreadable], []] as [[FieldState]] {
            XCTAssertEqual(said(none).pages, [doc, ""])
            XCTAssertTrue(said(none).loading)
        }
        // A second field of the toolbar does not hide the one that agrees.
        XCTAssertEqual(said([.empty, .text("ordinary.test")]).pages, [doc])
        // A web area that names the same page needs no field, and one of a side panel is
        // not a word on the document.
        XCTAssertEqual(said([], areas: [doc]).pages, [doc])
        XCTAssertEqual(said([.text("vault.test")], areas: ["https://side.test/"]).pages,
                       ["https://side.test/", doc, "https://vault.test/"])
        // Not a site: a new tab has an empty field, a file or an internal page names itself.
        XCTAssertEqual(said([.empty], "chrome://newtab/").pages, ["chrome://newtab/"])
        XCTAssertEqual(said([.text("vault.test")], "chrome://newtab/").pages,
                       ["chrome://newtab/", "https://vault.test/"])
        XCTAssertEqual(said([.text("/tmp/a b.html")], "file:///tmp/a%20b.html").pages,
                       ["file:///tmp/a%20b.html"])
        // The same site written two ways.
        XCTAssertEqual(said([.text("bücher.test/x")], "https://xn--bcher-kva.test/x").loading, false)
    }

    // Safari: the address is the new page's, the picture the old one's until the first
    // draw. Mutation: ignore `AXLoaded` → red. One that does not say is not loading.
    func testAWebAreaThatHasNotLoadedIsLoading() {
        func loading(_ loaded: Bool?) -> Bool {
            let found = pageRead(
                root: window([Element(role: "AXWebArea", url: "https://a.test/")]),
                children: { $0.children }, role: { $0.role }, url: { $0.url },
                loaded: { _ in loaded }
            )
            return PageLook(read: found, document: nil).loading
        }
        XCTAssertTrue(loading(false))
        XCTAssertFalse(loading(true))
        XCTAssertFalse(loading(nil))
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
            children: { $0.children }, role: { $0.role }, url: { $0.url }, loaded: { $0.loaded },
            fieldState: { element in
                guard let value = element.url else { return .unreadable }
                return value.isEmpty ? .empty : .text(value)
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
        // Round 9, low 6, measured: Safari's history and bookmarks are views of the normal
        // window, the toolbar's field empty too. They list other pages' names and addresses:
        // an outline, and a search field of their own. Mutation: forget either → red.
        XCTAssertFalse(read(window([controls, Element(role: "AXOutline")])).isOwnCandidate)
        XCTAssertFalse(read(window([controls, Element(role: "AXTable")])).isOwnCandidate)
        XCTAssertFalse(read(window([controls, field("")])).isOwnCandidate)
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
        // Round 9, low 5: «it has no value» is not «readable and empty».
        XCTAssertEqual(fieldState(error: .noValue, value: nil), .unreadable)
        XCTAssertEqual(fieldState(error: .success, value: nil), .unreadable)
        XCTAssertEqual(fieldState(error: .success, value: "https://a.test/"), .text("https://a.test/"))
        XCTAssertEqual(fieldState(error: .success, value: 7), .unreadable)
        for error in [AXError.cannotComplete, .invalidUIElement, .failure, .attributeUnsupported] {
            XCTAssertEqual(fieldState(error: error, value: nil), .unreadable)
        }
    }

    // Round 9, low 5: the window's document is one of the reads the look rests on. Mutation:
    // read it apart, its failure dropped → a whole look with no page → red.
    func testADocumentThatDidNotAnswerMakesTheLookNotWhole() {
        func look(_ error: AXError) -> PageLook {
            let source = AXSource(
                copy: { _, attribute in (attribute == kAXDocumentAttribute ? error : .noValue, nil) },
                at: { _ in (.noValue, nil) }, number: nil
            )
            return livePageLook(AXUIElementCreateApplication(getpid()), AXReads(source))
        }
        XCTAssertEqual(look(.cannotComplete).pages, [""])
        XCTAssertEqual(look(.noValue).pages, [])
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

    // Round 10, measured in Chrome: one image nobody answers, and `AXDocument` is the
    // listed page for ever, under the ordinary one that has been drawn. Mutations, each red:
    // count it always; leave it out for a loaded web area, for a second web area, or when
    // the field agrees with neither or with both.
    func testADocumentOfThePageBeforeIsLeftOutOnlyForThePageBeingDrawn() {
        let old = "https://vault.test/"
        let new = "https://ordinary.test/news"
        func said(_ areas: [String], _ field: String, drawing: Bool = true) -> [String] {
            windowPages(
                document: old, webAreas: areas, finished: true, fields: [.text(field)], drawing: drawing
            ).pages
        }
        XCTAssertEqual(said([new], "ordinary.test/news"), [new])
        XCTAssertTrue(said([new], "ordinary.test/news", drawing: false).contains(old))
        XCTAssertTrue(said([new, "https://side.test/"], "ordinary.test/news").contains(old))
        XCTAssertTrue(said([new], "vault.test").contains(old))
        XCTAssertTrue(said([new], "how to bake").contains(old))
        XCTAssertTrue(said([""], "ordinary.test/news").contains(old))
        // Through the look: the web area says it has not loaded, and the look keeps saying so
        // until it is found drawn. Mutation: the document counts again from then on → red.
        let area = Element(role: "AXWebArea", url: new, loaded: false)
        var found = look(window([toolbar([field("ordinary.test/news")]), area]), document: old)
        XCTAssertEqual(found.pages, [new])
        XCTAssertTrue(found.loading)
        found.drawn = true
        XCTAssertEqual(found.pages, [new])
        XCTAssertFalse(found.loading)
    }

    // Chrome gives its web areas only to the pages that load after the question: asked
    // when the window names its page by `AXDocument` alone, and at no other time.
    func testAWindowWithNoWebAreaIsAskedForItOnce() {
        let bare = Scene([look(window([toolbar([field("a.test")])]), document: "https://a.test/")])
        _ = bare.settle()
        XCTAssertEqual(bare.asked, 1)
        let built = Element(role: "AXWebArea", url: "https://a.test/")
        for other in [
            look(window([controls, built]), document: "https://a.test/"), look(window([controls])),
        ] {
            let scene = Scene([other])
            _ = scene.settle()
            XCTAssertEqual(scene.asked, 0)
        }
    }

    /// A clock and a script of reads; every wait is recorded and advances the clock.
    private final class Scene {
        var reads: [PageLook]
        var waits: [Double] = []
        var woken = 0
        var asked = 0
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
                askForWebArea: { self.asked += 1 },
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
        let named = look(
            window([toolbar([field("a.test")]), Element(role: "AXWebArea", url: nil)]),
            document: "https://a.test/"
        )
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

    // Review round 13, low 2: the helper sends `unloaded` for a page that has not loaded,
    // and not for a loaded one, even when the picture proof found the first one drawn.
    // Mutations: always false → red; always true → red.
    func testThePageAnswerSaysUnloadedOnlyForAPageThatHasNotLoaded() {
        let a = "https://a.test/"
        var read = PageRead(urls: [a], finished: true, looked: 9, toolbar: true, toolbarFields: [])
        let loaded = PageLook(read: read, document: nil)
        XCTAssertEqual(pageSigns(loaded)["unloaded"] as? Bool, false)
        read.loading = true
        var unloaded = PageLook(read: read, document: nil)
        XCTAssertEqual(pageSigns(unloaded)["unloaded"] as? Bool, true)
        unloaded.drawn = true
        XCTAssertEqual(pageSigns(unloaded)["unloaded"] as? Bool, true)
        XCTAssertEqual(pageSigns(unloaded)["loading"] as? Bool, false)
        XCTAssertEqual(pageSigns(unloaded)["pages"] as? [String], [a])
    }
}
