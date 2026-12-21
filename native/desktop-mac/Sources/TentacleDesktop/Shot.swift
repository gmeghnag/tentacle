import CoreGraphics
import Foundation
import ImageIO
import AppKit
import UniformTypeIdentifiers

/// One window's picture (D2 A), taken by a program of its own (`ShotProgram`), scaled so the long edge is ≤ `maxEdge`, PNG, and JPEG when the
/// PNG would blow past 8 MB (the wire caps a line at 32 MiB).
///
/// The reply ECHOES the window and app it is of: the tool re-checks that the
/// picture is of the window it asked for, which is what keeps `neverCapture` and
/// the wrong-window case honest (`desktop-wire.ts:106-115`).

let SHOT_JPEG_THRESHOLD_BYTES = 8 * 1024 * 1024
let SHOT_JPEG_QUALITY = 0.8

func shotResult(window: String, maxEdge: Int, unisolated: Bool) async throws -> [String: Any] {
    _ = try requireUsableDesktop(unisolated: unisolated)
    let (wanted, target) = try listedWindow(window)
    let size = targetPixelSize(frame: target.frame, maxEdge: maxEdge)
    let png = try await ShotProgram.live.picture(
        window: wanted, width: Int(size.width), height: Int(size.height)
    )
    guard let image = imageOf(png) else {
        throw HelperError(code: FailureCode.internalError, message: "macOS gave no picture of that window")
    }
    let capped = downscale(image, maxEdge: maxEdge)
    // The program's own PNG goes out as it is, unless it must shrink.
    let fits = capped === image && png.count <= SHOT_JPEG_THRESHOLD_BYTES
    let encoded = fits ? (data: png, format: "png") : encodeImage(capped)
    let owned = ownedReply(
        window: wanted, app: target.app, identity: identityOfProcess(target.pid).json
    )
    return owned.merging([
        "data": encoded.data.base64EncodedString(),
        "width": capped.width,
        "height": capped.height,
        "format": encoded.format,
    ]) { _, new in new }
}

/// The picture in this PNG.
func imageOf(_ png: Data) -> CGImage? {
    CGImageSourceCreateWithData(png as CFData, nil).flatMap { CGImageSourceCreateImageAtIndex($0, 0, nil) }
}

/// The pixel size a capture must be: the window's point frame scaled by the
/// screen's backing factor, then shrunk so the long edge is ≤ `maxEdge`.
func targetPixelSize(frame: CGRect, maxEdge: Int, scale: Double? = nil) -> CGSize {
    let factor = scale ?? windowBackingScale(frame: frame)
    let width = max(1, frame.size.width * factor)
    let height = max(1, frame.size.height * factor)
    let longEdge = max(width, height)
    guard maxEdge > 0, longEdge > Double(maxEdge) else {
        return CGSize(width: width.rounded(), height: height.rounded())
    }
    let ratio = Double(maxEdge) / longEdge
    return CGSize(
        width: max(1, (width * ratio).rounded()),
        height: max(1, (height * ratio).rounded())
    )
}

/// The capture API works in pixels; on a Retina display one point is 2 of them.
/// This is the scale of the MAIN screen (the one with the focus), which is not the
/// window's when the Mac has two displays: use `windowBackingScale` for a window.
func backingScale() -> Double {
    Double(NSScreen.main?.backingScaleFactor ?? 1)
}

/// A display's bounds in the window frames' space (top-left origin, points) and its scale.
struct DisplayScale: Equatable {
    var bounds: CGRect
    var scale: Double
}

/// The scale of the display a window is on: the one holding most of its frame
/// (`fallback` when none does). A window's capture must be sized with ITS display's
/// scale; the main screen's (`backingScale`) makes a 1x window on a 2x main screen
/// ask for 2x pixels, and the capture (no scaling to fit) leaves the rest black.
func windowBackingScale(
    frame: CGRect, displays: [DisplayScale] = activeDisplayScales(), fallback: Double = backingScale()
) -> Double {
    var best: (area: Double, scale: Double)?
    for display in displays {
        let part = display.bounds.intersection(frame)
        guard !part.isNull else { continue }
        let area = Double(part.width * part.height)
        if area > (best?.area ?? 0) { best = (area, display.scale) }
    }
    return best?.scale ?? fallback
}

/// The active displays: bounds in points (top-left origin, as a window's frame) and
/// scale = the mode's pixels over its points.
func activeDisplayScales() -> [DisplayScale] {
    var ids = [CGDirectDisplayID](repeating: 0, count: 16)
    var count: UInt32 = 0
    guard CGGetActiveDisplayList(UInt32(ids.count), &ids, &count) == .success else { return [] }
    return ids.prefix(Int(count)).compactMap { id in
        let bounds = CGDisplayBounds(id)
        guard let mode = CGDisplayCopyDisplayMode(id), mode.width > 0 else { return nil }
        return DisplayScale(bounds: bounds, scale: Double(mode.pixelWidth) / Double(mode.width))
    }
}

/// `maxEdge` is a promise, not a hope: a capture that came back larger is drawn
/// down (a window whose frame changed between the list and the shot).
func downscale(_ image: CGImage, maxEdge: Int) -> CGImage {
    let longEdge = max(image.width, image.height)
    guard maxEdge > 0, longEdge > maxEdge else { return image }
    let ratio = Double(maxEdge) / Double(longEdge)
    let width = max(1, Int((Double(image.width) * ratio).rounded()))
    let height = max(1, Int((Double(image.height) * ratio).rounded()))
    guard
        let context = CGContext(
            data: nil,
            width: width,
            height: height,
            bitsPerComponent: 8,
            bytesPerRow: 0,
            space: CGColorSpaceCreateDeviceRGB(),
            bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue
        )
    else { return image }
    context.interpolationQuality = .high
    context.draw(image, in: CGRect(x: 0, y: 0, width: width, height: height))
    return context.makeImage() ?? image
}

/// PNG, or JPEG 0.8 when the PNG would be an unreasonable line.
func encodeImage(_ image: CGImage) -> (data: Data, format: String) {
    if let png = encode(image, as: .png), png.count <= SHOT_JPEG_THRESHOLD_BYTES {
        return (png, "png")
    }
    if let jpeg = encode(image, as: .jpeg, quality: SHOT_JPEG_QUALITY) {
        return (jpeg, "jpeg")
    }
    // Neither encoder refused the image: an empty PNG is still a truthful,
    // parseable answer (the tool reports "helper error" on a zero-size picture).
    return (encode(image, as: .png) ?? Data(), "png")
}

private func encode(_ image: CGImage, as type: UTType, quality: Double? = nil) -> Data? {
    let data = NSMutableData()
    guard let destination = CGImageDestinationCreateWithData(data, type.identifier as CFString, 1, nil)
    else { return nil }
    var properties: [CFString: Any] = [:]
    if let quality {
        properties[kCGImageDestinationLossyCompressionQuality] = quality
    }
    CGImageDestinationAddImage(destination, image, properties as CFDictionary)
    guard CGImageDestinationFinalize(destination) else { return nil }
    return data as Data
}
