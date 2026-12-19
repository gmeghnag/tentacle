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

    /// live-video-enc-fix F2 (reproduced 2026-12-19): VideoToolbox never returned
    /// from the frame right behind a floored full-size keyframe, because the
    /// quality floor was changed while that keyframe was still being encoded. The
    /// picture froze and still looked live. Both orders, at gaps where the frame
    /// before is still in flight. The encoder runs on its own thread and the wait is
    /// bounded: the bug FAILS this test, it never blocks the suite.
    /// Mutation: drop the wait in `setQpFloor` → red at the first case.
    func testAFloorChangeNeverMeetsAFrameInFlight() throws {
        let size = CGSize(width: 1440, height: 1074)
        guard let source = frame(size) else { return XCTFail("no frame") }
        for floorFirst in [true, false] {
            for gapMs in [0, 4, 12] {
                guard let encoder = VideoEncoder(size: size, bitrate: 6_000_000, fps: STREAM_FPS) else {
                    throw XCTSkip("no hardware H.264 encoder on this machine")
                }
                let name = "floorFirst=\(floorFirst) gap=\(gapMs)"
                let returned = expectation(description: "returned \(name)")
                let keyframe = expectation(description: "keyframe \(name)")
                keyframe.assertForOverFulfill = false
                Thread.detachNewThread {
                    for index in 0..<3 {
                        let floored = index == (floorFirst ? 0 : 1)
                        encoder.encode(
                            source, pts: CMTime(value: Int64(index * 33), timescale: 1000),
                            forceIdr: floored, qpFloor: floored ? 38 : nil
                        ) { unit in if unit.isKeyframe { keyframe.fulfill() } }
                        usleep(UInt32(gapMs * 1000))
                    }
                    encoder.completeFrames()
                    returned.fulfill()
                }
                let waited = XCTWaiter().wait(for: [returned, keyframe], timeout: 3)
                XCTAssertEqual(waited, .completed, "the encoder did not come back: \(name)")
                // A hung session can be neither used nor invalidated: stop here.
                guard waited == .completed else { return }
            }
        }
    }
}
