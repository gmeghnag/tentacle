import CoreMedia
import CoreVideo
import XCTest

@testable import tentacle_desktop

/// live-video-enc-fix (docs/fix/live-video-encoder.md, 19/12): a lost connection to
/// the capture service gets ONE clean retry, and an encoder call that never returns
/// ends the stream. No screen, no grant: the capture and the encoder are fakes.
final class StreamRecoveryTests: XCTestCase {
    private static let lost = NSError(domain: NSCocoaErrorDomain, code: 4097)
    private static let revoked = NSError(
        domain: "com.apple.ScreenCaptureKit.SCStreamErrorDomain", code: -3801
    )

    /// How one capture behaves when it is started.
    enum Start {
        case runs, throwsError(Error)
        /// What was seen on 19/12: the delegate hears the end, `startCapture` never returns.
        case hangsAfterStop(Error)
        case hangs
    }

    final class FakeCapture: WindowCapture, @unchecked Sendable {
        let start: Start
        let request: CaptureRequest
        private(set) var stops = 0
        init(_ start: Start, _ request: CaptureRequest) {
            self.start = start
            self.request = request
        }
        func start() async throws {
            switch start {
            case .runs: return
            case let .throwsError(error): throw error
            case let .hangsAfterStop(error):
                request.onStopped(error)
                try await Task.sleep(nanoseconds: 3_000_000_000)
            case .hangs: try await Task.sleep(nanoseconds: 3_000_000_000)
            }
        }
        func stop() { stops += 1 }
        func deliver(_ pixels: CVPixelBuffer) {
            request.queue.async { self.request.onFrame(.complete, pixels) }
        }
    }

    final class FakeEncoder: FrameEncoder, @unchecked Sendable {
        let gate = DispatchSemaphore(value: 0)
        var hangs = false
        private(set) var frames = 0
        func encode(
            _ buffer: CVPixelBuffer, pts: CMTime, forceIdr: Bool, qpFloor: Int?,
            onDropped: @escaping () -> Void, onAccessUnit: @escaping (VideoEncoder.AccessUnit) -> Void
        ) -> Bool {
            frames += 1
            if hangs { gate.wait() }
            onAccessUnit(VideoEncoder.AccessUnit(data: Data([1]), isKeyframe: forceIdr, pts: pts))
            return true
        }
        func setBitrate(_ bps: Int) {}
        func invalidate() {}
    }

    final class Rig: @unchecked Sendable {
        private let lock = NSLock()
        private var plan: [Start]
        private var lines: [String] = []
        private var made: [FakeCapture] = []
        private var units = 0
        private var ends = 0
        let encoder = FakeEncoder()
        private(set) var pipeline: StreamPipeline!

        init(_ plan: [Start], counts: TimeInterval? = nil) {
            self.plan = plan
            pipeline = StreamPipeline(
                token: "t", window: 1, stillLeased: { true },
                sink: { [weak self] _ in self?.locked { $0.units += 1 } },
                onVisibility: { _ in }, onStop: { [weak self] in self?.locked { $0.ends += 1 } },
                onScreen: { _ in true }, locked: { false },
                lookup: { [weak self] _ in
                    CaptureTarget(frame: CGRect(x: 0, y: 0, width: 64, height: 64)) { request in
                        guard let self else { throw CaptureFailed(detail: "capture") }
                        return self.locked { rig in
                            let capture = FakeCapture(rig.plan.removeFirst(), request)
                            rig.made.append(capture)
                            return capture
                        }
                    }
                },
                makeEncoder: { [encoder] _, _ in encoder },
                stepTimeout: 0.3, retryDelay: 0.01, stallMs: 200, countsEvery: counts,
                onTrace: { [weak self] line in self?.locked { $0.lines.append(line) } }
            )
        }

        @discardableResult
        func locked<T>(_ body: (Rig) -> T) -> T {
            lock.lock()
            defer { lock.unlock() }
            return body(self)
        }
        var captures: [FakeCapture] { locked { $0.made } }
        var log: [String] { locked { $0.lines } }
        var sent: Int { locked { $0.units } }
        var stopped: Int { locked { $0.ends } }
    }

    private func pixels() throws -> CVPixelBuffer {
        var buffer: CVPixelBuffer?
        CVPixelBufferCreate(
            nil, 64, 64, kCVPixelFormatType_420YpCbCr8BiPlanarVideoRange,
            [kCVPixelBufferIOSurfacePropertiesKey: [:] as [CFString: Any]] as CFDictionary, &buffer
        )
        return try XCTUnwrap(buffer)
    }

    private func until(_ what: String, _ fact: () -> Bool) async throws {
        let end = Date().addingTimeInterval(3)
        while !fact() {
            if Date() > end { return XCTFail("timed out: \(what)") }
            try await Task.sleep(nanoseconds: 2_000_000)
        }
    }

    private func startFailure(_ rig: Rig) async -> String? {
        do { try await rig.pipeline.start() } catch { return captureCause(error) }
        return nil
    }

    // Mutation: make `takeRetry` answer false → the start throws (red).
    func testALostConnectionAtStartIsTriedOnceMoreWithAFreshCapture() async throws {
        for first in [Start.throwsError(Self.lost), .hangsAfterStop(Self.lost), .hangs] {
            let rig = Rig([first, .runs])
            let failure = await startFailure(rig)
            XCTAssertNil(failure)
            XCTAssertTrue(rig.pipeline.isRunning)
            XCTAssertEqual(rig.captures.count, 2)
            XCTAssertEqual(rig.captures.first?.stops, 1, "the lost capture is let go")
            rig.captures.last?.deliver(try pixels())
            try await until("a picture") { rig.sent > 0 }
            rig.pipeline.stop()
        }
    }

    // Bounded. Mutation: never clear `retryLeft` → a third capture is asked for (the
    // plan is empty: crash, red).
    func testASecondLossEndsTheStartWithItsTrueReason() async {
        let rig = Rig([.throwsError(Self.lost), .hangsAfterStop(Self.lost)])
        let failure = await startFailure(rig)
        XCTAssertEqual(failure, "capture-connection-4097")
        XCTAssertEqual(rig.captures.count, 2)
        XCTAssertFalse(rig.pipeline.isRunning)
    }

    func testAnotherCaptureErrorIsNotRetried() async {
        let rig = Rig([.throwsError(Self.revoked)])
        let failure = await startFailure(rig)
        XCTAssertEqual(failure, "capture-3801")
        XCTAssertEqual(rig.captures.count, 1)
    }

    func testALostConnectionMidStreamGoesOnWithAFreshCapture() async throws {
        let rig = Rig([.runs, .runs])
        let failure = await startFailure(rig)
        XCTAssertNil(failure)
        let first = try XCTUnwrap(rig.captures.first)
        first.deliver(try pixels())
        try await until("a picture") { rig.sent > 0 }
        first.request.onStopped(Self.lost)
        try await until("the retry") { rig.log.contains("capture-retry ok") }
        XCTAssertEqual(rig.captures.count, 2)
        XCTAssertEqual(rig.stopped, 0, "the peer never hears of it")
        // A late word of the lost capture ends nothing.
        first.request.onStopped(Self.revoked)
        XCTAssertTrue(rig.pipeline.isRunning)
        // …and the retry is spent: the next loss is the end, with its reason.
        rig.captures.last?.request.onStopped(Self.lost)
        try await until("the end") { rig.stopped == 1 }
        XCTAssertEqual(rig.pipeline.stopCause, "capture-connection-4097")
        XCTAssertEqual(rig.captures.count, 2)
    }

    // Review round 4, LOW 1: the OS may say one loss twice. Mutation: check `isCurrent`
    // instead of `forget` in `onStopped` → the echo spends the retry and ends it (red).
    func testOneLossReportedTwiceSpendsOneRetry() async throws {
        let rig = Rig([.runs, .runs])
        let failure = await startFailure(rig)
        XCTAssertNil(failure)
        let first = try XCTUnwrap(rig.captures.first)
        first.request.onStopped(Self.lost)
        first.request.onStopped(Self.lost)
        try await until("the retry") { rig.log.contains("capture-retry ok") || rig.stopped > 0 }
        XCTAssertEqual(rig.stopped, 0, "the picture goes on")
        XCTAssertEqual(rig.log.filter { $0.contains("retry=") }, ["capture-connection-4097 retry=true"])
        XCTAssertEqual(rig.captures.count, 2)
        rig.captures.last?.deliver(try pixels())
        try await until("a picture") { rig.sent > 0 }
        // The NEW capture's loss is a real second one.
        rig.captures.last?.request.onStopped(Self.lost)
        try await until("the end") { rig.stopped == 1 }
        XCTAssertEqual(rig.pipeline.stopCause, "capture-connection-4097")
    }

    func testAStopDuringTheRetryWins() async throws {
        let rig = Rig([.runs, .hangs])
        _ = await startFailure(rig)
        rig.captures.first?.request.onStopped(Self.lost)
        try await until("the second capture") { rig.captures.count == 2 }
        rig.pipeline.stop()
        try await until("it is let go") { rig.captures.last?.stops == 1 }
        XCTAssertNil(rig.pipeline.stopCause, "an outside stop keeps no cause")
        XCTAssertFalse(rig.pipeline.isRunning)
    }

    // F2 as the person saw it: a frozen picture that looks live. Mutation: drop
    // `startMonitor()` → never ends (red); stop the capture on `queue` → it is
    // never stopped (red).
    func testAnEncoderThatNeverReturnsEndsTheStreamAndLetsGoOfTheCapture() async throws {
        let rig = Rig([.runs])
        rig.encoder.hangs = true
        _ = await startFailure(rig)
        rig.captures.first?.deliver(try pixels())
        try await until("the end") { rig.stopped == 1 }
        XCTAssertEqual(rig.pipeline.stopCause, "encoder-stalled")
        try await until("the capture is let go") { rig.captures.first?.stops == 1 }
        XCTAssertTrue(rig.log.contains { $0.hasPrefix("encoder-call blocked ms=") }, "\(rig.log)")
        rig.encoder.gate.signal()
    }

    func testTheLogNamesTheScaleChangeAndTheCounts() async throws {
        let rig = Rig([.runs], counts: 0.2)
        _ = await startFailure(rig)
        rig.captures.first?.deliver(try pixels())
        try await until("the full size") { rig.log.contains("encoder-scale 0.5->1.0") }
        try await until("the counts") {
            rig.log.contains { $0.hasPrefix("counts captured=1 submitted=") && $0.hasSuffix("dropped=0") }
        }
        rig.pipeline.stop()
    }
}
