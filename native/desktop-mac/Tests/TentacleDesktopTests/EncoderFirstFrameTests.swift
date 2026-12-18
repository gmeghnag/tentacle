import CoreMedia
import CoreVideo
import Foundation
import VideoToolbox
import XCTest

@testable import tentacle_desktop

/// live-video-encoder: the REAL `VideoEncoder` (VideoToolbox, hardware) fed one
/// synthetic frame at the sizes a real window gives, in both quality modes, must
/// return the first access unit, a keyframe. The simulator flow uses a recorded
/// sender and so never ran this stage. Skips where there is no hardware encoder.
final class EncoderFirstFrameTests: XCTestCase {
    private let windows: [CGSize] = [
        CGSize(width: 1440, height: 1011), CGSize(width: 1440, height: 1012),
        CGSize(width: 901, height: 601), CGSize(width: 1172, height: 976),
    ]

    private func frame(_ size: CGSize) -> CVPixelBuffer? {
        var buffer: CVPixelBuffer?
        let made = CVPixelBufferCreate(
            nil, Int(size.width), Int(size.height), kCVPixelFormatType_420YpCbCr8BiPlanarVideoRange,
            [kCVPixelBufferIOSurfacePropertiesKey: [:] as [CFString: Any]] as CFDictionary, &buffer
        )
        guard made == kCVReturnSuccess, let buffer else { return nil }
        CVPixelBufferLockBaseAddress(buffer, [])
        for plane in 0..<CVPixelBufferGetPlaneCount(buffer) {
            if let base = CVPixelBufferGetBaseAddressOfPlane(buffer, plane) {
                let bytes = CVPixelBufferGetBytesPerRowOfPlane(buffer, plane)
                    * CVPixelBufferGetHeightOfPlane(buffer, plane)
                memset(base, plane == 0 ? 90 : 128, bytes)
            }
        }
        CVPixelBufferUnlockBaseAddress(buffer, [])
        return buffer
    }

    func testFirstFrameComesOutAtOddAndEvenSizesInBothModes() throws {
        var probed = false
        for profile in [StreamProfile.auto, StreamProfile.hd] {
            for window in windows {
                for scale in [1.0, 0.5] {
                    let full = targetPixelSize(frame: CGRect(origin: .zero, size: window),
                                               maxEdge: profile.maxEdge, scale: 1)
                    let size = scaledSize(full, scale: scale)
                    guard let encoder = VideoEncoder(size: size, bitrate: profile.targetBps, fps: STREAM_FPS)
                    else {
                        if !probed {
                            throw XCTSkip("no hardware H.264 encoder on this machine")
                        }
                        XCTFail("encoder refused \(size) \(profile.name)")
                        continue
                    }
                    probed = true
                    guard let capture = frame(full),
                        let source = PixelScaler().scale(capture, to: scale)
                    else { XCTFail("no frame for \(full)"); continue }
                    let first = expectation(description: "\(profile.name) \(size)")
                    var keyframe = false
                    let accepted = encoder.encode(
                        source, pts: CMTime(value: 0, timescale: 1000), forceIdr: true, qpFloor: nil
                    ) { unit in
                        keyframe = unit.isKeyframe
                        first.fulfill()
                    }
                    XCTAssertTrue(accepted, "encode refused \(size) \(profile.name)")
                    encoder.completeFrames()
                    wait(for: [first], timeout: 3)
                    XCTAssertTrue(keyframe, "first unit is not a keyframe at \(size) \(profile.name)")
                    encoder.invalidate()
                }
            }
        }
    }
}
