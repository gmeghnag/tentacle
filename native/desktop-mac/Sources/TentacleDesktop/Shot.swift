import CoreGraphics
import Foundation
import ImageIO
import ScreenCaptureKit
import UniformTypeIdentifiers

/// One window's picture (D2 A): `SCScreenshotManager.captureImage` with a
/// window filter, scaled so the long edge is ≤ `maxEdge`, PNG, and JPEG when the
/// PNG would blow past 8 MB (the wire caps a line at 32 MiB).
///
/// The reply ECHOES the window and app it is of: the tool re-checks that the
/// picture is of the window it asked for, which is what keeps `neverCapture` and
/// the wrong-window case honest (`desktop-wire.ts:106-115`).

let SHOT_JPEG_THRESHOLD_BYTES = 8 * 1024 * 1024
let SHOT_JPEG_QUALITY = 0.8

func shotResult(window: String, maxEdge: Int, unisolated: Bool) async throws -> [String: Any] {
    _ = try requireUsableDesktop(unisolated: unisolated)
    guard let wanted = CGWindowID(window) else {
        throw HelperError(code: FailureCode.noSuchWindow, message: "not a window id: \(window)")
    }
    let content: SCShareableContent
    do {
        content = try await SCShareableContent.excludingDesktopWindows(true, onScreenWindowsOnly: false)
    } catch {
        throw captureFailure(error)
    }
    guard let target = content.windows.first(where: { $0.windowID == wanted }) else {
        throw HelperError(code: FailureCode.noSuchWindow, message: "window \(window) is gone")
    }

    let size = targetPixelSize(frame: target.frame, maxEdge: maxEdge)
    let configuration = SCStreamConfiguration()
    configuration.width = Int(size.width)
    configuration.height = Int(size.height)
    configuration.showsCursor = false
    configuration.scalesToFit = true

    let image: CGImage
    do {
        image = try await SCScreenshotManager.captureImage(
            contentFilter: SCContentFilter(desktopIndependentWindow: target),
            configuration: configuration
        )
    } catch {
        throw captureFailure(error)
    }
    let capped = downscale(image, maxEdge: maxEdge)
    let encoded = encodeImage(capped)
    let owned = ownedReply(
        window: target.windowID,
        app: target.owningApplication?.applicationName,
        identity: identityOfProcess(target.owningApplication?.processID).json
    )
    return owned.merging([
        "data": encoded.data.base64EncodedString(),
        "width": capped.width,
        "height": capped.height,
        "format": encoded.format,
    ]) { _, new in new }
}

/// The pixel size a capture must be: the window's point frame scaled by the
/// screen's backing factor, then shrunk so the long edge is ≤ `maxEdge`.
func targetPixelSize(frame: CGRect, maxEdge: Int, scale: Double? = nil) -> CGSize {
    let factor = scale ?? backingScale()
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
func backingScale() -> Double {
    Double(NSScreen.main?.backingScaleFactor ?? 1)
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
