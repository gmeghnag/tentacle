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

    private func inkCount(_ cells: [IconCell]) -> Int { cells.filter { $0 == .ink }.count }
    private func ring(_ fraction: Double, orbit: Int? = nil) -> IconFrame {
        IconFrame(ringFraction: fraction, showRing: true, orbitIndex: orbit, struck: false)
    }
    private let struckFrame = IconFrame(ringFraction: 0, showRing: false, orbitIndex: nil, struck: true)

    private func mascotOrigin(_ size: Int, ring: Bool) -> (origin: Int, scale: Int) {
        let s = mascotScale(px: size, ring: ring)
        return ((size - 9 * s) / 2, s)
    }

    // The mascot cells carry their class; the eyes are FILLED (never holes).
    func testMascotClassesAndFilledEyes() {
        for size in iconSizes {
            for ringOn in [false, true] {
                let frame = ringOn ? ring(0) : IconFrame.idle
                let cells = iconCells(frame, px: size)
                XCTAssertEqual(cells.count, size * size)
                let (origin, s) = mascotOrigin(size, ring: ringOn)
                for (row, line) in mascotClasses.enumerated() {
                    for (col, ch) in line.enumerated() {
                        let cell = cells[(origin + row * s) * size + origin + col * s]
                        let want: IconCell = switch ch {
                        case "K": .outline
                        case "S": .shade
                        case "F": .fill
                        case "B": .blush
                        case "E": .eyes
                        default: .empty
                        }
                        XCTAssertEqual(cell, want, "px \(size) ring \(ringOn) cell \(col),\(row)")
                    }
                }
            }
        }
    }

    // H2: idle fills the icon; with the ring it is as large as fits inside it.
    func testMascotIsBigIdleAndFitsInsideTheRing() {
        XCTAssertEqual(mascotScale(px: 20), 2)
        XCTAssertEqual(mascotScale(px: 40), 4)
        XCTAssertGreaterThanOrEqual(mascotScale(px: 40, ring: true), 3)
        for size in iconSizes {
            let idleSide = 9 * mascotScale(px: size)
            XCTAssertGreaterThan(Double(idleSide), 0.55 * Double(size), "px \(size)")
            // No mascot cell lies on a ring cell: the ring never overwrites the mascot.
            let withRing = iconCells(ring(1), px: size)
            let (origin, s) = mascotOrigin(size, ring: true)
            var ringPixelsOverMascot = 0
            for (row, line) in mascotClasses.enumerated() {
                for (col, ch) in line.enumerated() where ch != "." {
                    for dy in 0..<s {
                        for dx in 0..<s where withRing[(origin + row * s + dy) * size + origin + col * s + dx] == .ink {
                            ringPixelsOverMascot += 1
                        }
                    }
                }
            }
            XCTAssertEqual(ringPixelsOverMascot, 0, "px \(size)")
        }
    }

    func testPixelsAreCrispAndSquare() {
        let frames = [IconFrame.idle, ring(0.6, orbit: 3), struckFrame]
        for size in iconSizes {
            for f in frames {
                for appearance in IconAppearance.allCases {
                    let rgba = iconRGBA(f, px: size, appearance: appearance)
                    XCTAssertEqual(rgba.count, size * size * 4)
                    XCTAssertTrue(stride(from: 3, to: rgba.count, by: 4).allSatisfy { rgba[$0] == 0 || rgba[$0] == 255 })
                }
            }
        }
    }

    // Mutation: ring direction flipped / fills the wrong arc → not monotonic or
    // the 12 o'clock start is wrong.
    func testRingShrinksMonotonicallyAndStartsAtTwelve() {
        for size in iconSizes {
            var last = Int.max
            for step in stride(from: 10, through: 0, by: -1) {
                let count = inkCount(iconCells(ring(Double(step) / 10), px: size))
                XCTAssertLessThanOrEqual(count, last, "px \(size) step \(step)")
                last = count
            }
            XCTAssertEqual(inkCount(iconCells(ring(0), px: size)), 0)
            XCTAssertGreaterThan(inkCount(iconCells(ring(1), px: size)), 0)
            let quarter = iconCells(ring(0.25), px: size)
            for y in 0..<size {
                for x in 0..<size where quarter[y * size + x] == .ink {
                    XCTAssertTrue(x >= size / 2 && y < size / 2, "px \(size) ring pixel \(x),\(y)")
                }
            }
        }
    }

    // H1: the orbit dot is VISIBLE — an orbiting frame differs from the same frame
    // without orbit (reduce motion), at every size and position, also inside the
    // drawn arc (0.4 / orbit 3 was identical before the fix).
    // Mutation: draw no dot → red.
    func testOrbitDotIsVisibleAndNeverOverwritesTheMascot() {
        for size in iconSizes {
            for fraction in [0.0, 0.4, 1.0] {
                let still = iconCells(ring(fraction), px: size)
                let mascotOnly = iconCells(ring(0), px: size)
                for index in 0..<8 {
                    let moving = iconCells(ring(fraction, orbit: index), px: size)
                    XCTAssertNotEqual(moving, still, "px \(size) fraction \(fraction) orbit \(index)")
                    let dot = orbitDotSize(px: size)
                    XCTAssertGreaterThanOrEqual(inkCount(moving) - inkCount(mascotOnly), dot * dot / 2 , "dot whole in the image")
                    for i in 0..<(size * size) where mascotOnly[i] != .empty && mascotOnly[i] != .ink {
                        XCTAssertEqual(moving[i], mascotOnly[i], "px \(size) orbit \(index) overwrote the mascot")
                    }
                }
            }
        }
    }

    // The dot moves: two orbit positions are different pictures.
    func testOrbitPositionsDiffer() {
        for size in iconSizes {
            var seen = Set<[IconCell]>()
            for index in 0..<8 { seen.insert(iconCells(ring(0.4, orbit: index), px: size)) }
            XCTAssertEqual(seen.count, 8, "px \(size)")
        }
    }

    func testStrikeOnlyWhenStruck() {
        for size in iconSizes {
            let idle = iconCells(.idle, px: size)
            let struck = iconCells(struckFrame, px: size)
            XCTAssertNotEqual(idle, struck)
            XCTAssertGreaterThan(inkCount(struck), 0)
            XCTAssertEqual(inkCount(idle), 0)
            XCTAssertEqual(idle, iconCells(IconFrame(ringFraction: 0, showRing: false, orbitIndex: nil, struck: false), px: size))
        }
    }

    // MARK: colour (H3)

    private func pixel(_ rgba: [UInt8], _ size: Int, _ x: Int, _ y: Int) -> (Int, Int, Int, Int) {
        let i = (y * size + x) * 4
        return (Int(rgba[i]), Int(rgba[i + 1]), Int(rgba[i + 2]), Int(rgba[i + 3]))
    }

    private func saturation(_ c: (Int, Int, Int, Int)) -> Int { max(c.0, c.1, c.2) - min(c.0, c.1, c.2) }

    // Active = the logo's cyan, eyes FILLED with E #083A47, fill F #5FE0F2.
    func testActiveIsFullCyanWithFilledEyes() {
        for size in iconSizes {
            for appearance in IconAppearance.allCases {
                let rgba = iconRGBA(ring(1), px: size, appearance: appearance)
                let (origin, s) = mascotOrigin(size, ring: true)
                let eye = pixel(rgba, size, origin + 2 * s, origin + 3 * s)
                XCTAssertEqual(eye.0, 0x08); XCTAssertEqual(eye.1, 0x3A); XCTAssertEqual(eye.2, 0x47); XCTAssertEqual(eye.3, 255)
                let fill = pixel(rgba, size, origin + 4 * s, origin + 3 * s)
                XCTAssertEqual(fill.0, 0x5F); XCTAssertEqual(fill.1, 0xE0); XCTAssertEqual(fill.2, 0xF2)
                let outline = pixel(rgba, size, origin + 2 * s, origin)
                XCTAssertEqual(outline.0, 0x0E); XCTAssertEqual(outline.1, 0x8A); XCTAssertEqual(outline.2, 0xA8)
            }
        }
    }

    // Idle = the same mascot desaturated and faded toward the bar: filled eyes
    // (not holes), clearly less saturated than active. Mutation: idle uses the
    // full palette → red.
    func testIdleIsDesaturatedButKeepsFilledEyes() {
        for size in iconSizes {
            for appearance in IconAppearance.allCases {
                let idle = iconRGBA(.idle, px: size, appearance: appearance)
                let active = iconRGBA(ring(1), px: size, appearance: appearance)
                let (io, istep) = mascotOrigin(size, ring: false)
                let (ao, astep) = mascotOrigin(size, ring: true)
                for (col, row) in [(2, 3), (4, 3), (2, 0), (1, 5)] {
                    let i = pixel(idle, size, io + col * istep, io + row * istep)
                    let a = pixel(active, size, ao + col * astep, ao + row * astep)
                    XCTAssertEqual(i.3, 255, "idle cell \(col),\(row) is filled")
                    XCTAssertLessThan(saturation(i), saturation(a) / 2, "px \(size) \(appearance) cell \(col),\(row)")
                }
                // The idle eye is still distinguishable from the idle fill (luminance).
                let eye = pixel(idle, size, io + 2 * istep, io + 3 * istep)
                let fill = pixel(idle, size, io + 4 * istep, io + 3 * istep)
                XCTAssertGreaterThan(abs(eye.0 + eye.1 + eye.2 - fill.0 - fill.1 - fill.2), 60)
            }
        }
    }

    // Ring / dot / strike ink: K #0E8AA8 on a light bar, F #5FE0F2 on a dark bar.
    func testRingDotAndStrikeInkFollowTheBar() {
        let frames = [ring(1), ring(0, orbit: 2), struckFrame]
        for size in iconSizes {
            for f in frames {
                for (appearance, want) in [(IconAppearance.light, (0x0E, 0x8A, 0xA8)), (.dark, (0x5F, 0xE0, 0xF2))] {
                    let cells = iconCells(f, px: size)
                    let rgba = iconRGBA(f, px: size, appearance: appearance)
                    var ink = 0
                    for (i, c) in cells.enumerated() where c == .ink {
                        ink += 1
                        XCTAssertTrue(Int(rgba[i * 4]) == want.0 && Int(rgba[i * 4 + 1]) == want.1 && Int(rgba[i * 4 + 2]) == want.2)
                    }
                    XCTAssertGreaterThan(ink, 0)
                }
            }
        }
    }

    // A golden of the 40 px idle frame: the mascot at scale 4 (36 px) at offset 2.
    func testIdle40Golden() {
        let cells = iconCells(.idle, px: 40)
        XCTAssertEqual(mascotScale(px: 40), 4)
        let filled = mascotClasses.joined().filter { $0 != "." }.count
        XCTAssertEqual(cells.filter { $0 != .empty }.count, filled * 16)
        XCTAssertEqual(cells[2 * 40 + 2 + 2 * 4], .outline)
        XCTAssertEqual(cells[(2 + 3 * 4) * 40 + 2 + 2 * 4], .eyes)
    }
}
