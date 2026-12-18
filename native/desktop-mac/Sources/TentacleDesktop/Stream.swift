import CoreMedia
import CoreVideo
import Foundation
import IOKit.pwr_mgt
import ScreenCaptureKit
import VideoToolbox

/// Live frames of ONE leased window, encoded on the helper's side
/// (docs/feat/live-lv1.md LV1a steps 1/3/5). Stack (b): an `SCStream` on the
/// token's window, one VideoToolbox session per resolution, Annex-B access units
/// handed to `sink` — LV1b puts the pion sidecar's socket there, so this file has
/// no wire and no peer.
///
/// Two rules it must never lose, both from premise A / OD4:
/// * the filter is the TOKEN's window (`desktopIndependentWindow`), never a
///   display filter;
/// * `stillLeased` is asked before EVERY submit (and before a repeat), so no
///   frame is encoded after the token died — enforcement lives where the pixels
///   are, not in the daemon.

let STREAM_FPS = 30
let STREAM_QUEUE_DEPTH = 6
/// The default target: E9's 6 Mbit/s measurement, the bitrate the IDR budget is
/// computed against until LV1b's GCC says otherwise.
let STREAM_TARGET_BITRATE = 6_000_000
/// The range a peer's bandwidth estimate may move the target in (LV1b).
let STREAM_MIN_BITRATE = 1_000_000
let STREAM_MAX_BITRATE = 6_000_000

struct StreamAccessUnit: Equatable {
    var token: String
    /// Annex-B: start codes, SPS/PPS before every IDR.
    var data: Data
    var isKeyframe: Bool
    var pts: CMTime
}

/// The start/stop handshake (docs/feat/live-lv1.md Review #2). `start()` awaits
/// ScreenCaptureKit, and `stop()` may land anywhere in the middle — LV1c calls
/// it from the lease latch's thread, the watchdog calls it from `queue`. So
/// «is this pipeline stopped?», the capture handle it adopted, its tick timer and
/// its `NoDisplaySleep` assertion live behind ONE lock: a `startCapture()` that
/// finishes after `stop()` adopts NOTHING (capture stopped by the caller, no
/// timer, no assertion), and the first `stop()` is the only one that tears
/// anything down.
///
/// Generic over the capture handle so the race is unit-tested with no screen
/// capture and no TCC grant (`StreamLifecycleTests`).
final class StreamLifecycle<Handle: AnyObject>: @unchecked Sendable {
    /// Idle = never armed (nothing runs yet), running = `start()` owns it,
    /// stopped = a `stop()` landed. Idle and stopped are kept apart because a
    /// stop that lands BEFORE `start()` must NOT be cleared by its `arm()`
    /// (Review round 2): the stop is recorded, and the later `arm()` refuses.
    private enum Stage { case idle, running, stopped }

    private let lock = NSLock()
    private var stage: Stage = .idle
    private var handle: Handle?
    private var tick: DispatchSourceTimer?
    private var assertion: IOPMAssertionID = 0

    /// Called by `start()` at its ENTRY point, BEFORE its first await: from here
    /// `stop()` can win. `false` = a stop already landed (before or during
    /// `start()`), so the caller starts nothing and adopts nothing.
    @discardableResult
    func arm() -> Bool {
        lock.lock()
        defer { lock.unlock() }
        guard stage == .idle else { return false }
        stage = .running
        return true
    }

    /// Idle counts as stopped: nothing runs before `arm()`.
    var isStopped: Bool {
        lock.lock()
        defer { lock.unlock() }
        return stage != .running
    }

    var isRunning: Bool {
        lock.lock()
        defer { lock.unlock() }
        return handle != nil && stage == .running
    }

    /// True exactly ONCE, so every stop path stays idempotent and two of them can
    /// never both stop the capture. `idle` counts: a stop that lands before
    /// `start()` is RECORDED (and so refuses the later `arm()`), not dropped.
    func markStopped() -> Bool {
        lock.lock()
        defer { lock.unlock() }
        guard stage != .stopped else { return false }
        stage = .stopped
        return true
    }

    /// Adopt the capture `startCapture()` produced. `false` = `stop()` landed
    /// during the await: the caller stops it itself and starts nothing else.
    func adopt(_ started: Handle) -> Bool {
        lock.lock()
        defer { lock.unlock() }
        guard stage == .running else { return false }
        handle = started
        return true
    }

    /// Adopt the tick timer. `false` = already stopped: cancel it yourself.
    func adopt(tick timer: DispatchSourceTimer) -> Bool {
        lock.lock()
        defer { lock.unlock() }
        guard stage == .running else { return false }
        tick = timer
        return true
    }

    /// Adopt the power assertion. `false` = already stopped: release it yourself.
    func adopt(assertion id: IOPMAssertionID) -> Bool {
        lock.lock()
        defer { lock.unlock() }
        guard stage == .running else { return false }
        assertion = id
        return true
    }

    /// Everything `stop()` must release, taken exactly once.
    func takeResources() -> (handle: Handle?, timer: DispatchSourceTimer?, assertion: IOPMAssertionID) {
        lock.lock()
        defer { lock.unlock() }
        let taken = (handle, tick, assertion)
        handle = nil
        tick = nil
        assertion = 0
        return taken
    }
}

/// One window's live pipeline. Not started until `start()` succeeds; every
/// failure leaves nothing running (no capture, no encoder, no power assertion).
final class StreamPipeline: NSObject, SCStreamOutput, SCStreamDelegate, @unchecked Sendable {
    private let token: String
    private let windowID: CGWindowID
    /// Written only on `queue` (`setTargetBitrate`).
    private var targetBitrate: Int
    private let onStop: () -> Void
    private var maxEdge: Int
    /// The profile ACTUALLY applied (an encoder that refuses the HD size steps
    /// down to `.auto`). Written in `start()` before capture begins; read via
    /// `appliedProfile`. The `stream_start` reply names the REQUESTED profile
    /// (sent before `start()` runs); `onFormat` then reports what was really
    /// applied as a `stream` event (state `format`), which the phone shows.
    private var profile: StreamProfile
    private let stillLeased: () -> Bool
    private let sink: (StreamAccessUnit) -> Void
    private let onVisibility: (StreamVisibility) -> Void
    /// Called once from `start()` with the profile name and size the encoder
    /// really settled on (so the phone never shows «HD» over an auto stream).
    private let onFormat: (String, Int, Int) -> Void
    private let clock: () -> TimeInterval
    private let onScreenCheck: (CGWindowID) -> Bool
    private let lockedCheck: () -> Bool

    private let queue = DispatchQueue(label: "tentacle.live-stream")
    private let scaler = PixelScaler()
    /// The capture handle, the tick timer, the power assertion and «stopped».
    /// Internal (not private) so its handshake is unit-tested without a capture.
    let lifecycle = StreamLifecycle<SCStream>()
    private var encoders: [Int: VideoEncoder] = [:]
    private var keyframe = KeyframeState()
    private var visibility: StreamVisibility = .visible
    /// When the last frame WITH PIXELS (`complete`) arrived: the watchdog's
    /// staleness counts from here, so a run of `idle` frames is still «no pixels».
    private var lastPixelsAt: TimeInterval = 0
    private var lastSubmitAt: TimeInterval = 0
    private var lastStatus: StreamFrameStatus = .complete
    private var lastBuffer: CVPixelBuffer?
    private var fullSize: CGSize = .zero
    private var firstFrame = true

    init(
        token: String,
        window: CGWindowID,
        targetBitrate: Int? = nil,
        maxEdge: Int? = nil,
        profile: StreamProfile = .auto,
        stillLeased: @escaping () -> Bool,
        sink: @escaping (StreamAccessUnit) -> Void,
        onVisibility: @escaping (StreamVisibility) -> Void,
        onFormat: @escaping (String, Int, Int) -> Void = { _, _, _ in },
        onStop: @escaping () -> Void = {},
        clock: @escaping () -> TimeInterval = { ProcessInfo.processInfo.systemUptime },
        onScreen: @escaping (CGWindowID) -> Bool = windowOnScreen,
        locked: @escaping () -> Bool = screenLocked
    ) {
        self.token = token
        self.windowID = window
        self.targetBitrate = targetBitrate ?? profile.targetBps
        self.maxEdge = maxEdge ?? profile.maxEdge
        self.profile = profile
        self.stillLeased = stillLeased
        self.sink = sink
        self.onVisibility = onVisibility
        self.onFormat = onFormat
        self.onStop = onStop
        self.clock = clock
        self.onScreenCheck = onScreen
        self.lockedCheck = locked
        keyframe = KeyframeState(qpFloor: profile.startQpFloor)
        super.init()
    }

    var isRunning: Bool { lifecycle.isRunning }

    /// Bind the stream to the token's window and start capturing. Throws
    /// `no_such_window` (gone), `no_permission` (Screen Recording revoked) or
    /// `internal` (no hardware encoder, capture refused) with nothing left behind.
    func start() async throws {
        // The stage is armed at the ENTRY point, before any await. Review round
        // 2: arming after `SCShareableContent` let a `stop()` that landed during
        // that await be overwritten by `arm()`, so a non-lease stop (LV1c
        // `stream_stop`, LV1b's sidecar gone) was lost and capture, the tick and
        // `NoDisplaySleep` all started anyway. `false` = a stop already landed:
        // nothing may be created after it.
        guard lifecycle.arm() else { return }
        let content: SCShareableContent
        do {
            content = try await SCShareableContent.excludingDesktopWindows(
                true, onScreenWindowsOnly: false
            )
        } catch {
            throw captureFailure(error)
        }
        // …and a `stop()` that landed during that await: no capture is created.
        guard !lifecycle.isStopped else { return }
        guard let target = content.windows.first(where: { $0.windowID == windowID }) else {
            throw HelperError(code: FailureCode.noSuchWindow, message: "window \(windowID) is gone")
        }
        var size = streamPixelSize(frame: target.frame, maxEdge: maxEdge)
        fullSize = size
        if encoder(scale: 1, size: size) == nil, profile != .auto {
            // The HD size is refused: retry at the HD fallback edge, then at
            // auto, and report what was applied (`appliedProfile`).
            let fallback = streamPixelSize(frame: target.frame, maxEdge: profile.fallbackEdge)
            if encoder(scale: 1, size: fallback) != nil {
                size = fallback
            } else {
                profile = .auto
                maxEdge = profile.maxEdge
                targetBitrate = profile.targetBps
                keyframe = KeyframeState(qpFloor: profile.startQpFloor)
                size = streamPixelSize(frame: target.frame, maxEdge: maxEdge)
                _ = encoder(scale: 1, size: size)
            }
            fullSize = size
        }
        guard encoders[100] != nil else {
            throw HelperError(
                code: FailureCode.internalError,
                message: "no hardware H.264 encoder"
            )
        }
        // What the encoder ACTUALLY runs: the HD fallback edge is still the HD
        // profile, but an auto step-down is not (`profile` was reset above).
        onFormat(profile.name, Int(size.width), Int(size.height))
        let configuration = SCStreamConfiguration()
        configuration.width = Int(size.width)
        configuration.height = Int(size.height)
        configuration.showsCursor = true
        configuration.scalesToFit = false
        configuration.pixelFormat = kCVPixelFormatType_420YpCbCr8BiPlanarVideoRange
        configuration.minimumFrameInterval = CMTime(value: 1, timescale: CMTimeScale(STREAM_FPS))
        configuration.queueDepth = STREAM_QUEUE_DEPTH
        let filter = SCContentFilter(desktopIndependentWindow: target)
        let stream = SCStream(filter: filter, configuration: configuration, delegate: self)
        // Ready before the first frame can land on `queue` (`start()` armed the
        // stage at its entry, so `stop()` can win the handshake from here on).
        firstFrame = true
        visibility = .visible
        lastPixelsAt = clock()
        lastSubmitAt = lastPixelsAt
        do {
            try stream.addStreamOutput(self, type: .screen, sampleHandlerQueue: queue)
            try await stream.startCapture()
        } catch {
            encoders.values.forEach { $0.invalidate() }
            encoders.removeAll()
            throw captureFailure(error)
        }
        // `stop()` may have landed while `startCapture()` was awaited: then the
        // capture is stopped HERE and nothing else is taken — no tick timer, no
        // power assertion (Review #2: both used to leak past `stop()` forever).
        guard lifecycle.adopt(stream) else {
            stream.stopCapture { _ in }
            return
        }
        // The tick: the watchdog must also run when the OS stops delivering
        // (a minimised window gets no frames at all), and a static window gets
        // its constant-rate repeat from here.
        let timer = DispatchSource.makeTimerSource(queue: queue)
        timer.schedule(deadline: .now(), repeating: .milliseconds(1000 / STREAM_FPS))
        timer.setEventHandler { [weak self] in self?.tick() }
        timer.resume()
        guard lifecycle.adopt(tick: timer) else {
            timer.cancel()
            return
        }
        preventDisplaySleep()
    }

    /// Idempotent, and callable from ANY thread (the lease latch's, `queue`, the
    /// OS's): every stop path (lease end, watchdog `stopped`, sidecar gone, a
    /// capture stream that died, the helper quitting) may call it.
    func stop() { stop(cause: nil) }

    /// Why the pipeline ended, from the first stop that won (nil = asked from
    /// outside: a lease end, a `stream_stop`, the sidecar going away). Written
    /// before `onStop` fires, so the owner can read it there.
    var stopCause: String? {
        causeLock.lock()
        defer { causeLock.unlock() }
        return cause
    }
    private let causeLock = NSLock()
    private var cause: String?

    private func stop(cause: String?) {
        guard lifecycle.markStopped() else { return }
        causeLock.lock()
        self.cause = cause
        causeLock.unlock()
        // Taken exactly once, so a second stop path can neither stop a capture
        // that is already gone nor release an assertion twice.
        let taken = lifecycle.takeResources()
        taken.timer?.cancel()
        if taken.assertion != 0 { IOPMAssertionRelease(taken.assertion) }
        queue.async { [weak self] in
            guard let self else { return }
            taken.handle?.stopCapture { _ in }
            self.encoders.values.forEach { $0.invalidate() }
            self.encoders.removeAll()
            self.lastBuffer = nil
        }
        // Once, by the winner above — a stop before `start()` included.
        onStop()
    }

    /// A peer asked for a keyframe (a PLI/FIR, forwarded by LV1b's sidecar). The
    /// next submitted frame is an IDR, unless one just went out.
    func requestKeyframe() {
        queue.async { [weak self] in
            // Hidden: nothing is encoded; the resume IDR covers the request.
            guard let self, !self.lifecycle.isStopped, self.visibility == .visible else { return }
            guard self.stillLeased() else {
                self.stop(cause: "lease")
                return
            }
            let now = self.clock()
            let (decision, next) = keyframeDecision(
                .keyframeRequest, state: self.keyframe, targetBitrate: self.targetBitrate, now: now,
                halfResSeconds: self.profile.halfResSeconds
            )
            self.keyframe = next
            guard decision.forceIdr, let buffer = self.lastBuffer else { return }
            self.submit(buffer, decision: decision, at: now)
        }
    }

    /// The peer's bandwidth estimate (LV1b's sidecar): clamped, then applied to
    /// every live encoder. The IDR budget follows, since the policy reads the
    /// same value. Callable from any thread.
    func setTargetBitrate(_ bps: Int) {
        queue.async { [weak self] in
            guard let self else { return }
            self.targetBitrate = min(max(bps, self.profile.minBps), self.profile.maxBps)
            for (percent, encoder) in self.encoders {
                encoder.setBitrate(self.bitrate(for: Double(percent) / 100))
            }
        }
    }

    /// The target the keyframe policy is using. Never call it from `queue`.
    var policyTargetBitrate: Int { queue.sync { targetBitrate } }

    /// The profile in force (after `start()`: what the encoder really accepted).
    var appliedProfile: StreamProfile { profile }

    // MARK: - SCStreamOutput

    func stream(
        _ stream: SCStream,
        didOutputSampleBuffer sampleBuffer: CMSampleBuffer,
        of type: SCStreamOutputType
    ) {
        guard type == .screen else { return }
        let status = frameStatus(sampleBuffer)
        // Only a `complete` frame carries new pixels (`idle` has no image buffer).
        let pixels = status == .complete ? CMSampleBufferGetImageBuffer(sampleBuffer) : nil
        step(status: status, pixels: pixels)
    }

    // MARK: - SCStreamDelegate

    /// The capture stream died under us (Screen Recording revoked, the display
    /// reconfigured, the window destroyed). Without this the pipeline kept
    /// reporting «visible» off its own repeat timer and re-encoded one frozen
    /// frame at 30 fps for as long as the helper lived, `NoDisplaySleep` held
    /// (docs/feat/live-lv1.md Review #3): a stream that cannot deliver pixels is
    /// stopped, not streamed.
    func stream(_ stream: SCStream, didStopWithError error: Error) {
        captureStopped(error)
    }

    /// The one teardown for a capture that stopped under us: `stop()` from any
    /// thread is safe, and the heavy part of it lands on `queue`. Internal, and
    /// not inline in the delegate, because no test can make the OS stop a real
    /// `SCStream` on demand.
    func captureStopped(_ error: Error? = nil) {
        stop(cause: captureCause(error))
    }

    /// The tick carries no frame: it reports `idle` (no new pixels), except that
    /// a `suspended`/`stopped` stream stays so until the OS says otherwise.
    private func tick() {
        let status: StreamFrameStatus = lastStatus == .suspended || lastStatus == .stopped
            ? lastStatus : .idle
        step(status: status, pixels: nil)
    }

    /// One decision, always on `queue`: a delivered frame or a tick.
    private func step(status: StreamFrameStatus, pixels: CVPixelBuffer?) {
        guard !lifecycle.isStopped else { return }
        // No frame is encoded after the token dies: the token's own lease is the
        // authority, checked before anything else.
        guard stillLeased() else {
            stop(cause: "lease")
            return
        }
        let now = clock()
        if let pixels {
            lastBuffer = pixels
            lastPixelsAt = now
        }
        lastStatus = status
        let stale = Int(((now - lastPixelsAt) * 1000).rounded())
        // The OS lookups matter only once pixels are stale; skip them otherwise.
        let asking = stale >= STREAM_HIDDEN_AFTER_MS
        let facts = StreamFacts(
            current: visibility,
            msSinceLastFrame: stale,
            windowOnScreen: asking ? onScreenCheck(windowID) : true,
            screenLocked: asking ? lockedCheck() : false,
            lastFrameStatus: status
        )
        switch streamWatchdog(facts) {
        case let .hidden(reason):
            visibility = .hidden(reason)
            onVisibility(.hidden(reason))
        case .visible:
            visibility = .visible
            onVisibility(.visible)
            encodeLast(.resume, at: now)
        case .noChange:
            guard visibility == .visible else { return }
            let sinceSubmit = Int(((now - lastSubmitAt) * 1000).rounded())
            if pixels != nil {
                encodeLast(.frame, at: now)
            } else if streamRepeatDue(visibility, msSinceLastSubmit: sinceSubmit, fps: STREAM_FPS) {
                // A static window is quiet, not hidden: re-submit the last frame
                // so the receiver's buffers stay fed (the LG rule).
                encodeLast(.frame, at: now)
            }
        }
    }

    // MARK: - encoding

    /// Encode the last frame with pixels; the very first one is the stream's start.
    private func encodeLast(_ event: StreamKeyEvent, at now: TimeInterval) {
        guard let buffer = lastBuffer else { return }
        let key: StreamKeyEvent = firstFrame ? .start : event
        firstFrame = false
        let (decision, next) = keyframeDecision(
            key, state: keyframe, targetBitrate: targetBitrate, now: now,
            halfResSeconds: profile.halfResSeconds
        )
        keyframe = next
        submit(buffer, decision: decision, at: now)
    }

    private func submit(_ buffer: CVPixelBuffer, decision: KeyframeDecision, at now: TimeInterval) {
        guard !lifecycle.isStopped, stillLeased() else {
            stop(cause: "lease")
            return
        }
        let scale = decision.scale
        guard let source = scaler.scale(buffer, to: scale), let encoder = encoderFor(scale: scale)
        else { return }
        lastSubmitAt = now
        let pts = CMTime(value: Int64((now * 1000).rounded()), timescale: 1000)
        // The floor is raised just before the forced IDR and removed by the
        // encoder before the next ordinary frame, never left installed.
        encoder.encode(
            source, pts: pts, forceIdr: decision.forceIdr, qpFloor: decision.qpFloor
        ) { [weak self] unit in
            // VT calls back on its own thread: the policy state and the sink
            // live on `queue` (serial, so access units keep their order).
            self?.queue.async { [weak self] in self?.deliver(unit) }
        }
    }

    private func deliver(_ unit: VideoEncoder.AccessUnit) {
        // An access unit that was in flight when the token died is not sent.
        guard !lifecycle.isStopped else { return }
        let measured = keyframeDecision(
            .accessUnit(bytes: unit.data.count, keyframe: unit.isKeyframe),
            state: keyframe,
            targetBitrate: targetBitrate,
            now: clock()
        )
        keyframe = measured.1
        sink(StreamAccessUnit(token: token, data: unit.data, isKeyframe: unit.isKeyframe, pts: unit.pts))
    }

    /// One encoder per resolution: a scale change is a new SPS, and a fresh
    /// session is the honest way to get one (the alternative — VT re-emitting a
    /// format change — is what E9 showed to be unreliable).
    private func encoderFor(scale: Double) -> VideoEncoder? {
        let key = Int((scale * 100).rounded())
        if let existing = encoders[key] { return existing }
        let size = scaledSize(fullSize, scale: scale)
        return encoder(scale: scale, size: size)
    }

    @discardableResult
    private func encoder(scale: Double, size: CGSize) -> VideoEncoder? {
        let key = Int((scale * 100).rounded())
        if let existing = encoders[key] { return existing }
        guard let made = VideoEncoder(size: size, bitrate: bitrate(for: scale), fps: STREAM_FPS)
        else { return nil }
        encoders[key] = made
        return made
    }

    /// The half-res start spends fewer bytes because it has fewer pixels, so its
    /// share of the bitrate is proportionally smaller (the budget is what
    /// matters, not the peak).
    private func bitrate(for scale: Double) -> Int {
        guard scale < 1 else { return targetBitrate }
        return max(1, Int(Double(targetBitrate) * scale * scale))
    }

    // MARK: - power

    private func preventDisplaySleep() {
        var id: IOPMAssertionID = 0
        let reason = "Tentacle is streaming a window to a paired device" as CFString
        let created = IOPMAssertionCreateWithName(
            kIOPMAssertionTypeNoDisplaySleep as CFString,
            IOPMAssertionLevel(kIOPMAssertionLevelOn),
            reason,
            &id
        )
        guard created == kIOReturnSuccess, id != 0 else { return }
        // `stop()` may have won between the adopt above and here: then the
        // assertion is released at once rather than held by nothing.
        if !lifecycle.adopt(assertion: id) { IOPMAssertionRelease(id) }
    }
}

/// The size a live stream captures and encodes at: `targetPixelSize`, each edge
/// rounded DOWN to even. A window of 505.5 pt on a 2x display is 1011 px high; 4:2:0
/// video (the capture's 420v and the encoder's H.264) has chroma at half the edge,
/// and `scaledSize` already rounds to even for the same reason.
func streamPixelSize(frame: CGRect, maxEdge: Int, scale: Double? = nil) -> CGSize {
    let size = targetPixelSize(frame: frame, maxEdge: maxEdge, scale: scale)
    return CGSize(
        width: Double(max(2, Int(size.width) & ~1)), height: Double(max(2, Int(size.height) & ~1))
    )
}

/// The stop detail of a capture the OS ended: `capture-<code>` (the sign of an
/// NSError code is dropped; the detail alphabet has no `_`/space), or plain
/// `capture-stopped` when there is no error to name.
func captureCause(_ error: Error?) -> String {
    guard let error else { return "capture-stopped" }
    return "capture-\(abs((error as NSError).code))"
}

// MARK: - the OS facts the watchdog decides on

/// Is the window on screen (any Space, any layer)? `optionOnScreenOnly` already
/// leaves out a minimised or other-Space window.
func windowOnScreen(_ windowID: CGWindowID) -> Bool {
    let options: CGWindowListOption = [.optionOnScreenOnly, .excludeDesktopElements]
    guard let raw = CGWindowListCopyWindowInfo(options, kCGNullWindowID) as? [[String: Any]]
    else { return true }
    return raw.contains { row in
        (row[kCGWindowNumber as String] as? NSNumber)?.uint32Value == windowID
    }
}

/// The screen-locked fact, from the same dictionary the probe reads
/// (`Probe.swift`), so there is one reading of the session and not two.
func screenLocked() -> Bool {
    sessionFacts(CGSessionCopyCurrentDictionary() as? [String: Any]).screenLocked
}

/// `SCStream`'s frame status, as the watchdog's own type.
func frameStatus(_ sampleBuffer: CMSampleBuffer) -> StreamFrameStatus {
    guard
        let attachments = CMSampleBufferGetSampleAttachmentsArray(
            sampleBuffer, createIfNecessary: false
        ) as? [[SCStreamFrameInfo: Any]],
        let raw = attachments.first?[.status] as? Int,
        let status = SCFrameStatus(rawValue: raw)
    else { return .unknown }
    return streamFrameStatus(status)
}

func streamFrameStatus(_ status: SCFrameStatus) -> StreamFrameStatus {
    switch status {
    case .complete: return .complete
    case .idle: return .idle
    case .blank: return .blank
    case .suspended: return .suspended
    case .stopped: return .stopped
    case .started: return .started
    @unknown default: return .unknown
    }
}

/// The size a scale means: `1` is the capture size, `0.5` half edge (never 0).
func scaledSize(_ size: CGSize, scale: Double) -> CGSize {
    guard scale > 0, scale < 1 else { return size }
    // H.264 wants even dimensions: an odd edge costs a row of pixels for nothing.
    func even(_ value: Double) -> Int { max(2, Int((value * scale).rounded()) & ~1) }
    return CGSize(width: even(size.width), height: even(size.height))
}

/// Rescale a capture buffer to the encoder's size. A no-op when sizes already
/// match (the common case), a `VTPixelTransferSession` otherwise — so the two
/// resolutions share one capture and never a session.
final class PixelScaler {
    private var session: VTPixelTransferSession?
    private var pool: [String: CVPixelBuffer] = [:]

    func scale(_ buffer: CVPixelBuffer, to scale: Double) -> CVPixelBuffer? {
        let width = CVPixelBufferGetWidth(buffer)
        let height = CVPixelBufferGetHeight(buffer)
        guard scale > 0, scale < 1 else { return buffer }
        let size = scaledSize(CGSize(width: width, height: height), scale: scale)
        let target = CGSize(width: size.width, height: size.height)
        guard Int(target.width) != width || Int(target.height) != height else { return buffer }
        if session == nil {
            var made: VTPixelTransferSession?
            guard VTPixelTransferSessionCreate(allocator: nil, pixelTransferSessionOut: &made)
                == noErr
            else { return nil }
            session = made
        }
        let key = "\(Int(target.width))x\(Int(target.height))"
        let destination: CVPixelBuffer
        if let reused = pool[key] {
            destination = reused
        } else {
            var made: CVPixelBuffer?
            let attributes: [CFString: Any] = [
                kCVPixelBufferPixelFormatTypeKey: kCVPixelFormatType_420YpCbCr8BiPlanarVideoRange,
                kCVPixelBufferIOSurfacePropertiesKey: [:] as [CFString: Any],
                kCVPixelBufferWidthKey: Int(target.width),
                kCVPixelBufferHeightKey: Int(target.height),
            ]
            guard CVPixelBufferCreate(
                nil, Int(target.width), Int(target.height),
                kCVPixelFormatType_420YpCbCr8BiPlanarVideoRange,
                attributes as CFDictionary, &made
            ) == kCVReturnSuccess, let made else { return nil }
            pool[key] = made
            destination = made
        }
        guard let session, VTPixelTransferSessionTransferImage(session, from: buffer, to: destination)
            == noErr
        else { return nil }
        return destination
    }
}

// MARK: - the encoder

/// ONE `VTCompressionSession` with E1b's settings (docs/eval/desktop-live-video.md
/// `:289-301`) and the keyframe rules applied through `KeyframePolicy`.
///
/// `DataRateLimits` is deliberately NOT set: E9 measured VT accepting it
/// (`status=0`) and ignoring it for keyframes in low-latency mode. Bytes out are
/// what `KeyframeBudgetTests` measures, never a property's status.
final class VideoEncoder {
    struct AccessUnit {
        var data: Data
        var isKeyframe: Bool
        var pts: CMTime
    }

    private(set) var size: CGSize
    private(set) var bitrate: Int
    private let fps: Int
    private var session: VTCompressionSession?
    private(set) var missing = false

    init?(size: CGSize, bitrate: Int, fps: Int) {
        guard size.width >= 2, size.height >= 2 else { return nil }
        self.size = size
        self.bitrate = bitrate
        self.fps = fps
        var made: VTCompressionSession?
        let specification: [CFString: Any] = [
            kVTVideoEncoderSpecification_RequireHardwareAcceleratedVideoEncoder: true,
            kVTVideoEncoderSpecification_EnableLowLatencyRateControl: true,
        ]
        let source: [CFString: Any] = [
            kCVPixelBufferPixelFormatTypeKey: kCVPixelFormatType_420YpCbCr8BiPlanarVideoRange,
            kCVPixelBufferIOSurfacePropertiesKey: [:] as [CFString: Any],
        ]
        let created = VTCompressionSessionCreate(
            allocator: nil,
            width: Int32(size.width),
            height: Int32(size.height),
            codecType: kCMVideoCodecType_H264,
            encoderSpecification: specification as CFDictionary,
            imageBufferAttributes: source as CFDictionary,
            compressedDataAllocator: nil,
            outputCallback: nil,
            refcon: nil,
            compressionSessionOut: &made
        )
        guard created == noErr, let made else { return nil }
        session = made
        configure()
        VTCompressionSessionPrepareToEncodeFrames(made)
    }

    deinit { invalidate() }

    private func configure() {
        set(kVTCompressionPropertyKey_RealTime, kCFBooleanTrue)
        set(kVTCompressionPropertyKey_AllowFrameReordering, kCFBooleanFalse)
        set(kVTCompressionPropertyKey_ProfileLevel, kVTProfileLevel_H264_ConstrainedBaseline_AutoLevel)
        set(kVTCompressionPropertyKey_AverageBitRate, bitrate as CFNumber)
        set(kVTCompressionPropertyKey_ExpectedFrameRate, fps as CFNumber)
        // No periodic keyframes: an IDR comes from `KeyframePolicy`, never a timer.
        set(kVTCompressionPropertyKey_MaxKeyFrameInterval, Int32.max as CFNumber)
        set(kVTCompressionPropertyKey_MaxKeyFrameIntervalDuration, 0 as CFNumber)
    }

    private func set(_ key: CFString, _ value: CFTypeRef?) {
        guard let session, let value else { return }
        VTSessionSetProperty(session, key: key, value: value)
    }

    /// The floor installed for the last forced IDR, if any.
    private var installedFloor: Int?

    /// `nil` (or 0) removes the floor. Never call it from an output handler:
    /// `VTSessionSetProperty` on the session that is delivering the frame blocks
    /// (measured, E10) — `encode` installs and restores the floor itself.
    private func setQpFloor(_ qp: Int?) {
        let floor = (qp ?? 0) > 0 ? qp : nil
        guard floor != installedFloor else { return }
        installedFloor = floor
        set(kVTCompressionPropertyKey_MinAllowedFrameQP, (floor ?? 0) as CFNumber)
    }

    func setBitrate(_ bps: Int) {
        guard bps != bitrate else { return }
        bitrate = bps
        set(kVTCompressionPropertyKey_AverageBitRate, bps as CFNumber)
    }

    @discardableResult
    func encode(
        _ buffer: CVPixelBuffer,
        pts: CMTime,
        forceIdr: Bool,
        qpFloor: Int? = nil,
        onAccessUnit: @escaping (AccessUnit) -> Void
    ) -> Bool {
        guard let session else { return false }
        // The floor lives for the forced IDR only: installed just before it, and
        // removed before the next ordinary frame (the IDR's output is out by then
        // — the real-time session has no reordering and no lookahead).
        setQpFloor(forceIdr ? qpFloor : nil)
        var properties: [CFString: Any] = [:]
        if forceIdr { properties[kVTEncodeFrameOptionKey_ForceKeyFrame] = kCFBooleanTrue as Any }
        let status = VTCompressionSessionEncodeFrame(
            session,
            imageBuffer: buffer,
            presentationTimeStamp: pts,
            duration: CMTime(value: 1, timescale: CMTimeScale(fps)),
            frameProperties: properties as CFDictionary,
            infoFlagsOut: nil
        ) { [weak self] status, flags, sampleBuffer in
            guard let self, status == noErr, !flags.contains(.frameDropped),
                let sampleBuffer,
                let unit = self.annexB(sampleBuffer)
            else { return }
            onAccessUnit(unit)
        }
        return status == noErr
    }

    func completeFrames() {
        guard let session else { return }
        VTCompressionSessionCompleteFrames(session, untilPresentationTimeStamp: .invalid)
    }

    func invalidate() {
        guard let session else { return }
        VTCompressionSessionCompleteFrames(session, untilPresentationTimeStamp: .invalid)
        VTCompressionSessionInvalidate(session)
        self.session = nil
    }

    /// AVCC → Annex-B, with SPS/PPS ahead of every IDR: the sidecar and every
    /// WebRTC receiver can parse it without the format description.
    private func annexB(_ sample: CMSampleBuffer) -> AccessUnit? {
        guard let format = CMSampleBufferGetFormatDescription(sample),
            let block = CMSampleBufferGetDataBuffer(sample)
        else { return nil }
        var length = 0
        var pointer: UnsafeMutablePointer<Int8>?
        guard
            CMBlockBufferGetDataPointer(
                block, atOffset: 0, lengthAtOffsetOut: nil, totalLengthOut: &length,
                dataPointerOut: &pointer
            ) == noErr, let pointer
        else { return nil }
        let bytes = UnsafeRawPointer(pointer).assumingMemoryBound(to: UInt8.self)

        var headerLength: Int32 = 4
        var parameterSetCount = 0
        var parameterSets: [Data] = []
        if CMVideoFormatDescriptionGetH264ParameterSetAtIndex(
            format, parameterSetIndex: 0, parameterSetPointerOut: nil, parameterSetSizeOut: nil,
            parameterSetCountOut: &parameterSetCount, nalUnitHeaderLengthOut: &headerLength
        ) == noErr {
            for index in 0..<parameterSetCount {
                var setPointer: UnsafePointer<UInt8>?
                var setSize = 0
                if CMVideoFormatDescriptionGetH264ParameterSetAtIndex(
                    format, parameterSetIndex: index, parameterSetPointerOut: &setPointer,
                    parameterSetSizeOut: &setSize, parameterSetCountOut: nil,
                    nalUnitHeaderLengthOut: nil
                ) == noErr, let setPointer {
                    parameterSets.append(Data(bytes: setPointer, count: setSize))
                }
            }
        }
        let prefix = max(1, Int(headerLength))
        var offset = 0
        var isKeyframe = false
        var units: [Data] = []
        while offset + prefix <= length {
            var nalSize = 0
            for index in 0..<prefix { nalSize = (nalSize << 8) | Int(bytes[offset + index]) }
            offset += prefix
            guard nalSize > 0, offset + nalSize <= length else { return nil }
            if bytes[offset] & 0x1F == 5 { isKeyframe = true }
            units.append(Data(bytes: bytes.advanced(by: offset), count: nalSize))
            offset += nalSize
        }
        var out = Data()
        if isKeyframe {
            for set in parameterSets {
                out.append(contentsOf: [0, 0, 0, 1])
                out.append(set)
            }
        }
        for unit in units {
            out.append(contentsOf: [0, 0, 0, 1])
            out.append(unit)
        }
        return AccessUnit(
            data: out,
            isKeyframe: isKeyframe,
            pts: CMSampleBufferGetPresentationTimeStamp(sample)
        )
    }
}
