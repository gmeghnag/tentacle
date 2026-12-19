import ApplicationServices
import CoreGraphics
import Foundation
import ScreenCaptureKit
import Vision

/// Is a page that has not finished loading the one the window DRAWS
/// (feat/never-capture-origins, round 10)? Its address is there at once, but until its
/// first draw the window keeps the picture of the page before it, for as long as that
/// takes (measured in Safari: 20 s and more, with no limit). And a page may never finish
/// (one image nobody answers), long after it was drawn. No accessibility attribute tells
/// the two apart, so the picture is asked: is the text in it the text of this page?
///
/// Positive proof only, and the right way round: what can be READ in the picture has to
/// be on the page the browser names. A picture with no text proves nothing. The text is
/// read on this Mac and compared here: none of it is returned, logged or kept.

/// The share of the picture's words the page must have: the rest is text in images, and
/// what was misread.
let DRAWN_SHARE = 0.8
/// Fewer different words found, or fewer letters in them, prove nothing.
let DRAWN_WORDS = 2
let DRAWN_LETTERS = 12

/// The words worth comparing: four letters or digits at least, with no case and no accents.
/// Every time each is there.
func comparableWords(_ texts: [String]) -> [String] {
    var words: [String] = []
    for text in texts {
        let plain = text.folding(options: [.caseInsensitive, .diacriticInsensitive, .widthInsensitive], locale: nil)
        for run in plain.split(whereSeparator: { !$0.isLetter && !$0.isNumber }) where run.count >= 4 {
            words.append(String(run))
        }
    }
    return words
}

/// The same word, but for one letter in five misread (measured: a serif «r» comes as «T»)?
private func isMisread(_ seen: String, of word: String) -> Bool {
    guard seen.count >= 5, seen.count == word.count else { return false }
    return zip(seen, word).filter { $0 != $1 }.count <= seen.count / 5
}

/// PURE. Is the text read in the picture the text of this page?
func pictureIsOfPage(picture: [String], page: [String]) -> Bool {
    let known = Set(comparableWords(page))
    let seen = comparableWords(picture)
    let found = seen.filter { word in known.contains(word) || known.contains { isMisread(word, of: $0) } }
    let each = Set(found)
    guard each.count >= DRAWN_WORDS, each.reduce(0, { $0 + $1.count }) >= DRAWN_LETTERS else { return false }
    return Double(found.count) >= DRAWN_SHARE * Double(seen.count)
}

/// The height of a strip of the picture, and how much of the next it has too.
let DRAWN_STRIP_PIXELS = 240
let DRAWN_EDGE_PIXELS = 80

/// How many of a page's elements are read for its text, and for how long.
let DRAWN_ELEMENTS = 2500
let DRAWN_SECONDS = 0.6

/// The text of the page inside `visible`, parts of it when a bound is met (then less of
/// the picture is known: the safe side). A password's text is never read.
private func textOfPage(_ webArea: AXUIElement, in visible: CGRect) -> [String] {
    let deadline = Date().addingTimeInterval(DRAWN_SECONDS)
    let reads = AXReads()
    var texts: [String] = []
    var stack = [webArea]
    var looked = 0
    while let element = stack.popLast(), looked < DRAWN_ELEMENTS, Date() < deadline {
        looked += 1
        if let frame = frameOf(element, reads), frame.width > 0, frame.height > 0,
           !frame.intersects(visible)
        { continue }
        if !isPasswordElement(element) {
            for attribute in [kAXTitleAttribute, kAXDescriptionAttribute, kAXValueAttribute] {
                if let text = stringAttribute(element, attribute, reads), !text.isEmpty { texts.append(text) }
            }
        }
        stack.append(contentsOf: children(element, reads).reversed())
    }
    return texts
}

/// The text that can be read in the picture. The fast reader (measured: 40 to 70 ms): the
/// accurate one takes 25 to 50 s the first time a program uses it. It knows the Latin
/// alphabet only, so a page in another script is not proved, and waits until it has loaded.
/// Read in strips, one over the edge of the next: in a tall picture it passes over most of the
/// ordinary text (measured: 20 words of 156).
func textOfPicture(_ image: CGImage) -> [String] {
    var texts: [String] = []
    for top in stride(from: 0, to: image.height, by: DRAWN_STRIP_PIXELS) {
        let strip = CGRect(x: 0, y: top, width: image.width, height: DRAWN_STRIP_PIXELS + DRAWN_EDGE_PIXELS)
        guard let part = image.cropping(to: strip) else { return [] }
        let request = VNRecognizeTextRequest()
        request.recognitionLevel = .fast
        request.usesLanguageCorrection = false
        guard (try? VNImageRequestHandler(cgImage: part).perform([request])) != nil else { return [] }
        // A line the strip cuts in two is misread: the next strip, or the one before, has it.
        let edge = 2 / CGFloat(part.height)
        let whole = (request.results ?? []).filter {
            ($0.boundingBox.maxY < 1 - edge || top == 0)
                && ($0.boundingBox.minY > edge || top + part.height >= image.height)
        }
        texts += whole.compactMap { $0.topCandidates(1).first?.string }
    }
    return texts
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

let drawnPages = DrawnPages()

/// Does `window` draw this page, which has not finished loading? `addresses`: those the
/// look gave; a page that has gone elsewhere since is not one of them.
func isDrawn(_ webArea: AXUIElement, addresses: [String], in window: SCWindow) async -> Bool {
    guard let address = urlAttribute(webArea, kAXURLAttribute), addresses.contains(address)
    else { return false }
    if drawnPages.has(webArea, address, at: ProcessInfo.processInfo.systemUptime) { return true }
    guard let frame = frameOf(webArea) else { return false }
    let visible = frame.intersection(window.frame)
    guard !visible.isNull, visible.width >= 1, visible.height >= 1 else { return false }
    let scale = backingScale()
    let configuration = SCStreamConfiguration()
    configuration.width = Int(window.frame.width * scale)
    configuration.height = Int(window.frame.height * scale)
    configuration.showsCursor = false
    let part = CGRect(
        x: (visible.minX - window.frame.minX) * scale, y: (visible.minY - window.frame.minY) * scale,
        width: visible.width * scale, height: visible.height * scale
    )
    guard
        let image = try? await SCScreenshotManager.captureImage(
            contentFilter: SCContentFilter(desktopIndependentWindow: window), configuration: configuration
        ),
        let picture = image.cropping(to: part)
    else { return false }
    // The page's text is read after the picture was taken: what is drawn only goes forward.
    guard
        pictureIsOfPage(picture: textOfPicture(picture), page: textOfPage(webArea, in: visible)),
        urlAttribute(webArea, kAXURLAttribute) == address
    else { return false }
    drawnPages.add(webArea, address, at: ProcessInfo.processInfo.systemUptime)
    return true
}
