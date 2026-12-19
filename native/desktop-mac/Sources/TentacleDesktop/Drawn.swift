import ApplicationServices
import CoreGraphics
import Foundation
import ScreenCaptureKit
import Vision

/// Is a page that has not finished loading the one the window DRAWS
/// (feat/never-capture-origins, rounds 10 and 11)? Its address is there at once, but until
/// its first draw the window keeps the picture of the page before it, for as long as that
/// takes (measured in Safari: 20 s and more, with no limit). And a page may never finish
/// (one image nobody answers), long after it was drawn. No accessibility attribute tells
/// the two apart, so the picture is asked: is the text in it this page's, where this page
/// has it?
///
/// Both ways, and by PLACE. Of the text in the picture, nearly all must be what the page
/// has at that place; text that is seen but cannot be read counts as not the page's. Of the
/// text the page shows, at least half must be read in the picture at its place: a few words
/// the two pages share prove nothing, nor does a picture with little text. And nowhere may
/// the picture have another text than the page: two pages of one template. Compared letter
/// by letter, so no language and no alphabet has a rule of its own. Anything not known (the reader is not ready, a read that
/// failed, a walk cut short) is «not drawn». The text is read on this Mac and compared here:
/// none of it is returned, logged or kept.

/// Of the letters in the picture, how many must be the page's at that place. The rest is
/// text inside images, and what the reader got wrong.
let DRAWN_PICTURE_SHARE = 0.9
/// Of the letters the page shows, how many must be in the picture.
let DRAWN_PAGE_SHARE = 0.5
/// With fewer of the page's letters than this in the picture, nothing is proved.
let DRAWN_LETTERS = 12
/// One letter in this many may be misread.
let DRAWN_MISREAD = 5
/// A line with this many letters, where the page has a text of its own that is not there, is
/// another page's: however much else the two have alike. Fewer may be a clock.
let DRAWN_OTHER_LETTERS = 5
/// How far from its element a line may be, in points.
let DRAWN_SLACK: CGFloat = 4

/// One piece of a page's text and where it is. `shown`: text on the page itself, all of it
/// in view; a name or a title may be on no screen, and the line at the edge of the window may
/// be cut in half: those can explain the picture and are not looked for in it.
struct PageText {
    var text: String
    var frame: CGRect
    var shown: Bool
}

/// What the picture has: the lines that were read, and the places with text that was not.
struct PictureText {
    var lines: [(text: String, box: CGRect)] = []
    var unread: [CGRect] = []
}

/// The letters and digits of a text, with no case, accents or width.
func lettersOf(_ text: String) -> [UInt32] {
    text.folding(options: [.caseInsensitive, .diacriticInsensitive, .widthInsensitive], locale: nil)
        .unicodeScalars
        .filter { $0.properties.isAlphabetic || $0.properties.numericType != nil }
        .map(\.value)
}

/// Is `part` somewhere in `whole`, in order, but for a few letters misread?
func isFound(_ part: [UInt32], in whole: [UInt32]) -> Bool {
    let allowed = part.count / DRAWN_MISREAD
    guard !part.isEmpty, whole.count + allowed >= part.count else { return false }
    // The edits from `part` to the best piece of `whole`: it may start and end anywhere.
    var row = [Int](repeating: 0, count: whole.count + 1)
    for (i, letter) in part.enumerated() {
        var corner = row[0]
        row[0] = i + 1
        var best = row[0]
        for j in 1..<(whole.count + 1) {
            let edit = min(corner + (letter == whole[j - 1] ? 0 : 1), row[j] + 1, row[j - 1] + 1)
            corner = row[j]
            row[j] = edit
            best = min(best, edit)
        }
        if best > allowed { return false }
    }
    return true
}

/// A line is at an element's place when its middle is in the element's height, and they
/// share some of the width.
private func isAt(_ line: CGRect, _ frame: CGRect) -> Bool {
    let place = frame.insetBy(dx: -DRAWN_SLACK, dy: -DRAWN_SLACK)
    return line.midY >= place.minY && line.midY <= place.maxY && line.minX < place.maxX && line.maxX > place.minX
}

/// PURE. Is the text of the picture this page's?
func pictureIsOfPage(picture: PictureText, page: [PageText]) -> Bool {
    let elements = page.map { (letters: lettersOf($0.text), frame: $0.frame, shown: $0.shown) }
        .filter { !$0.letters.isEmpty }
    let lines = picture.lines.map { (letters: lettersOf($0.text), box: $0.box) }
        .filter { !$0.letters.isEmpty }
    var seen = picture.unread.reduce(0) { $0 + lettersIn($1) }
    var explained = 0
    var others: [CGRect] = []
    for line in lines {
        seen += line.letters.count
        let here = elements.filter { isAt(line.box, $0.frame) }.flatMap(\.letters)
        if isFound(line.letters, in: here) {
            explained += line.letters.count
        } else if line.letters.count >= DRAWN_OTHER_LETTERS {
            others.append(line.box)
        }
    }
    var shown = 0
    var found = 0
    for element in elements where element.shown {
        shown += element.letters.count
        let here = lines.filter { isAt($0.box, element.frame) }.flatMap(\.letters)
        if isFound(element.letters, in: here) {
            found += element.letters.count
        } else if others.contains(where: { isAt($0, element.frame) }) {
            return false
        }
    }
    return found >= DRAWN_LETTERS
        && Double(found) >= DRAWN_PAGE_SHARE * Double(shown)
        && Double(explained) >= DRAWN_PICTURE_SHARE * Double(seen)
}

/// How many letters a place with unread text may have: more rather than fewer.
private func lettersIn(_ box: CGRect) -> Int {
    max(1, Int((2 * box.width / max(box.height, 1)).rounded(.up)))
}

/// How many of a page's elements are read for its text, and for how long.
let DRAWN_ELEMENTS = 2500
let DRAWN_SECONDS = 0.6

/// The text of the page inside `visible`, placed from its corner. `nil` when a read failed
/// or a bound was met: what was not read could be what the picture lacks. A password's text
/// is never read.
func textOfPage(
    _ webArea: AXUIElement, in visible: CGRect, _ reads: AXReads = AXReads(),
    expired: () -> Bool
) -> [PageText]? {
    var texts: [PageText] = []
    var stack = [webArea]
    var looked = 0
    while let element = stack.popLast() {
        looked += 1
        if looked > DRAWN_ELEMENTS || expired() { return nil }
        let frame = frameOf(element, reads) ?? .zero
        let placed = frame.width > 0 && frame.height > 0
        if placed, !frame.intersects(visible) { continue }
        let role = stringAttribute(element, kAXRoleAttribute, reads)
        let secret = "AXSecureTextField"
        if role == secret || stringAttribute(element, kAXSubroleAttribute, reads) == secret { continue }
        if placed {
            let at = frame.offsetBy(dx: -visible.minX, dy: -visible.minY)
            for attribute in [
                kAXValueAttribute, kAXTitleAttribute, kAXDescriptionAttribute, kAXPlaceholderValueAttribute,
            ] {
                guard let text = stringAttribute(element, attribute, reads), !text.isEmpty else { continue }
                let shown = role == kAXStaticTextRole && attribute == kAXValueAttribute
                // Chrome gives a cut element the height that is left of it (measured).
                let whole = frame.minY > visible.minY && frame.maxY < visible.maxY
                texts.append(PageText(text: text, frame: at, shown: shown && whole))
            }
        }
        stack.append(contentsOf: children(element, reads).reversed())
    }
    return reads.failure == nil ? texts : nil
}

/// What can be read in a picture, and what has the shape of text and cannot. `nil`: it
/// failed. Boxes in points from the top left corner.
func textOfPicture(_ image: CGImage, scale: CGFloat) -> PictureText? {
    let read = VNRecognizeTextRequest()
    read.recognitionLevel = .accurate
    read.usesLanguageCorrection = false
    read.automaticallyDetectsLanguage = true
    let shapes = VNDetectTextRectanglesRequest()
    guard (try? VNImageRequestHandler(cgImage: image).perform([read, shapes])) != nil else { return nil }
    let size = CGSize(width: CGFloat(image.width) / scale, height: CGFloat(image.height) / scale)
    let place = { (box: CGRect) in
        CGRect(
            x: box.minX * size.width, y: (1 - box.maxY) * size.height,
            width: box.width * size.width, height: box.height * size.height
        )
    }
    var found = PictureText()
    for line in read.results ?? [] {
        guard let text = line.topCandidates(1).first?.string else { continue }
        found.lines.append((text, place(line.boundingBox)))
    }
    for shape in shapes.results ?? [] {
        let box = place(shape.boundingBox)
        let middle = CGPoint(x: box.midX, y: box.midY)
        if !found.lines.contains(where: { $0.box.contains(middle) }) { found.unread.append(box) }
    }
    return found
}

/// How long a look waits for the reader. The system prepares it at its first use, once for
/// each alphabet and each version of this program (measured: up to 51 s): the look does not
/// wait for that, and the next ones find it ready.
let DRAWN_READ_SECONDS = 0.8

/// One reading at a time, and never longer than the look has.
final class PictureReader<Picture: Sendable>: @unchecked Sendable {
    private let lock = NSLock()
    private var busy = false
    private var warmed = false
    private let read: @Sendable (Picture) -> PictureText?

    init(_ read: @escaping @Sendable (Picture) -> PictureText?) { self.read = read }

    private func claim() -> Bool {
        lock.lock()
        defer { lock.unlock() }
        if busy { return false }
        busy = true
        return true
    }

    private func release() {
        lock.lock()
        busy = false
        lock.unlock()
    }

    /// `nil`: not in time, not ready, or it failed.
    func text(of picture: Picture, within seconds: Double) async -> PictureText? {
        guard claim() else { return nil }
        let answer = FirstAnswer<PictureText?>()
        return await withCheckedContinuation { continuation in
            answer.set(continuation)
            DispatchQueue.global(qos: .userInitiated).async {
                let found = self.read(picture)
                self.release()
                answer.give(found)
            }
            DispatchQueue.global().asyncAfter(deadline: .now() + seconds) { answer.give(nil) }
        }
    }

    /// Prepares the reader, once, with a picture nobody waits for.
    func warm(_ picture: () -> Picture?) {
        lock.lock()
        let first = !warmed
        warmed = true
        lock.unlock()
        guard first, let picture = picture(), claim() else { return }
        DispatchQueue.global(qos: .utility).async {
            _ = self.read(picture)
            self.release()
        }
    }
}

/// The first of two answers resumes the one that waits; the other is dropped.
private final class FirstAnswer<Value>: @unchecked Sendable {
    private let lock = NSLock()
    private var waiting: CheckedContinuation<Value, Never>?

    func set(_ continuation: CheckedContinuation<Value, Never>) { waiting = continuation }

    func give(_ value: Value) {
        lock.lock()
        let one = waiting
        waiting = nil
        lock.unlock()
        one?.resume(returning: value)
    }
}

/// How long a page found drawn is taken to be so without asking the picture again: as long
/// as the pause the caller makes between two answers (`DESKTOP_PAGE_GAP_MS`). After a
/// longer one the window may have shown another page and come back to this address, with
/// that page's picture.
let DRAWN_GAP_SECONDS = 0.35

/// The pages found drawn a moment ago, so that one look asks the picture once.
final class DrawnPages {
    private let lock = NSLock()
    private var known: [(element: AXUIElement, address: String, seen: Double)] = []

    func has(_ element: AXUIElement, _ address: String, at now: Double) -> Bool {
        lock.lock()
        defer { lock.unlock() }
        known.removeAll { now - $0.seen > DRAWN_GAP_SECONDS }
        guard let at = known.firstIndex(where: { CFEqual($0.element, element) && $0.address == address })
        else { return false }
        known[at].seen = now
        return true
    }

    func add(_ element: AXUIElement, _ address: String, at now: Double) {
        lock.lock()
        defer { lock.unlock() }
        known.append((element, address, now))
    }
}

/// What one answer about one page needs of the world.
struct DrawnSource {
    /// The page's address NOW.
    var address: (AXUIElement) -> String?
    /// Its picture, as text, or `nil`.
    var picture: (AXUIElement) async -> PictureText?
    /// The page's own text, or `nil`.
    var page: (AXUIElement) -> [PageText]?
    var now: () -> Double
}

/// Does the window draw this page? `addresses`: those the look gave; a page that has gone
/// elsewhere since is not one of them.
func isDrawn(
    _ webArea: AXUIElement, addresses: [String], known: DrawnPages, _ source: DrawnSource
) async -> Bool {
    guard let address = source.address(webArea), addresses.contains(address) else { return false }
    if known.has(webArea, address, at: source.now()) { return true }
    // The page's text is read after the picture was taken: what is drawn only goes forward.
    guard
        let picture = await source.picture(webArea), let page = source.page(webArea),
        pictureIsOfPage(picture: picture, page: page),
        source.address(webArea) == address
    else { return false }
    known.add(webArea, address, at: source.now())
    return true
}

/// The look, once every page of it that has not loaded was looked for in the picture.
func withDrawn(_ look: PageLook, known: DrawnPages, _ source: DrawnSource) async -> PageLook {
    var look = look
    look.drawn = !look.unloaded.isEmpty
    for webArea in look.unloaded where look.drawn {
        look.drawn = await isDrawn(webArea, addresses: look.read.urls, known: known, source)
    }
    return look
}

// MARK: - the live window

private let drawnPages = DrawnPages()

/// A picture and how many of its pixels are one point.
struct ScaledPicture: @unchecked Sendable {
    var image: CGImage
    var scale: CGFloat
}

private let pictureReader = PictureReader<ScaledPicture> { textOfPicture($0.image, scale: $0.scale) }

/// Prepares the reader while a browser is in use, so that it is ready when a page hangs.
func warmPictureReader() {
    pictureReader.warm {
        let context = CGContext(
            data: nil, width: 200, height: 64, bitsPerComponent: 8, bytesPerRow: 0,
            space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue
        )
        if let context {
            // With a word in it: an empty picture has nothing to prepare the reader for.
            context.setFillColor(CGColor(gray: 1, alpha: 1))
            context.fill(CGRect(x: 0, y: 0, width: 200, height: 64))
            context.textPosition = CGPoint(x: 10, y: 20)
            let font = CTFontCreateUIFontForLanguage(.system, 28, nil)
            let word = NSAttributedString(string: "tentacle", attributes: [.init(kCTFontAttributeName as String): font as Any])
            CTLineDraw(CTLineCreateWithAttributedString(word), context)
        }
        return context?.makeImage().map { ScaledPicture(image: $0, scale: 1) }
    }
}

extension DrawnSource {
    static func live(_ window: SCWindow) -> DrawnSource {
        let visible = { (webArea: AXUIElement) -> CGRect? in
            guard let part = frameOf(webArea)?.intersection(window.frame),
                  !part.isNull, part.width >= 1, part.height >= 1
            else { return nil }
            return part
        }
        return DrawnSource(
            address: { urlAttribute($0, kAXURLAttribute) },
            picture: { webArea in
                guard let part = visible(webArea) else { return nil }
                let scale = backingScale()
                let configuration = SCStreamConfiguration()
                configuration.width = Int(window.frame.width * scale)
                configuration.height = Int(window.frame.height * scale)
                configuration.showsCursor = false
                let pixels = CGRect(
                    x: (part.minX - window.frame.minX) * scale, y: (part.minY - window.frame.minY) * scale,
                    width: part.width * scale, height: part.height * scale
                )
                guard
                    let image = try? await SCScreenshotManager.captureImage(
                        contentFilter: SCContentFilter(desktopIndependentWindow: window),
                        configuration: configuration
                    ),
                    let picture = image.cropping(to: pixels)
                else { return nil }
                return await pictureReader.text(
                    of: ScaledPicture(image: picture, scale: scale), within: DRAWN_READ_SECONDS
                )
            },
            page: { webArea in
                guard let part = visible(webArea) else { return nil }
                let deadline = Date().addingTimeInterval(DRAWN_SECONDS)
                return textOfPage(webArea, in: part, expired: { Date() > deadline })
            },
            now: { ProcessInfo.processInfo.systemUptime }
        )
    }

    /// `withDrawn` on the live window.
    static func look(_ look: PageLook, in window: SCWindow) async -> PageLook {
        await withDrawn(look, known: drawnPages, .live(window))
    }
}
