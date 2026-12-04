import Foundation

/// The menu-bar icon («anello del tempo»), PURE: no AppKit, no clock of its own.
/// `iconFrame` says WHAT to show; `iconCells` rasterises it to palette classes and
/// `iconRGBA` to colour; `StatusItem.swift` only wraps the pixels in an NSImage.
///
/// The mascot is the app's cyan pixel art (the logo palette). State never rides
/// on hue alone (the owner is colour-blind): the ring, the orbit dot, the strike
/// and the saturation/luminance of the idle mascot carry the meaning.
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

/// The app's 9x9 mascot, the first nine rows of `MASCOT_BITMAP`
/// (`apps/mobile/src/mascot-scenes.ts`): K outline, S shade, F fill, B blush,
/// E eyes (FILLED, never holes: a hole vanishes on a light bar), `.` empty.
/// Pinned to the TS source by `scripts/test/desktop-mascot-parity.test.ts`.
let mascotClasses: [String] = [
    "..KKKKK..",
    ".KSFFFSK.",
    "KSFFFFFSK",
    "KFEFFFEFK",
    "KFEFFFEFK",
    "KBBFSFBBK",
    ".KFFFFFK.",
    "KSSKSKSSK",
    ".KK.K.KK.",
]

/// Pixel sizes the icon is drawn at (1x/2x of 20 pt, plus the Windows tray sizes).
let iconSizes = [16, 20, 24, 32, 40]

/// The bar the icon sits on (NOT the app's appearance: the menu bar follows the
/// wallpaper). `light` = a light bar, dark ink.
enum IconAppearance: CaseIterable { case light, dark }

/// One raster cell: a mascot class, the ring/orbit/strike ink, or nothing.
enum IconCell: UInt8 { case empty, outline, shade, fill, blush, eyes, ink }

func ringRadius(px: Int) -> Double { 0.48 * Double(px) }
func ringThickness(px: Int) -> Double { px >= 32 ? 2.0 : 1.0 }
/// The orbit dot is clearly thicker than the ring.
func orbitDotSize(px: Int) -> Int { max(2, px / 10) }

/// Integer cell scale. Idle: the mascot fills the icon. With the ring: the
/// largest whole scale whose filled corners stay inside the ring.
func mascotScale(px: Int, ring: Bool = false) -> Int {
    var scale = max(1, px / 9)
    guard ring else { return scale }
    let limit = ringRadius(px: px) - ringThickness(px: px) / 2 - 0.5
    while scale > 1 {
        let half = Double(9 * scale) / 2
        var fits = true
        for (row, line) in mascotClasses.enumerated() {
            for (col, ch) in line.enumerated() where ch != "." {
                let x0 = Double(col * scale) - half
                let y0 = Double(row * scale) - half
                let s = Double(scale)
                for (x, y) in [(x0, y0), (x0 + s, y0), (x0, y0 + s), (x0 + s, y0 + s)]
                where (x * x + y * y).squareRoot() > limit {
                    fits = false
                }
            }
        }
        if fits { break }
        scale -= 1
    }
    return scale
}

private func iconCell(for ch: Character) -> IconCell {
    switch ch {
    case "K": return .outline
    case "S": return .shade
    case "F": return .fill
    case "B": return .blush
    case "E": return .eyes
    default: return .empty
    }
}

/// A square `px`×`px` grid of palette classes (row-major, top row first): crisp
/// pixel art, no anti-aliasing.
func iconCells(_ frame: IconFrame, px: Int) -> [IconCell] {
    var out = [IconCell](repeating: .empty, count: px * px)
    func set(_ x: Int, _ y: Int, _ value: IconCell) {
        if x >= 0, y >= 0, x < px, y < px { out[y * px + x] = value }
    }
    let scale = mascotScale(px: px, ring: frame.showRing)
    let side = 9 * scale
    let originX = (px - side) / 2
    let originY = (px - side) / 2
    for (row, line) in mascotClasses.enumerated() {
        for (col, ch) in line.enumerated() where ch != "." {
            for dy in 0..<scale {
                for dx in 0..<scale {
                    set(originX + col * scale + dx, originY + row * scale + dy, iconCell(for: ch))
                }
            }
        }
    }
    let center = Double(px) / 2
    let radius = ringRadius(px: px)
    let thickness = ringThickness(px: px)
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
                if turn < frame.ringFraction { set(x, y, .ink) }
            }
        }
    }
    if let index = frame.orbitIndex {
        // A thick dot on the ring path with a 1 px clear gap around it, so it
        // reads even where it sits on the arc. It never overwrites the mascot.
        let angle = Double(((index % 8) + 8) % 8) * Double.pi / 4
        let size = orbitDotSize(px: px)
        // Clamped so the whole dot (and its gap) stays in the image at 0/90/180/270°.
        let x0 = min(max(Int((center + radius * sin(angle) - Double(size) / 2).rounded()), 1), px - size - 1)
        let y0 = min(max(Int((center - radius * cos(angle) - Double(size) / 2).rounded()), 1), px - size - 1)
        for dy in -1...size {
            for dx in -1...size {
                let x = x0 + dx
                let y = y0 + dy
                guard x >= 0, y >= 0, x < px, y < px,
                    out[y * px + x] == .ink || out[y * px + x] == .empty
                else { continue }
                let inside = dx >= 0 && dy >= 0 && dx < size && dy < size
                out[y * px + x] = inside ? .ink : .empty
            }
        }
    }
    if frame.struck {
        // Bottom-left to top-right, 2 px thick; the line is bordered by a 1 px gap
        // so it reads over the mascot.
        var line = Set<Int>()
        for i in 0..<side {
            let x = originX + i
            let y = originY + side - 1 - i
            for c in [(x, y), (x + 1, y)] where c.0 >= 0 && c.1 >= 0 && c.0 < px && c.1 < px {
                line.insert(c.1 * px + c.0)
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
        for index in halo.subtracting(line) { out[index] = .empty }
        for index in line { out[index] = .ink }
    }
    return out
}

/// The logo's cyan palette (`MASCOT.tones` cyan).
private let palette: [IconCell: (Int, Int, Int)] = [
    .outline: (0x0E, 0x8A, 0xA8),
    .eyes: (0x08, 0x3A, 0x47),
    .fill: (0x5F, 0xE0, 0xF2),
    .shade: (0x3F, 0xCF, 0xE6),
    .blush: (0xB7, 0xF3, 0xFB),
]

/// The ring / dot / strike ink: the outline cyan on a light bar, the fill cyan
/// on a dark one.
func iconInk(_ appearance: IconAppearance) -> (Int, Int, Int) {
    appearance == .light ? (0x0E, 0x8A, 0xA8) : (0x5F, 0xE0, 0xF2)
}

/// The bar colour the idle mascot fades toward.
func iconBar(_ appearance: IconAppearance) -> (Int, Int, Int) {
    appearance == .light ? (236, 236, 236) : (44, 44, 44)
}

/// Idle: the same mascot desaturated to ~25 % and mixed ~45 % toward the bar.
let idleSaturation = 0.25
let idleFade = 0.45

/// The RGBA raster (straight alpha, 0 or 255, row-major, top row first).
func iconRGBA(_ frame: IconFrame, px: Int, appearance: IconAppearance) -> [UInt8] {
    let cells = iconCells(frame, px: px)
    let idle = !frame.showRing && !frame.struck
    let bar = iconBar(appearance)
    var out = [UInt8](repeating: 0, count: px * px * 4)
    for (i, cell) in cells.enumerated() where cell != .empty {
        var rgb = iconInk(appearance)
        if cell != .ink, let color = palette[cell] {
            rgb = color
            if idle {
                let gray = 0.299 * Double(rgb.0) + 0.587 * Double(rgb.1) + 0.114 * Double(rgb.2)
                func fade(_ c: Int, _ barC: Int) -> Int {
                    let desaturated = gray + (Double(c) - gray) * idleSaturation
                    return Int((desaturated * (1 - idleFade) + Double(barC) * idleFade).rounded())
                }
                rgb = (fade(rgb.0, bar.0), fade(rgb.1, bar.1), fade(rgb.2, bar.2))
            }
        }
        out[i * 4] = UInt8(max(0, min(255, rgb.0)))
        out[i * 4 + 1] = UInt8(max(0, min(255, rgb.1)))
        out[i * 4 + 2] = UInt8(max(0, min(255, rgb.2)))
        out[i * 4 + 3] = 255
    }
    return out
}
