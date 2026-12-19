import AppKit
import XCTest

@testable import tentacle_desktop

// feat/never-capture-origins, rounds 10 and 11: a page that never finishes loading may be
// looked at once its own text is what the window draws. The old picture must never pass for it.
final class DrawnTests: XCTestCase {
    private let news = [
        "Researchers map the slow drift of river islands",
        "Sand is carried from the upstream edge and settles behind the trees.",
        "Fishermen already knew. Their maps are corrected every spring.",
    ]
    private let signIn = ["Sign in to GitHub", "Username or email address", "Password", "Continue with Google"]

    private func row(_ n: Int) -> CGRect { CGRect(x: 20, y: CGFloat(n) * 40, width: 600, height: 20) }

    /// A page with one text in each row.
    private func page(_ rows: [String]) -> [PageText] {
        rows.enumerated().map { PageText(text: $1, frame: row($0), shown: true) }
    }

    private func picture(_ rows: [String], unread: [Int] = []) -> PictureText {
        PictureText(lines: rows.enumerated().map { ($1, row($0)) }.filter { !$0.0.isEmpty }, unread: unread.map(row))
    }

    func testThePictureIsOfThePageWhoseTextItShows() {
        XCTAssertTrue(pictureIsOfPage(picture: picture(news), page: page(news)))
        // Less than half of the page is not drawn yet, or could not be read.
        XCTAssertTrue(pictureIsOfPage(picture: picture([news[0], news[1]]), page: page(news)))
        // A little text inside an image, and a clock that went on.
        XCTAssertTrue(pictureIsOfPage(picture: picture(news + ["Advert"]), page: page(news)))
        XCTAssertTrue(pictureIsOfPage(picture: picture(news + ["12:04"]), page: page(news + ["12:03"])))
        XCTAssertTrue(pictureIsOfPage(
            picture: picture(["CAFÉ  résumé, ＡＢＣ"]), page: page(["cafe resume abc"])
        ))
        // A name explains what is drawn (an image's text), and is not looked for.
        let named = PageText(text: "Harbour Books, since 1974", frame: row(3), shown: false)
        XCTAssertTrue(pictureIsOfPage(picture: picture(news + ["Harbour Books"]), page: page(news) + [named]))
        let far = PageText(text: news.joined(), frame: row(9), shown: false)
        XCTAssertTrue(pictureIsOfPage(picture: picture(news), page: page(news) + [named, far, far]))
    }

    // Review round 11, finding 1: the reader gave two words of an old page it could not read,
    // and the new page has both. Mutation, red: no least share of the page's own text.
    func testAFewWordsTheTwoPagesShareProveNothing() {
        let shared = PictureText(lines: [("GitHub", row(0)), ("Google", row(3))])
        XCTAssertFalse(pictureIsOfPage(picture: shared, page: page(signIn)))
        // An old page that is nearly all image: one line of the new page is in it.
        XCTAssertFalse(pictureIsOfPage(picture: picture([news[0]]), page: page(news)))
        XCTAssertFalse(pictureIsOfPage(picture: picture([]), page: page(news)))
        XCTAssertFalse(pictureIsOfPage(picture: picture(news), page: []))
        XCTAssertFalse(pictureIsOfPage(picture: picture([news[0], "", ""]), page: page([news[0], news[1]])))
        // Next to nothing on both sides. Mutation: 9 letters are enough → red.
        XCTAssertFalse(pictureIsOfPage(picture: picture(["Google Mail"]), page: page(["Google Mail"])))
    }

    // Mutations, each red: what is seen and not read is ignored; a share of 0.8.
    func testWhatIsNotThePagesCountsAgainstIt() {
        XCTAssertFalse(pictureIsOfPage(picture: picture(news, unread: [3, 4]), page: page(news)))
        XCTAssertFalse(pictureIsOfPage(
            picture: picture(news + ["recovery code 48213 99027"]), page: page(news)
        ))
    }

    // Two pages of one template: all but one line alike. Mutation: no such rule → red.
    func testAnotherTextWhereThePageHasItsOwnIsAnotherPage() {
        let frame = news + news + news
        XCTAssertFalse(pictureIsOfPage(
            picture: picture(frame + ["Payroll 4,812"]), page: page(frame + ["Our products"])
        ))
    }

    // Mutation: compare the texts and not where they are → red.
    func testTheSameTextInAnotherPlaceIsAnotherPage() {
        XCTAssertFalse(pictureIsOfPage(picture: picture(news.reversed()), page: page(news)))
        let aside = page(news).map { PageText(text: $0.text, frame: $0.frame.offsetBy(dx: 700, dy: 0), shown: true) }
        XCTAssertFalse(pictureIsOfPage(picture: picture(news), page: aside))
    }

    // Mutation: one letter in three may be misread → red.
    func testAFewLettersMayBeMisread() {
        XCTAssertTrue(isFound(lettersOf("TeseaTchers map the slow dTift"), in: lettersOf(news[0])))
        XCTAssertTrue(isFound(lettersOf("sand ls carrled"), in: lettersOf(news[1])))
        XCTAssertFalse(isFound(lettersOf("map slow drift"), in: lettersOf(news[0])))
        XCTAssertFalse(isFound(lettersOf("balance 48213"), in: lettersOf("balance 99027")))
        XCTAssertFalse(isFound(lettersOf("four"), in: lettersOf("five foul")))
        XCTAssertFalse(isFound([], in: lettersOf(news[0])))
    }

    // Finding 2: no alphabet has a rule of its own, with spaces or without. Mutation: count
    // words → red.
    func testEveryAlphabetIsComparedAlike() {
        let pages = [
            ["川の中の島がゆっくり動く様子", "砂は上流側の端から運ばれる"], ["研究人员绘制河中岛屿的地图", "渔民们早就知道这些岛屿了"],
            ["연구진이 강 속 섬들의 이동을", "어부들은 이미 알고 있었다"], ["Учёные нанесли на карту острова", "Рыбаки и так это знали"],
            ["باحثون يرسمون خريطة جزر النهر", "كان الصيادون يعرفون ذلك"], ["शोधकर्ताओं ने द्वीपों का नक्शा", "मछुआरे यह पहले से जानते थे"],
            ["เกาะในแม่น้ำเคลื่อนที่ได้", "ชาวประมงรู้อยู่แล้ว"], ["Araştırmacılar nehir adalarını", "Balıkçılar bunu zaten biliyordu"],
        ]
        for (i, one) in pages.enumerated() {
            for (j, other) in pages.enumerated() {
                XCTAssertEqual(pictureIsOfPage(picture: picture(one), page: page(other)), i == j, "\(i) \(j)")
            }
        }
    }

    // MARK: - the page's own text

    private func element(_ n: pid_t) -> AXUIElement { AXUIElementCreateApplication(900_000 + n) }

    private struct Node {
        var role = "AXStaticText"
        var subrole: String?
        var value: String?
        var title: String?
        var loaded: Bool?
        var frame: CGRect
        var children: [pid_t] = []
    }

    private func reads(_ nodes: [pid_t: Node], fails: pid_t? = nil) -> AXReads {
        AXReads(AXSource(copy: { element, attribute in
            var id: pid_t = 0
            AXUIElementGetPid(element, &id)
            id -= 900_000
            if id == fails { return (.cannotComplete, nil) }
            guard let node = nodes[id] else { return (.noValue, nil) }
            var value: CFTypeRef?
            switch attribute {
            case kAXRoleAttribute: value = node.role as CFString
            case kAXSubroleAttribute: value = node.subrole as CFString?
            case kAXValueAttribute: value = node.value as CFString?
            case kAXTitleAttribute: value = node.title as CFString?
            case kAXChildrenAttribute: value = node.children.map(self.element) as CFArray
            case kAXPositionAttribute:
                var origin = node.frame.origin
                value = AXValueCreate(.cgPoint, &origin)
            case kAXSizeAttribute:
                var size = node.frame.size
                value = AXValueCreate(.cgSize, &size)
            case "AXLoaded": value = node.loaded as CFBoolean?
            default: value = nil
            }
            return (value == nil ? .noValue : .success, value)
        }, at: { _ in (.noValue, nil) }, number: nil))
    }

    private let view = CGRect(x: 100, y: 200, width: 800, height: 600)

    // Mutations, each red: a password's text is read (the field's, or what is in it); text
    // half out of view is looked for, or what Chrome leaves of it; a name is; places counted from the screen's corner.
    func testThePagesTextIsWhatIsInViewWithItsPlace() {
        let nodes: [pid_t: Node] = [
            1: Node(role: "AXWebArea", title: "River news", frame: CGRect(x: 100, y: 0, width: 800, height: 2000), children: [2, 3, 4, 5, 7, 8, 9]),
            2: Node(value: "in view", frame: CGRect(x: 120, y: 300, width: 200, height: 20)),
            3: Node(value: "half in view", frame: CGRect(x: 120, y: 790, width: 200, height: 20)),
            4: Node(value: "below", frame: CGRect(x: 120, y: 900, width: 200, height: 20)),
            5: Node(role: "AXTextField", subrole: "AXSecureTextField", value: "hunter2", frame: CGRect(x: 120, y: 340, width: 200, height: 20), children: [6]),
            6: Node(value: "hunter2", frame: CGRect(x: 120, y: 340, width: 200, height: 20)),
            8: Node(value: "cut by the edge", frame: CGRect(x: 120, y: 790, width: 200, height: 10)),
            9: Node(value: "cut above", frame: CGRect(x: 120, y: 200, width: 200, height: 10)),
            7: Node(role: "AXButton", title: "Send", frame: CGRect(x: 120, y: 400, width: 80, height: 20)),
        ]
        let texts = textOfPage(element(1), in: view, reads(nodes), expired: { false }) ?? []
        XCTAssertEqual(texts.map(\.text), ["River news", "in view", "half in view", "Send", "cut by the edge", "cut above"])
        XCTAssertEqual(texts.map(\.shown), [false, true, false, false, false, false])
        XCTAssertEqual(texts[1].frame, CGRect(x: 20, y: 100, width: 200, height: 20))
    }

    // What was not read could be what the picture lacks. Mutations, each red: give what there is.
    func testAPageNotReadWholeGivesNoText() {
        let page = Node(role: "AXWebArea", frame: view, children: Array(2...4))
        let text = Node(value: "in view", frame: CGRect(x: 120, y: 300, width: 200, height: 20))
        let nodes: [pid_t: Node] = [1: page, 2: text, 3: text, 4: text]
        XCTAssertEqual(textOfPage(element(1), in: view, reads(nodes), expired: { false })?.count, 3)
        XCTAssertNil(textOfPage(element(1), in: view, reads(nodes, fails: 4), expired: { false }))
        XCTAssertNil(textOfPage(element(1), in: view, reads(nodes), expired: { true }))
        let many = Node(role: "AXWebArea", frame: view, children: Array(repeating: 2, count: DRAWN_ELEMENTS))
        XCTAssertNil(textOfPage(element(1), in: view, reads([1: many, 2: text]), expired: { false }))
    }

    // MARK: - the picture's text

    // The reader itself. Its first use after a build takes half a minute.
    func testTheReaderReadsOrdinaryTextInItsPlace() throws {
        let rows = [
            "The islands of the lower delta move by as much as forty metres", "川の中の島がゆっくり動く様子を研究者が地図にした",
            "Araştırmacılar nehir adalarının yavaş sürüklenişini haritaladı", "Учёные нанесли на карту медленный дрейф островов",
        ]
        func drawn(_ texts: [String]) throws -> (picture: PictureText, page: [PageText]) {
            let context = try XCTUnwrap(CGContext(
                data: nil, width: 1600, height: 900, bitsPerComponent: 8, bytesPerRow: 0,
                space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue
            ))
            context.setFillColor(CGColor(red: 0.9, green: 0.95, blue: 0.9, alpha: 1))
            context.fill(CGRect(x: 0, y: 0, width: 1600, height: 900))
            NSGraphicsContext.saveGraphicsState()
            NSGraphicsContext.current = NSGraphicsContext(cgContext: context, flipped: false)
            var page: [PageText] = []
            for (n, text) in texts.enumerated() {
                (text as NSString).draw(at: NSPoint(x: 40, y: 800 - n * 100), withAttributes: [.font: NSFont.systemFont(ofSize: 30)])
                page.append(PageText(text: text, frame: CGRect(x: 20, y: 30 + n * 50, width: 700, height: 22), shown: true))
            }
            NSGraphicsContext.restoreGraphicsState()
            return (try XCTUnwrap(textOfPicture(try XCTUnwrap(context.makeImage()), scale: 2)), page)
        }
        let own = try drawn(rows)
        XCTAssertTrue(pictureIsOfPage(picture: own.picture, page: own.page), "\(own.picture)")
        XCTAssertFalse(pictureIsOfPage(picture: own.picture, page: page(news)))
        let empty = try drawn([])
        XCTAssertTrue(empty.picture.lines.isEmpty)
        // An alphabet it does not read: seen, and not taken for anything.
        let hebrew = try drawn(["חוקרים ממפים את הנדידה האיטית של איי הנהר", "הדייגים כבר ידעו"])
        XCTAssertFalse(hebrew.picture.unread.isEmpty)
        XCTAssertFalse(pictureIsOfPage(picture: hebrew.picture, page: hebrew.page))
    }

    private final class Gate: @unchecked Sendable {
        let open = DispatchSemaphore(value: 0)
        let entered = DispatchSemaphore(value: 0)
        private let lock = NSLock()
        private var count = 0
        var reads: Int { lock.withLock { count } }
        func enter() { lock.withLock { count += 1 }; entered.signal(); open.wait() }
    }

    // Finding 2: the first use of the reader takes up to a minute, and no look waits for it.
    // Mutations, each red: wait for the reading; a second one queues behind it; warm it twice.
    func testALookNeverWaitsForAReaderThatIsNotReady() async {
        let gate = Gate()
        let reader = PictureReader<Int> { _ in
            gate.enter()
            return PictureText()
        }
        reader.warm { 1 }
        XCTAssertEqual(gate.entered.wait(timeout: .now() + 5), .success)
        // Busy: no at once.
        let busy = await reader.text(of: 2, within: 60)
        XCTAssertNil(busy)
        XCTAssertEqual(gate.reads, 1)
        gate.open.signal()
        // Ready again, but this reading does not end in time (a look that waits gets it late).
        DispatchQueue.global().asyncAfter(deadline: .now() + 5) { gate.open.signal() }
        var late: PictureText? = PictureText()
        for _ in 0..<500 where gate.reads < 2 {
            late = await reader.text(of: 3, within: 0.05)
            if gate.reads < 2 { try? await Task.sleep(nanoseconds: 10_000_000) }
        }
        XCTAssertEqual(gate.reads, 2)
        XCTAssertNil(late)
        reader.warm { XCTFail("warmed twice"); return 4 }
        gate.open.signal()
        gate.open.signal()
        var ready: PictureText?
        for _ in 0..<500 where ready == nil {
            ready = await reader.text(of: 5, within: 60)
            if ready == nil { try? await Task.sleep(nanoseconds: 10_000_000) }
        }
        XCTAssertNotNil(ready)
    }

    // MARK: - one page, and the whole look

    private let a = "https://a.test/"

    private final class World {
        var address: [String?]
        var picture: PictureText?
        var page: [PageText]?
        var now = 10.0
        var pictures = 0
        init(_ address: [String?], _ picture: PictureText?, _ page: [PageText]?) {
            (self.address, self.picture, self.page) = (address, picture, page)
        }
        var source: DrawnSource {
            DrawnSource(
                address: { _ in self.address.count > 1 ? self.address.removeFirst() : self.address[0] },
                picture: { _ in self.pictures += 1; return self.picture },
                page: { _ in self.page },
                now: { self.now }
            )
        }
    }

    // Mutations, each red: the address is not compared with the look's, or not asked again after
    // the reading; a picture or a page that could not be read counts as drawn; every one does.
    func testAPageIsDrawnOnlyWhenEveryStepSaysSo() async {
        func drawn(_ world: World, _ addresses: [String]) async -> Bool {
            await isDrawn(element(1), addresses: addresses, known: DrawnPages(), world.source)
        }
        let (seen, text) = (picture(news), page(news))
        let whole = await drawn(World([a], seen, text), [a])
        XCTAssertTrue(whole)
        for (name, world, addresses) in [
            ("elsewhere since the look", World(["https://b.test/"], seen, text), [a]),
            ("elsewhere while it was read", World([a, "https://b.test/"], seen, text), [a, "https://b.test/"]),
            ("no address", World([nil], seen, text), [a]),
            ("no picture", World([a], nil, text), [a]),
            ("no page", World([a], seen, nil), [a]),
            ("another picture", World([a], picture(signIn), text), [a]),
        ] {
            let answer = await drawn(world, addresses)
            XCTAssertFalse(answer, name)
        }
    }

    // One look asks twice: the picture is read once, and only a page found drawn is remembered.
    func testThePictureIsReadOncePerLook() async {
        let known = DrawnPages()
        let world = World([a], picture(signIn), page(news))
        for expected in [false, false, true, true] {
            if expected { world.picture = picture(news) }
            world.now += 0.3
            let answer = await isDrawn(element(1), addresses: [a], known: known, world.source)
            XCTAssertEqual(answer, expected)
        }
        XCTAssertEqual(world.pictures, 3)
    }

    // Review round 11, finding 5, the first. Mutations, each red: every unloaded page counts as
    // drawn; only the first is looked for; the last one decides.
    func testALookIsStillLoadingUntilEveryPageOfItIsDrawn() async {
        let b = "https://b.test/"
        func look(_ drawn: [pid_t]) async -> PageLook {
            var read = PageRead(urls: [a, b], finished: true, looked: 9, toolbar: true, toolbarFields: [])
            read.loading = true
            var look = PageLook(read: read, document: nil)
            look.unloaded = [element(1), element(2)]
            let source = DrawnSource(
                address: { CFEqual($0, self.element(1)) ? self.a : b },
                picture: { one in
                    self.picture(drawn.contains { CFEqual(one, self.element($0)) } ? self.news : self.signIn)
                },
                page: { _ in self.page(self.news) }, now: { 10 }
            )
            return await withDrawn(look, known: DrawnPages(), source)
        }
        for drawn in [[], [1], [2]] as [[pid_t]] {
            let one = await look(drawn)
            XCTAssertTrue(one.loading, "\(drawn)")
            XCTAssertEqual(one.pages, [a, b])
        }
        let both = await look([1, 2])
        XCTAssertFalse(both.loading)
        // A page that says it is loading and that nobody can find is not drawn.
        var read = PageRead(urls: [a], finished: true, looked: 9, toolbar: true, toolbarFields: [])
        read.loading = true
        let none = await withDrawn(
            PageLook(read: read, document: nil), known: DrawnPages(), World([a], picture(news), page(news)).source
        )
        XCTAssertTrue(none.loading)
        // Nor is the window settled while its document names a site nobody confirms. Mutation:
        // what is drawn clears that too → red.
        read.toolbarFields = [.text("c.test")]
        var between = PageLook(read: read, document: b)
        between.unloaded = [element(1)]
        let other = await withDrawn(between, known: DrawnPages(), World([a], picture(news), page(news)).source)
        XCTAssertTrue(other.drawn)
        XCTAssertTrue(other.loading)
    }

    // Mutation: the web areas that have not loaded are not kept for the picture → red.
    func testAPageThatHasNotLoadedIsLookedForInThePicture() {
        func look(loaded: Bool?) -> PageLook {
            let area = Node(role: "AXWebArea", loaded: loaded, frame: view)
            return livePageLook(element(1), reads([1: Node(role: "AXWindow", frame: view, children: [2]), 2: area]))
        }
        XCTAssertEqual(look(loaded: false).unloaded, [element(2)])
        XCTAssertTrue(look(loaded: false).loading)
        for loaded in [true, nil] { XCTAssertEqual(look(loaded: loaded).unloaded, []) }
    }

    // Back at the same address after another page: the picture is that page's until the next
    // draw. Mutations, each red: remember for ever; another address or element counts.
    func testAPageFoundDrawnIsBelievedOnlyWhileItIsAskedAgainAndAgain() {
        let pages = DrawnPages()
        let one = element(1)
        pages.add(one, a, at: 10)
        XCTAssertFalse(pages.has(one, "https://b.test/", at: 10.1))
        XCTAssertFalse(pages.has(element(2), a, at: 10.1))
        for now in [10.3, 10.6, 10.9] { XCTAssertTrue(pages.has(one, a, at: now)) }
        XCTAssertFalse(pages.has(one, a, at: 11.3))
    }
}
