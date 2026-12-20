import CoreMedia
import CoreVideo
import Foundation
import ScreenCaptureKit

/// The capture behind a live stream, and how its failures are named
/// (docs/fix/live-video-encoder.md, «19/12: the frozen encoder and the lost
/// capture connection»). The pipeline drives `WindowCapture`; ScreenCaptureKit
/// is behind it, so a broken connection can be staged in a test with no screen.

/// One running (or starting) capture of one window.
protocol WindowCapture: AnyObject {
    func start() async throws
    /// Idempotent, from any thread; never waits.
    func stop()
    /// Re-size the running capture (the window changed size or display).
    func resize(to size: CGSize) async throws
}

extension WindowCapture {
    func resize(to size: CGSize) async throws {}
}

struct CaptureRequest {
    var size: CGSize
    /// Frames arrive here.
    var queue: DispatchQueue
    var onFrame: (StreamFrameStatus, CVPixelBuffer?) -> Void
    /// The OS ended the capture: before it started, or later.
    var onStopped: (Error) -> Void
}

/// The window as the OS lists it NOW; `open` makes a fresh capture of it.
struct CaptureTarget {
    var frame: CGRect
    var open: (CaptureRequest) throws -> WindowCapture
}

/// Asks the OS again each time: a retry never reuses an object of a lost connection.
typealias CaptureLookup = (CGWindowID) async throws -> CaptureTarget?

/// A capture that failed, with the detail the end is reported with.
struct CaptureFailed: Error, Equatable {
    var detail: String
}

/// How long the OS has to list the windows, and then to start the capture. With the
/// connection to the capture service lost, `startCapture` was seen to neither return
/// nor throw (2026-12-19).
let CAPTURE_STEP_TIMEOUT: TimeInterval = 4
let CAPTURE_RETRY_DELAY: TimeInterval = 0.3

/// The process's own connection to the capture service is lost: the one class of
/// capture error that fresh objects can get past. 4097/4099 are Foundation's XPC
/// «interrupted»/«invalid»; -3805/-3804 are how ScreenCaptureKit says the same.
func captureConnectionLost(_ error: Error) -> Bool {
    if error is CaptureTimeout { return true }
    let ns = error as NSError
    switch ns.domain {
    case NSCocoaErrorDomain: return ns.code == 4097 || ns.code == 4099
    case SCStreamErrorDomain: return ns.code == -3805 || ns.code == -3804
    default: return false
    }
}

struct CaptureTimeout: Error {}

/// The stop detail of a capture the OS ended: `capture-<code>`, or
/// `capture-connection-<code>` when the connection was lost (the sign is dropped; the
/// detail alphabet has no `_`/space), `capture-timeout` when it never answered, and
/// plain `capture-stopped` when there is no error to name.
func captureCause(_ error: Error?) -> String {
    guard let error else { return "capture-stopped" }
    if let failed = error as? CaptureFailed { return failed.detail }
    if error is CaptureTimeout { return "capture-timeout" }
    let code = abs((error as NSError).code)
    return captureConnectionLost(error) ? "capture-connection-\(code)" : "capture-\(code)"
}

/// `work`, or `CaptureTimeout` after `seconds`. A result that comes later is handed
/// to `late`, so a capture that starts after we gave up on it can still be stopped.
func bounded<Value>(
    _ seconds: TimeInterval,
    late: @escaping (Value) -> Void = { _ in },
    _ work: @escaping () async throws -> Value
) async throws -> Value {
    let outcome = OneShot<Result<Value, Error>>()
    Task {
        let result: Result<Value, Error>
        do { result = .success(try await work()) } catch { result = .failure(error) }
        if !outcome.resolve(result), case let .success(value) = result { late(value) }
    }
    DispatchQueue.global().asyncAfter(deadline: .now() + seconds) {
        outcome.resolve(.failure(CaptureTimeout()))
    }
    return try await outcome.wait().get()
}

/// The stop detail of a live picture another helper leaves no room for.
let CAPTURE_IN_USE = "capture-in-use"

/// Which helper of this Mac may show live pictures (docs/feat/desktop-whole-pc.md, P2).
/// macOS keeps one connection to its capture service for all the helpers, and each that
/// opens it takes it from the other, whose picture then stops. The connection lasts as long
/// as the process, so the right does too: once taken it is kept until the helper ends. The
/// next helper is refused at once, and the picture that runs stays whole.
final class LivePictureRight: @unchecked Sendable {
    static let mine = LivePictureRight(locks: FlockLocks())
    private let locks: FlockLocks
    private let lock = NSLock()
    private var held: Int32 = -1

    init(locks: FlockLocks) { self.locks = locks }

    deinit { if held >= 0 { close(held) } }

    /// `false`: another helper has it. Without the lock's file nobody can tell: go on.
    func take() -> Bool {
        lock.lock()
        defer { lock.unlock() }
        if held >= 0 { return true }
        guard let fd = locks.openLock(GroupLockNames.live) else { return true }
        guard flock(fd, LOCK_EX | LOCK_NB) == 0 else {
            close(fd)
            return false
        }
        held = fd
        return true
    }
}

/// ScreenCaptureKit on ONE window (never a display filter).
final class ScreenKitCapture: NSObject, WindowCapture, SCStreamOutput, SCStreamDelegate {
    private let request: CaptureRequest
    private var stream: SCStream?

    static func lookup(_ windowID: CGWindowID) async throws -> CaptureTarget? {
        guard LivePictureRight.mine.take() else { throw CaptureFailed(detail: CAPTURE_IN_USE) }
        let content = try await SCShareableContent.excludingDesktopWindows(
            true, onScreenWindowsOnly: false
        )
        guard let window = content.windows.first(where: { $0.windowID == windowID }) else { return nil }
        return CaptureTarget(frame: window.frame) { try ScreenKitCapture(window: window, request: $0) }
    }

    init(window: SCWindow, request: CaptureRequest) throws {
        self.request = request
        super.init()
        let configuration = SCStreamConfiguration()
        configuration.width = Int(request.size.width)
        configuration.height = Int(request.size.height)
        configuration.showsCursor = true
        configuration.scalesToFit = false
        configuration.pixelFormat = kCVPixelFormatType_420YpCbCr8BiPlanarVideoRange
        configuration.minimumFrameInterval = CMTime(value: 1, timescale: CMTimeScale(STREAM_FPS))
        configuration.queueDepth = STREAM_QUEUE_DEPTH
        let filter = SCContentFilter(desktopIndependentWindow: window)
        let stream = SCStream(filter: filter, configuration: configuration, delegate: self)
        try stream.addStreamOutput(self, type: .screen, sampleHandlerQueue: request.queue)
        self.stream = stream
    }

    func start() async throws { try await stream?.startCapture() }

    func stop() { stream?.stopCapture { _ in } }

    func resize(to size: CGSize) async throws {
        let configuration = SCStreamConfiguration()
        configuration.width = Int(size.width)
        configuration.height = Int(size.height)
        configuration.showsCursor = true
        configuration.scalesToFit = false
        configuration.pixelFormat = kCVPixelFormatType_420YpCbCr8BiPlanarVideoRange
        configuration.minimumFrameInterval = CMTime(value: 1, timescale: CMTimeScale(STREAM_FPS))
        configuration.queueDepth = STREAM_QUEUE_DEPTH
        try await stream?.updateConfiguration(configuration)
    }

    func stream(
        _ stream: SCStream,
        didOutputSampleBuffer sampleBuffer: CMSampleBuffer,
        of type: SCStreamOutputType
    ) {
        guard type == .screen else { return }
        let status = frameStatus(sampleBuffer)
        // Only a `complete` frame carries new pixels (`idle` has no image buffer).
        request.onFrame(status, status == .complete ? CMSampleBufferGetImageBuffer(sampleBuffer) : nil)
    }

    /// The capture died under us (Screen Recording revoked, the display reconfigured,
    /// the window destroyed, the service gone). Without this the pipeline re-encoded
    /// one frozen frame for as long as the helper lived (docs/feat/live-lv1.md Review #3).
    func stream(_ stream: SCStream, didStopWithError error: Error) {
        request.onStopped(error)
    }
}

/// Counts, and how long the running encoder step has taken. Read from another thread:
/// a step that never returns holds the stream's own queue, so nothing on it can tell.
final class StreamMeter: @unchecked Sendable {
    struct Counts: Equatable {
        var captured = 0
        var submitted = 0
        var encoded = 0
        var dropped = 0
        var line: String {
            "captured=\(captured) submitted=\(submitted) encoded=\(encoded) dropped=\(dropped)"
        }
    }

    private let lock = NSLock()
    private var counts = Counts()
    private var since: TimeInterval?
    private let uptime: () -> TimeInterval

    init(uptime: @escaping () -> TimeInterval = { ProcessInfo.processInfo.systemUptime }) {
        self.uptime = uptime
    }

    func add(_ field: WritableKeyPath<Counts, Int>) {
        lock.lock()
        counts[keyPath: field] += 1
        lock.unlock()
    }

    var line: String {
        lock.lock()
        defer { lock.unlock() }
        return counts.line
    }

    /// Run one encoder step and return how long it took, in milliseconds.
    func timed(_ step: () -> Void) -> Int {
        let began = uptime()
        lock.lock()
        since = began
        lock.unlock()
        step()
        lock.lock()
        since = nil
        lock.unlock()
        return Int((uptime() - began) * 1000)
    }

    /// How long the step that is running now has taken (0 = none runs).
    var blockedMs: Int {
        lock.lock()
        defer { lock.unlock() }
        return since.map { Int((uptime() - $0) * 1000) } ?? 0
    }
}

/// An encoder step over this is logged; over the second it ends the stream.
let ENCODER_SLOW_MS = 250
let ENCODER_STALL_MS = 2000
let STREAM_COUNTS_EVERY: TimeInterval = 5

/// The 5-second counts, only where the daemon's live-video diagnostics are on.
let LIVE_DEBUG_ENV = "TENTACLE_LIVE_DEBUG"
