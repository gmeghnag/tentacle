import CoreGraphics
import Foundation
import XCTest

@testable import tentacle_desktop

/// Typed text is cut into events (docs/feat/desktop-whole-pc.md, «Typed text lost»).
/// Measured: an event whose first unit is a control character is read as that key and
/// the rest of it is thrown away, and in a web form that key is Return. So no event
/// begins with one, no surrogate pair is split, and a leading run is left out and said.
final class TypedTextTests: XCTestCase {
    private final class Box {
        var now: TimeInterval = 0
        var downs: [[UInt16]] = []
        var ups: [[UInt16]] = []
        var stopAfter = Int.max
    }

    private func latch(_ box: Box) -> ActionLatch {
        let latch = ActionLatch(clock: { box.now })
        _ = latch.arm(
            ArmedToken(
                token: "a", window: "42", app: "TextEdit", title: "", session: "s",
                kind: "once", expiresAt: 100
            ),
            controls: ControlFacts(hotkey: true, inputTap: true)
        )
        return latch
    }

    private func units(_ event: CGEvent) -> [UInt16] {
        var buffer = [UInt16](repeating: 0, count: 4096)
        var length = 0
        event.keyboardGetUnicodeString(maxStringLength: buffer.count, actualStringLength: &length, unicodeString: &buffer)
        return Array(buffer[0..<length])
    }

    /// What `postText` posts, stopped after `stopAfter` pairs.
    private func posted(_ text: String, stopAfter: Int = .max) -> (Box, TypedText?, HelperError?) {
        let box = Box()
        box.stopAfter = stopAfter
        if stopAfter == 0 { box.now = 1000 }
        let poster: EventPoster = { event in
            if event.type == .keyDown { box.downs.append(self.units(event)) } else { box.ups.append(self.units(event)) }
            if event.type == .keyUp, box.ups.count >= box.stopAfter { box.now = 1000 }
        }
        do {
            let typed = try postText(text, latch: latch(box), token: "a", post: poster, pause: {})
            return (box, typed, nil)
        } catch let error as HelperError {
            return (box, nil, error)
        } catch {
            XCTFail("\(error)")
            return (box, nil, nil)
        }
    }

    private static let base = "0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ"

    // Mutation: cut every 20 units as before → events begin with a control character → red.
    func testTheTable() {
        let a20 = String(repeating: "a", count: 20)
        let a19 = String(repeating: "a", count: 19)
        let cases: [(String, Int, [String])] = [
            ("hello", 0, ["hello"]),
            ("\n\nhello", 2, ["hello"]),
            ("\t\r\nhi", 3, ["hi"]),
            ("\n", 1, []),
            ("\n\t\r", 3, []),
            ("", 0, []),
            (a20 + "\nb", 0, [a20 + "\n", "b"]),
            (a20 + String(repeating: "\n", count: 30) + "b", 0, [a20 + String(repeating: "\n", count: 30), "b"]),
            (a19 + "😀b", 0, [a19 + "😀", "b"]),
            (a20 + "\r\nb", 0, [a20 + "\r\n", "b"]),
            (a20 + "\t", 0, [a20 + "\t"]),
            ("x" + a19 + "y", 0, ["x" + a19, "y"]),
        ]
        for (text, leftOut, events) in cases {
            let (box, typed, error) = posted(text)
            XCTAssertNil(error)
            XCTAssertEqual(box.downs.map { String(decoding: $0, as: UTF16.self) }, events, text.debugDescription)
            XCTAssertEqual(typed?.leftOut, leftOut, text.debugDescription)
            XCTAssertEqual(typed?.typed, text.utf16.count, text.debugDescription)
        }
    }

    /// The review's texts: each insert at every index of the 62 letters, alone, and three in a row.
    static var texts: [String] {
        let inserts = [
            "\n", "\r", "\r\n", "\n\n", "\t", "\u{F700}", "\u{F728}", "😀", "👨‍👩‍👧", "🇮🇹",
            "e\u{301}", "\u{301}",
        ]
        var all: [String] = []
        for insert in inserts {
            for index in 0...base.count {
                let at = base.index(base.startIndex, offsetBy: index)
                all.append(String(base[..<at]) + insert + String(base[at...]))
            }
            all.append(insert)
            all.append(insert + insert + insert)
        }
        return all
    }

    private func isControl(_ unit: UInt16) -> Bool {
        unit < 0x20 || unit == 0x7F || (0xF700...0xF7FF).contains(unit)
    }

    private func isFunctionKey(_ unit: UInt16) -> Bool { (0xF700...0xF7FF).contains(unit) }

    /// `textEvents`'s leading rule, written out again so the property test does
    /// not take the code under test as its own oracle.
    private func leadingLeftOut(_ units: [UInt16]) -> Int {
        var leadEnd = 0
        while leadEnd < units.count, isControl(units[leadEnd]) { leadEnd += 1 }
        var leftOut = leadEnd
        while leftOut > 0, isFunctionKey(units[leftOut - 1]) { leftOut -= 1 }
        return leftOut
    }

    // Mutation: no `requireArmed` before a pair → stops go wrong → red. Mutation: cuts that
    // overlap by one unit → texts lose or double units → red.
    func testEveryTextEveryStop() {
        let texts = Self.texts
        XCTAssertEqual(texts.count, 780)
        var badStart = 0, split = 0, wrong = 0
        for text in texts {
            let all = Array(text.utf16)
            let lead = leadingLeftOut(all)
            let (box, typed, error) = posted(text)
            XCTAssertNil(error)
            XCTAssertEqual(box.downs, box.ups)
            if Array(all.prefix(lead)) + box.downs.flatMap({ $0 }) != all { wrong += 1 }
            XCTAssertEqual(typed?.leftOut, lead)
            for event in box.downs {
                if let first = event.first, isControl(first) {
                    // A function-key unit at the start is allowed only ALONE.
                    if !(isFunctionKey(first) && event.count == 1) { badStart += 1 }
                }
                if let last = event.last, UTF16.isLeadSurrogate(last) { split += 1 }
                XCTAssertFalse(event.isEmpty)
            }
            let pairs = box.downs.count
            for k in 0..<pairs {
                let (cut, done, stopped) = posted(text, stopAfter: k)
                XCTAssertNil(done, "a stop after \(k) of \(pairs) pairs must throw")
                XCTAssertEqual(stopped?.code, FailureCode.stopped)
                XCTAssertEqual(cut.downs, Array(box.downs.prefix(k)))
                XCTAssertEqual(stopped?.typed, lead + box.downs.prefix(k).reduce(0) { $0 + $1.count })
            }
        }
        XCTAssertEqual([badStart, split, wrong], [0, 0, 0])
    }

    /// macOS reads an event that begins with U+F700–U+F7FF as that function key and
/// throws the rest away (U+F728 is Delete). They are characters, not newlines: at
/// the start each gets an event of its own, so nothing after it is lost. A run of
/// them followed by a control has no safe event to carry the control, so the
/// whole leading run is left out, and said.
func testFunctionKeyUnitsNeverBeginAnEvent() {
    let cases: [(String, Int, [String])] = [
        ("\u{F700}hello", 0, ["\u{F700}", "hello"]),
        ("\u{F700}\u{F701}hello", 0, ["\u{F700}", "\u{F701}", "hello"]),
        ("\n\u{F700}hello", 1, ["\u{F700}", "hello"]),
        ("\u{F700}\nhello", 2, ["hello"]),
        ("\u{F700}\n\u{F701}hello", 2, ["\u{F701}", "hello"]),
        ("\u{F700}\u{F701}\nhello", 3, ["hello"]),
        ("a\u{F700}b", 0, ["a\u{F700}b"]),
        ("\u{F700}", 0, ["\u{F700}"]),
        ("\u{F728}x", 0, ["\u{F728}", "x"]),
    ]
    for (text, leftOut, events) in cases {
        let (box, typed, error) = posted(text)
        XCTAssertNil(error)
        XCTAssertEqual(box.downs.map { String(decoding: $0, as: UTF16.self) }, events, text.debugDescription)
        XCTAssertEqual(typed?.leftOut, leftOut, text.debugDescription)
        XCTAssertEqual(typed?.typed, text.utf16.count, text.debugDescription)
    }
    for unit in 0xF700...0xF7FF {
        let first = String(decoding: [UInt16(unit)], as: UTF16.self)
        let (box, typed, error) = posted(first + "x")
        XCTAssertNil(error)
        XCTAssertEqual(typed?.leftOut, 0)
        XCTAssertEqual(box.downs.first, [UInt16(unit)])
        for event in box.downs {
            guard let first = event.first, isControlUnit(first) else { continue }
            // The only event allowed to begin with one is that unit ALONE.
            XCTAssertTrue(isFunctionKeyUnit(first))
            XCTAssertEqual(event, [first])
        }
    }
}

func testTheUnitTables() {
    for unit in [0x00, 0x1F, 0x7F] as [UInt16] {
        XCTAssertTrue(isLeftOutUnit(unit))
        XCTAssertTrue(isControlUnit(unit))
    }
    for unit in [0x20, 0x7E, 0x80] as [UInt16] {
        XCTAssertFalse(isLeftOutUnit(unit))
        XCTAssertFalse(isControlUnit(unit))
    }
    for unit in [0xF700, 0xF728, 0xF7FF] as [UInt16] {
        XCTAssertFalse(isLeftOutUnit(unit))
        XCTAssertTrue(isControlUnit(unit))
    }
    XCTAssertFalse(isControlUnit(0xF6FF))
    XCTAssertFalse(isControlUnit(0xF800))
}

private struct LeadingCase: Decodable {
    let text: String
    let leftOut: Int
}

/// The SAME file the TypeScript test reads: the two sides cannot drift.
func testTheSameLeadingTableAsTheTypeScript() throws {
    let url = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
        .appendingPathComponent("../../../../packages/tools/test/fixtures/desktop-leading-controls.json")
    let cases = try JSONDecoder().decode([LeadingCase].self, from: Data(contentsOf: url))
    XCTAssertFalse(cases.isEmpty)
    for c in cases {
        XCTAssertEqual(textEvents(c.text).leftOut, c.leftOut, c.text.debugDescription)
    }
}

/// A text cut short says on the wire how many of its units went in; any other refusal does not.
    func testTheStopSaysHowMuchWentIn() throws {
        var stopped = HelperError(code: "paused", message: "m")
        stopped.typed = 23
        XCTAssertEqual(
            try encodeReply(.refused(id: 1, stopped)),
            #"{"error":{"code":"paused","message":"m","typed":23},"id":1,"ok":false}"#
        )
        XCTAssertEqual(
            try encodeReply(.refused(id: 1, HelperError(code: "paused", message: "m"))),
            #"{"error":{"code":"paused","message":"m"},"id":1,"ok":false}"#
        )
    }
}
