import AppKit
import XCTest

@testable import tentacle_desktop

// feat/never-capture-origins, round 10: a page that never finishes loading may be looked at
// once its own text is what the window draws. The old picture must never pass for it.
final class DrawnTests: XCTestCase {
    private let news = [
        "Researchers map the slow drift of river islands",
        "Sand is carried from the upstream edge and settles behind the trees.",
    ]
    private let vault = ["Passwords", "Bank of the North", "recovery codes 48213 99027"]

    func testThePictureIsOfThePageWhoseTextItShows() {
        XCTAssertTrue(pictureIsOfPage(picture: news, page: news + ["more, below the fold"]))
        // What was misread, and text inside images.
        XCTAssertTrue(pictureIsOfPage(picture: news + ["Advertisement"], page: news))
        XCTAssertTrue(pictureIsOfPage(picture: ["CAFÉ  résumé, Straße"], page: ["cafe resume strasse Straße"]))
    }

    // Mutations, each red: ask the other way round (is the page's text in the picture);
    // a lower share; no least number of words.
    func testTheOldPictureNeverPassesForTheNewPage() {
        XCTAssertFalse(pictureIsOfPage(picture: vault, page: news))
        // The new page has a little of what the old one shows, and the old one shows all of it.
        XCTAssertFalse(pictureIsOfPage(picture: vault + ["Passwords, bank"], page: ["Passwords", "Bank"]))
        XCTAssertFalse(pictureIsOfPage(picture: news + vault, page: news))
        // Nothing to read, or next to nothing, proves nothing.
        XCTAssertFalse(pictureIsOfPage(picture: [], page: news))
        XCTAssertFalse(pictureIsOfPage(picture: ["of", "the", "map"], page: news))
        XCTAssertFalse(pictureIsOfPage(picture: ["researchers"], page: news))
        let one = ["congratulations congratulations"]
        XCTAssertFalse(pictureIsOfPage(picture: one, page: news + one))
        XCTAssertFalse(pictureIsOfPage(picture: ["sand, edge"], page: news))
        XCTAssertFalse(pictureIsOfPage(picture: news, page: []))
        // Letters may be misread, but not so many that it is another word.
        XCTAssertTrue(pictureIsOfPage(picture: ["TeseaTchers map the slow dTift of TiveT islands"], page: news))
        XCTAssertFalse(pictureIsOfPage(picture: ["mottles remind greed"], page: news))
        // A word counts as often as it is there.
        XCTAssertFalse(pictureIsOfPage(
            picture: ["researchers islands", "secret secret secret secret"], page: news + ["secrets"]
        ))
    }

    // The reader itself, on ordinary text under a big heading, on a colour. Mutation: read the
    // picture whole, where it finds the heading alone → red.
    func testTheReaderFindsOrdinaryTextUnderABigHeading() throws {
        let context = try XCTUnwrap(CGContext(
            data: nil, width: 1600, height: 900, bitsPerComponent: 8, bytesPerRow: 0,
            space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue
        ))
        context.setFillColor(CGColor(red: 0, green: 0.66, blue: 0, alpha: 1))
        context.fill(CGRect(x: 0, y: 0, width: 1600, height: 900))
        XCTAssertEqual(textOfPicture(try XCTUnwrap(context.makeImage())), [])
        NSGraphicsContext.saveGraphicsState()
        NSGraphicsContext.current = NSGraphicsContext(cgContext: context, flipped: false)
        func draw(_ text: String, _ y: Int, _ name: String, _ size: CGFloat) throws {
            let font = try XCTUnwrap(NSFont(name: name, size: size))
            (text as NSString).draw(at: NSPoint(x: 10, y: y), withAttributes: [.font: font])
        }
        let body = "The islands of the lower delta move by as much as forty metres a year, according to measurements"
        for line in 0..<12 { try draw(body, 10 + line * 56, "Georgia", 30) }
        try draw(news[0], 760, "Georgia-Bold", 60)
        NSGraphicsContext.restoreGraphicsState()
        let read = textOfPicture(try XCTUnwrap(context.makeImage()))
        let all = comparableWords(Array(repeating: body, count: 12) + [news[0]]).count
        XCTAssertGreaterThanOrEqual(comparableWords(read).count, all, "\(read)")
        XCTAssertTrue(pictureIsOfPage(picture: read, page: [body, news[0]]))
        XCTAssertFalse(pictureIsOfPage(picture: read, page: vault))
    }

    // Back at the same address after another page: the picture is that page's until the next
    // draw. Mutations, each red: remember for ever; another address or element counts.
    func testAPageFoundDrawnIsBelievedOnlyWhileItIsAskedAgainAndAgain() {
        let pages = DrawnPages()
        let one = AXUIElementCreateApplication(900_001)
        let a = "https://a.test/"
        pages.add(one, a, at: 10)
        XCTAssertFalse(pages.has(one, "https://b.test/", at: 10.1))
        XCTAssertFalse(pages.has(AXUIElementCreateApplication(900_002), a, at: 10.1))
        for now in [10.3, 10.6, 10.9] { XCTAssertTrue(pages.has(one, a, at: now)) }
        XCTAssertFalse(pages.has(one, a, at: 11.3))
    }
}
