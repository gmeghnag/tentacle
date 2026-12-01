import Foundation

/// The menu-bar icon («anello del tempo»), PURE: no AppKit, no clock of its own.
/// `iconFrame` says WHAT to show; `iconPixels` rasterises it to an alpha mask;
/// `StatusItem.swift` only wraps the pixels in an NSImage.
///
/// State never rides on hue (the owner is colour-blind): the ring, the orbit and
/// the strike are shapes, and the image is a template.
struct IconFrame: Equatable {
    /// 0…1 of the lease still left (the ring EMPTIES as it runs out).
    var ringFraction: Double
    var showRing: Bool
    /// 0…7 while armed (one position a second), nil when idle / reduce motion.
    var orbitIndex: Int?
    /// Stopped by a person or by expiry in the last 10 s: the mascot struck through.
    var struck: Bool

    static let idle = IconFrame(ringFraction: 0, showRing: false, orbitIndex: nil, struck: false)
}

/// How long the «stopped» strike stays before the icon goes back to idle.
let strikeSeconds: TimeInterval = 10

/// Pure: idle / active (soonest-expiring live token, as `statusView`) / stopped.
func iconFrame(
    _ tokens: [ArmedToken],
    now: TimeInterval,
    stoppedAt: TimeInterval?,
    reduceMotion: Bool
) -> IconFrame {
    let live = tokens.filter { $0.expiresAt > now }
    if let token = live.min(by: { $0.expiresAt < $1.expiresAt }) {
        let span = max(1, token.expiresAt - token.armedAt)
        let raw = (token.expiresAt - now) / span
        let fraction = raw.isFinite ? min(1, max(0, raw)) : 0
        let second = Int(now.rounded(.down))
        let orbit = reduceMotion ? nil : ((second % 8) + 8) % 8
        return IconFrame(ringFraction: fraction, showRing: true, orbitIndex: orbit, struck: false)
    }
    if let stoppedAt, now - stoppedAt >= 0, now - stoppedAt < strikeSeconds {
        return IconFrame(ringFraction: 0, showRing: false, orbitIndex: nil, struck: true)
    }
    return .idle
}

/// The app's 9x9 mascot (`apps/mobile/src/mascot-glyph.ts` `mascotMask`): `X` is a
/// filled cell, `.` empty or an eye hole. Pinned to the TS source by
/// `scripts/test/desktop-mascot-parity.test.ts` — keep the literal's shape.
let mascotRows: [String] = [
    "..XXXXX..",
    ".XXXXXXX.",
    "XXXXXXXXX",
    "XX.XXX.XX",
    "XX.XXX.XX",
    "XXXXXXXXX",
    ".XXXXXXX.",
    "XXXXXXXXX",
    ".XX.X.XX.",
]

/// Pixel sizes the icon is drawn at (1x/2x of 20 pt, plus the Windows tray sizes).
let iconSizes = [16, 20, 24, 32, 40]

/// Integer cell scale: the mascot takes about half the icon, whole pixels only.
func mascotScale(px: Int) -> Int {
    max(1, Int((Double(px) * 0.5 / 9).rounded(.down)))
}

/// A square `px`×`px` alpha mask (row-major, top row first), 0 or 255 only: crisp
/// pixel art, no anti-aliasing.
func iconPixels(_ frame: IconFrame, px: Int) -> [UInt8] {
    var out = [UInt8](repeating: 0, count: px * px)
    func set(_ x: Int, _ y: Int, _ value: UInt8) {
        if x >= 0, y >= 0, x < px, y < px { out[y * px + x] = value }
    }
    let scale = mascotScale(px: px)
    let side = 9 * scale
    let originX = (px - side) / 2
    let originY = (px - side) / 2
    for (row, line) in mascotRows.enumerated() {
        for (col, ch) in line.enumerated() where ch == "X" {
            for dy in 0..<scale {
                for dx in 0..<scale {
                    set(originX + col * scale + dx, originY + row * scale + dy, 255)
                }
            }
        }
    }
    let center = Double(px) / 2
    let radius = 0.46 * Double(px)
    let thickness = px >= 32 ? 2.0 : 1.0
    if frame.showRing {
        for y in 0..<px {
            for x in 0..<px {
                let dx = Double(x) + 0.5 - center
                let dy = Double(y) + 0.5 - center
                let distance = (dx * dx + dy * dy).squareRoot()
                guard distance >= radius - thickness / 2, distance < radius + thickness / 2 else {
                    continue
                }
                // Clockwise turn from 12 o'clock, 0…1.
                var turn = atan2(dx, -dy) / (2 * Double.pi)
                if turn < 0 { turn += 1 }
                if turn < frame.ringFraction { set(x, y, 255) }
            }
        }
    }
    if let index = frame.orbitIndex {
        let angle = Double(((index % 8) + 8) % 8) * Double.pi / 4
        let cx = Int((center + radius * sin(angle)).rounded())
        let cy = Int((center - radius * cos(angle)).rounded())
        for dy in -1...0 {
            for dx in -1...0 { set(cx + dx, cy + dy, 255) }
        }
    }
    if frame.struck {
        // Bottom-left to top-right, 2 px thick; the line is bordered by a 1 px gap
        // so it reads over the filled mascot (alpha only, no second colour).
        var line = Set<Int>()
        for i in 0..<side {
            let x = originX + i
            let y = originY + side - 1 - i
            for cell in [(x, y), (x + 1, y)] where cell.0 >= 0 && cell.1 >= 0 && cell.0 < px && cell.1 < px {
                line.insert(cell.1 * px + cell.0)
            }
        }
        var halo = Set<Int>()
        for index in line {
            let x = index % px
            let y = index / px
            for dy in -1...1 {
                for dx in -1...1 where x + dx >= 0 && y + dy >= 0 && x + dx < px && y + dy < px {
                    halo.insert((y + dy) * px + x + dx)
                }
            }
        }
        for index in halo.subtracting(line) { out[index] = 0 }
        for index in line { out[index] = 255 }
    }
    return out
}
