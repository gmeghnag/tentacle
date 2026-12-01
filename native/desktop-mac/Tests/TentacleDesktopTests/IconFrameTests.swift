import XCTest

@testable import tentacle_desktop

/// The menu-bar icon (feat/desktop-indicator-icon): the pure frame and the
/// rasteriser. Each test names the mutation it catches.
final class IconFrameTests: XCTestCase {
    private func token(
        _ name: String = "a",
        armedAt: TimeInterval = 0,
        expiresAt: TimeInterval
    ) -> ArmedToken {
        ArmedToken(token: name, window: "1", expiresAt: expiresAt, armedAt: armedAt)
    }

    private func frame(
        _ tokens: [ArmedToken],
        now: TimeInterval,
        stoppedAt: TimeInterval? = nil,
        reduceMotion: Bool = false
    ) -> IconFrame {
        iconFrame(tokens, now: now, stoppedAt: stoppedAt, reduceMotion: reduceMotion)
    }

    func testIdleIsTheMascotAlone() {
        XCTAssertEqual(frame([], now: 5), .idle)
        XCTAssertFalse(frame([], now: 5).showRing)
        XCTAssertNil(frame([], now: 5).orbitIndex)
        XCTAssertFalse(frame([], now: 5).struck)
    }

    // Mutation: ring direction flipped / wrong denominator → one of these is red.
    func testRingFractionIsRemainingOverSpan() {
        let t = token(armedAt: 0, expiresAt: 100)
        XCTAssertEqual(frame([t], now: 0).ringFraction, 1, accuracy: 1e-9)
        XCTAssertEqual(frame([t], now: 25).ringFraction, 0.75, accuracy: 1e-9)
        XCTAssertEqual(frame([t], now: 50).ringFraction, 0.5, accuracy: 1e-9)
        XCTAssertEqual(frame([t], now: 75).ringFraction, 0.25, accuracy: 1e-9)
        XCTAssertTrue(frame([t], now: 50).showRing)
    }

    // Mutation: drop the clamp → a re-arm race (now < armedAt) gives 1.2, a
    // degenerate span divides by ~0.
    func testRingFractionIsClamped() {
        let t = token(armedAt: 10, expiresAt: 110)
        XCTAssertEqual(frame([t], now: 0).ringFraction, 1)
        let degenerate = token(armedAt: 50, expiresAt: 50.2)
        let f = frame([degenerate], now: 50).ringFraction
        XCTAssertTrue(f >= 0 && f <= 1 && f.isFinite)
        let inverted = token(armedAt: 90, expiresAt: 80)
        XCTAssertEqual(frame([inverted], now: 70).ringFraction, 1)
    }

    func testOrbitIsNowModEight() {
        let t = token(expiresAt: 1000)
        XCTAssertEqual(frame([t], now: 3.4).orbitIndex, 3)
        XCTAssertEqual(frame([t], now: 8.9).orbitIndex, 0)
        XCTAssertEqual(frame([t], now: 15).orbitIndex, 7)
    }

    // Mutation: reduce motion ignored → the orbit survives, red.
    func testReduceMotionDropsOrbitButNotRing() {
        let t = token(armedAt: 0, expiresAt: 100)
        let f = frame([t], now: 50, reduceMotion: true)
        XCTAssertNil(f.orbitIndex)
        XCTAssertTrue(f.showRing)
        XCTAssertEqual(f.ringFraction, 0.5, accuracy: 1e-9)
    }

    func testStoppedStrikesForTenSecondsThenIdle() {
        XCTAssertTrue(frame([], now: 100, stoppedAt: 100).struck)
        XCTAssertTrue(frame([], now: 109.9, stoppedAt: 100).struck)
        XCTAssertFalse(frame([], now: 110, stoppedAt: 100).struck)
        XCTAssertEqual(frame([], now: 110, stoppedAt: 100), .idle)
        XCTAssertFalse(frame([], now: 100, stoppedAt: 100).showRing)
    }

    func testLiveTokenBeatsStrike() {
        let f = frame([token(expiresAt: 500)], now: 101, stoppedAt: 100)
        XCTAssertFalse(f.struck)
        XCTAssertTrue(f.showRing)
    }

    func testSoonestTokenWins() {
        let far = token("far", armedAt: 0, expiresAt: 1000)
        let near = token("near", armedAt: 0, expiresAt: 100)
        XCTAssertEqual(frame([far, near], now: 50).ringFraction, 0.5, accuracy: 1e-9)
    }

    func testExpiredTokenIsNotLive() {
        XCTAssertEqual(frame([token(expiresAt: 10)], now: 20), .idle)
    }

    // MARK: rasteriser

    private func on(_ px: [UInt8]) -> Int { px.filter { $0 != 0 }.count }

    func testMascotCellsSetAndEyesClear() {
        for size in iconSizes {
            let pixels = iconPixels(.idle, px: size)
            XCTAssertEqual(pixels.count, size * size)
            let s = mascotScale(px: size)
            let origin = (size - 9 * s) / 2
            for (row, line) in mascotRows.enumerated() {
                for (col, ch) in line.enumerated() {
                    let x = origin + col * s
                    let y = origin + row * s
                    let value = pixels[y * size + x]
                    XCTAssertEqual(value != 0, ch == "X", "px \(size) cell \(col),\(row)")
                }
            }
        }
    }

    func testPixelsAreCrispAndSquare() {
        let frames = [
            IconFrame.idle,
            IconFrame(ringFraction: 0.6, showRing: true, orbitIndex: 3, struck: false),
            IconFrame(ringFraction: 0, showRing: false, orbitIndex: nil, struck: true),
        ]
        for size in iconSizes {
            for f in frames {
                let pixels = iconPixels(f, px: size)
                XCTAssertEqual(pixels.count, size * size)
                XCTAssertTrue(pixels.allSatisfy { $0 == 0 || $0 == 255 })
            }
        }
    }

    // Mutation: ring direction flipped (fills the wrong arc) → the count is not
    // monotonic or the 12 o'clock start is wrong.
    func testRingShrinksMonotonicallyAndStartsAtTwelve() {
        for size in iconSizes {
            var last = Int.max
            for step in stride(from: 10, through: 0, by: -1) {
                let f = IconFrame(ringFraction: Double(step) / 10, showRing: true, orbitIndex: nil, struck: false)
                let count = on(iconPixels(f, px: size))
                XCTAssertLessThanOrEqual(count, last, "px \(size) step \(step)")
                last = count
            }
            let none = on(iconPixels(IconFrame(ringFraction: 0, showRing: true, orbitIndex: nil, struck: false), px: size))
            XCTAssertEqual(none, on(iconPixels(.idle, px: size)))
            let full = on(iconPixels(IconFrame(ringFraction: 1, showRing: true, orbitIndex: nil, struck: false), px: size))
            XCTAssertGreaterThan(full, none)
            // A quarter shows only the top-right quadrant: the arc runs clockwise from 12.
            let quarter = iconPixels(IconFrame(ringFraction: 0.25, showRing: true, orbitIndex: nil, struck: false), px: size)
            let base = iconPixels(.idle, px: size)
            for y in 0..<size {
                for x in 0..<size where quarter[y * size + x] != 0 && base[y * size + x] == 0 {
                    XCTAssertTrue(x >= size / 2 && y < size / 2, "px \(size) ring pixel \(x),\(y)")
                }
            }
        }
    }

    func testOrbitAddsPixelsOnlyWhenAsked() {
        for size in iconSizes {
            let ring = IconFrame(ringFraction: 0, showRing: true, orbitIndex: nil, struck: false)
            let orbit = IconFrame(ringFraction: 0, showRing: true, orbitIndex: 2, struck: false)
            XCTAssertGreaterThan(on(iconPixels(orbit, px: size)), on(iconPixels(ring, px: size)))
        }
    }

    func testStrikeOnlyWhenStruck() {
        for size in iconSizes {
            let idle = iconPixels(.idle, px: size)
            let struck = iconPixels(IconFrame(ringFraction: 0, showRing: false, orbitIndex: nil, struck: true), px: size)
            XCTAssertNotEqual(idle, struck)
            // The strike is visible: the bottom-left to top-right diagonal is on.
            let s = mascotScale(px: size)
            let origin = (size - 9 * s) / 2
            XCTAssertNotEqual(struck[(origin + 9 * s - 1 - 4 * s) * size + origin + 4 * s], 0)
            // Mutation: strike always drawn → the idle frame would differ from itself.
            XCTAssertEqual(idle, iconPixels(IconFrame(ringFraction: 0, showRing: false, orbitIndex: nil, struck: false), px: size))
        }
    }

    // A golden of the 40 px idle frame: the mascot at 2x (18 px) at offset 11 and
    // nothing else (every filled cell is exactly a 2x2 block).
    func testIdle40Golden() {
        let pixels = iconPixels(.idle, px: 40)
        let filled = mascotRows.joined().filter { $0 == "X" }.count
        XCTAssertEqual(on(pixels), filled * 4)
        for (row, line) in mascotRows.enumerated() {
            for (col, ch) in line.enumerated() {
                for (dx, dy) in [(0, 0), (1, 0), (0, 1), (1, 1)] {
                    let value = pixels[(11 + row * 2 + dy) * 40 + 11 + col * 2 + dx]
                    XCTAssertEqual(value != 0, ch == "X")
                }
            }
        }
    }
}
