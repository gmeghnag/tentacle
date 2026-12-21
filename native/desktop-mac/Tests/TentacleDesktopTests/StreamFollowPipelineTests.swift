import CoreMedia
import CoreVideo
import XCTest

@testable import tentacle_desktop

/// The follow's wiring (`followWindow` / `applyResize`) through the pipeline's own seams:
/// a fake capture, a fake encoder per size, an injected clock and window frame.
final class StreamFollowPipelineTests: XCTestCase {
    final class Enc: FrameEncoder, @unchecked Sendable {
        let size: CGSize
        private let lock = NSLock()
        private var seen: [(CGSize, Bool)] = []
        init(_ size: CGSize) { self.size = size }
        var buffers: [(size: CGSize, idr: Bool)] { lock.lock(); defer { lock.unlock() }; return seen.map { ($0.0, $0.1) } }
        func encode(
            _ buffer: CVPixelBuffer, pts: CMTime, forceIdr: Bool, qpFloor: Int?,
            onDropped: @escaping () -> Void, onAccessUnit: @escaping (VideoEncoder.AccessUnit) -> Void
        ) -> Bool {
            lock.lock()
            seen.append((CGSize(width: CVPixelBufferGetWidth(buffer), height: CVPixelBufferGetHeight(buffer)), forceIdr))
            lock.unlock()
            onAccessUnit(VideoEncoder.AccessUnit(data: Data([1]), isKeyframe: forceIdr, pts: pts))
            return true
        }
        func setBitrate(_ bps: Int) {}
        func invalidate() {}
    }

    final class Cap: WindowCapture, @unchecked Sendable {
        let request: CaptureRequest
        let gate = DispatchSemaphore(value: 0)
        var gated = false
        private let lock = NSLock()
        private var sizes: [CGSize] = []
        init(_ request: CaptureRequest) { self.request = request }
        var resizes: [CGSize] { lock.lock(); defer { lock.unlock() }; return sizes }
        func start() async throws {}
        func stop() {}
        func resize(to size: CGSize) async throws {
            lock.lock(); sizes.append(size); lock.unlock()
            if gated { await withCheckedContinuation { c in DispatchQueue.global().async { self.gate.wait(); c.resume() } } }
        }
        func deliver(_ size: CGSize) {
            let buffer = StreamFollowPipelineTests.buffer(size)
            request.queue.async { self.request.onFrame(.complete, buffer) }
        }
    }

    static func buffer(_ size: CGSize) -> CVPixelBuffer {
        var out: CVPixelBuffer?
        CVPixelBufferCreate(
            nil, Int(size.width), Int(size.height), kCVPixelFormatType_420YpCbCr8BiPlanarVideoRange,
            [kCVPixelBufferIOSurfacePropertiesKey: [:] as [CFString: Any]] as CFDictionary, &out
        )
        return out ?? { fatalError("no buffer") }()
    }

    final class Rig: @unchecked Sendable {
        private let lock = NSLock()
        private var time = 100.0
        private var frame: CGRect
        private(set) var capture: Cap?
        private(set) var encoders: [Enc] = []
        private(set) var stops = 0
        private(set) var formats: [CGSize] = []
        let refuseAbove: Double?
        var pipeline: StreamPipeline!

        init(frame: CGRect, profile: StreamProfile = .auto, refuseAbove: Double? = nil) {
            self.frame = frame
            self.refuseAbove = refuseAbove
            pipeline = StreamPipeline(
                token: "t", window: 1, profile: profile, stillLeased: { true },
                sink: { _ in }, onVisibility: { _ in },
                onFormat: { [weak self] _, w, h in self?.locked { $0.formats.append(CGSize(width: w, height: h)) } },
                onStop: { [weak self] in self?.locked { $0.stops += 1 } },
                clock: { [weak self] in self?.locked { $0.time } ?? 0 },
                onScreen: { _ in true }, locked: { false },
                lookup: { [weak self] _ in
                    CaptureTarget(frame: frame) { request in
                        let made = Cap(request)
                        self?.locked { $0.capture = made }
                        return made
                    }
                },
                frameOf: { [weak self] _ in self?.locked { $0.frame } },
                makeEncoder: { [weak self] size, _ in
                    guard let self else { return nil }
                    if let limit = self.refuseAbove, max(size.width, size.height) > limit { return nil }
                    let made = Enc(size)
                    self.locked { $0.encoders.append(made) }
                    return made
                },
                stepTimeout: 0.5, retryDelay: 0.01, stallMs: 5000
            )
        }
        @discardableResult
        func locked<T>(_ body: (Rig) -> T) -> T { lock.lock(); defer { lock.unlock() }; return body(self) }
        func move(to frame: CGRect) { locked { $0.frame = frame } }
        func advance(_ seconds: Double) { locked { $0.time += seconds } }
    }

    private func until(_ what: String, _ fact: () -> Bool) async throws {
        let end = Date().addingTimeInterval(4)
        while !fact() {
            if Date() > end { return XCTFail("timed out: \(what)") }
            try await Task.sleep(nanoseconds: 5_000_000)
        }
    }

    /// Move the virtual clock on, tick by tick, until the fact holds.
    private func advance(_ rig: Rig, _ what: String, _ fact: () -> Bool) async throws {
        for _ in 0..<400 where !fact() {
            rig.advance(0.3)
            try await Task.sleep(nanoseconds: 10_000_000)
        }
        XCTAssertTrue(fact(), what)
    }

    private let small = CGRect(x: 0, y: 0, width: 600, height: 400)
    private let large = CGRect(x: 0, y: 0, width: 800, height: 500)
    private func size(_ frame: CGRect, edge: Int = STREAM_MAX_EDGE) -> CGSize { targetPixelSize(frame: frame, maxEdge: edge) }

    // (1) Mutation: `frameAdmission` always `.accept` → the new encoder meets old-size frames → red.
    func testNoFrameOfTheWrongSizeReachesAnEncoder() async throws {
        let rig = Rig(frame: small)
        try await rig.pipeline.start()
        let start = size(small), target = size(large)
        try await until("capture") { rig.capture != nil }
        let capture = try XCTUnwrap(rig.capture)
        capture.gated = true
        rig.move(to: large)
        try await advance(rig, "resize asked") { !capture.resizes.isEmpty }
        // While the switch is under way: frames of both sizes arrive.
        capture.deliver(start); capture.deliver(target)
        try await Task.sleep(nanoseconds: 100_000_000)
        capture.gate.signal()
        try await until("new encoder") { rig.encoders.contains { $0.size == target } }
        // …and a stale old-size frame lands after the switch.
        capture.deliver(start); capture.deliver(target)
        try await Task.sleep(nanoseconds: 200_000_000)
        for encoder in rig.encoders {
            XCTAssertTrue(encoder.buffers.allSatisfy { $0.size == encoder.size }, "\(encoder.size): \(encoder.buffers)")
        }
        rig.pipeline.stop()
    }

    // (2) Mutation: follow with `maxEdge` instead of `appliedEdge` → asks for the refused HD size → red.
    func testARefusedHdSizeIsNotForcedByTheFollow() async throws {
        let frame = CGRect(x: 0, y: 0, width: 2400, height: 1400)
        let rig = Rig(frame: frame, profile: .hd, refuseAbove: Double(HD_STREAM_FALLBACK_MAX_EDGE))
        try await rig.pipeline.start()
        XCTAssertEqual(rig.formats.last, size(frame, edge: HD_STREAM_FALLBACK_MAX_EDGE))
        try await until("capture") { rig.capture != nil }
        for _ in 0..<40 { rig.advance(0.3); try await Task.sleep(nanoseconds: 10_000_000) }
        XCTAssertEqual(rig.capture?.resizes, [])
        XCTAssertEqual(rig.stops, 0)
        XCTAssertTrue(rig.pipeline.isRunning)
        rig.pipeline.stop()
    }

    // (3) Mutation: drop the held buffer → a static window gets no picture after the switch → red.
    func testAStaticWindowGetsAnIdrOfTheNewSizeAfterAResize() async throws {
        let rig = Rig(frame: small)
        try await rig.pipeline.start()
        let target = size(large)
        try await until("capture") { rig.capture != nil }
        let capture = try XCTUnwrap(rig.capture)
        capture.gated = true
        rig.move(to: large)
        try await advance(rig, "resize asked") { !capture.resizes.isEmpty }
        capture.deliver(target)  // the ONLY new-size frame the OS sends
        try await Task.sleep(nanoseconds: 100_000_000)
        capture.gate.signal()
        try await until("an IDR of the new size") {
            // (the start may be half-res: the encoder's size is then the scaled one)
            rig.encoders.contains { $0.size == scaledSize(target, scale: 0.5) || $0.size == target }
                && rig.encoders.contains { $0.buffers.contains { $0.idr } }
        }
        
        XCTAssertEqual(rig.formats.last, target)
        rig.pipeline.stop()
    }

    func testFrameAdmissionRules() {
        let a = CGSize(width: 10, height: 10), b = CGSize(width: 20, height: 20)
        XCTAssertEqual(frameAdmission(size: a, fullSize: a, resizeTarget: nil, strict: false), .accept)
        XCTAssertEqual(frameAdmission(size: a, fullSize: b, resizeTarget: nil, strict: false), .accept)
        XCTAssertEqual(frameAdmission(size: a, fullSize: b, resizeTarget: nil, strict: true), .drop)
        XCTAssertEqual(frameAdmission(size: b, fullSize: a, resizeTarget: b, strict: false), .hold)
        XCTAssertEqual(frameAdmission(size: a, fullSize: a, resizeTarget: b, strict: false), .drop)
    }
}
