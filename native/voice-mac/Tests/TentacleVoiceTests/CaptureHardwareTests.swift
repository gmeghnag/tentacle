import XCTest

@testable import tentacle_voice

/// Needs a microphone and its TCC grant: opt in with `TENTACLE_VOICE_HW=1`
/// (like `LiveTests`' hardware cases, these are skips, not failures, without it).
final class CaptureHardwareTests: XCTestCase {
    /// The `pool2` precondition (docs/feat/voice-mac-engine.md): the sink node
    /// keeps >= 95 % of realtime while 16 tasks saturate the cooperative pool.
    func testSinkKeepsRealtimeUnderAPoolSaturatingLoad() async throws {
        guard ProcessInfo.processInfo.environment["TENTACLE_VOICE_HW"] == "1" else {
            throw XCTSkip("set TENTACLE_VOICE_HW=1 (needs a microphone)")
        }
        guard await Capture.ensureAuthorized() else { throw XCTSkip("microphone access not granted") }
        let capture = Capture()
        try capture.start(voiceProcessing: true, preferredInput: "default")
        let stop = Date().addingTimeInterval(3)
        let busy = (0..<16).map { _ in
            Task.detached {
                var x = 0.0
                while Date() < stop { for i in 0..<10_000 { x += Double(i).squareRoot() } }
                return x
            }
        }
        try await Task.sleep(nanoseconds: 3_000_000_000)
        let result = capture.stop()
        for task in busy { _ = await task.value }
        let seconds = Double(result.native.count) / result.nativeRate
        XCTAssertGreaterThanOrEqual(seconds, 3.0 * 0.95, "captured \(seconds)s of 3s")
    }
}
