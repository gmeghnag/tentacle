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

struct StreamAccessUnit: Equatable {
    var token: String
    /// Annex-B: start codes, SPS/PPS before every IDR.
    var data: Data
    var isKeyframe: Bool
    var pts: CMTime
}

/// One window's live pipeline. Not started until `start()` succeeds; every
/// failure leaves nothing running (no capture, no encoder, no power assertion).
final class StreamPipeline: NSObject, SCStreamOutput, SCStreamDelegate, @unchecked Sendable {
    private let token: String
    private let windowID: CGWindowID
    private let targetBitrate: Int
    private let maxEdge: Int
    private let stillLeased: () -> Bool
    private let sink: (StreamAccessUnit) -> Void
    private let onVisibility: (StreamVisibility) -> Void
    private let clock: () -> TimeInterval
    private let onScreenCheck: (CGWindowID) -> Bool
    private let lockedCheck: () -> Bool

    private let queue = DispatchQueue(label: "tentacle.live-stream")
    private let scaler = PixelScaler()
    private var stream: SCStream?
    private var encoders: [Int: VideoEncoder] = [:]
    private var assertion: IOPMAssertionID = 0
    private var keyframe = KeyframeState()
    private var visibility: StreamVisibility = .visible
    /// When the last frame WITH PIXELS (`complete`) arrived: the watchdog's
    /// staleness counts from here, so a run of `idle` frames is still «no pixels».
    private var lastPixelsAt: TimeInterval = 0
    private var lastSubmitAt: TimeInterval = 0
    private var lastStatus: StreamFrameStatus = .complete
    private var timer: DispatchSourceTimer?
    private var lastBuffer: CVPixelBuffer?
    private var fullSize: CGSize = .zero
    private var firstFrame = true
    private var stopped = false

    init(
        token: String,
        window: CGWindowID,
        targetBitrate: Int = STREAM_TARGET_BITRATE,
        maxEdge: Int = STREAM_MAX_EDGE,
        stillLeased: @escaping () -> Bool,
        sink: @escaping (StreamAccessUnit) -> Void,
        onVisibility: @escaping (StreamVisibility) -> Void,
        clock: @escaping () -> TimeInterval = { ProcessInfo.processInfo.systemUptime },
        onScreen: @escaping (CGWindowID) -> Bool = windowOnScreen,
        locked: @escaping () -> Bool = screenLocked
    ) {
        self.token = token
        self.windowID = window
        self.targetBitrate = targetBitrate
        self.maxEdge = maxEdge
        self.stillLeased = stillLeased
        self.sink = sink
        self.onVisibility = onVisibility
        self.clock = clock
        self.onScreenCheck = onScreen
        self.lockedCheck = locked
        keyframe = KeyframeState(qpFloor: STREAM_START_QP_FLOOR)
        super.init()
    }

    var isRunning: Bool { stream != nil && !stopped }

    /// Bind the stream to the token's window and start capturing. Throws
    /// `no_such_window` (gone), `no_permission` (Screen Recording revoked) or
    /// `internal` (no hardware encoder, capture refused) with nothing left behind.
    func start() async throws {
        let content: SCShareableContent
        do {
            content = try await SCShareableContent.excludingDesktopWindows(
                true, onScreenWindowsOnly: false
            )
        } catch {
            throw captureFailure(error)
        }
        guard let target = content.windows.first(where: { $0.windowID == windowID }) else {
            throw HelperError(code: FailureCode.noSuchWindow, message: "window \(windowID) is gone")
        }
        let size = targetPixelSize(frame: target.frame, maxEdge: maxEdge)
        fullSize = size
        guard encoder(scale: 1, size: size) != nil else {
            throw HelperError(
                code: FailureCode.internalError,
                message: "no hardware H.264 encoder"
            )
        }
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
        // Ready before the first frame can land on `queue`.
        stopped = false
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
        self.stream = stream
        // The tick: the watchdog must also run when the OS stops delivering
        // (a minimised window gets no frames at all), and a static window gets
        // its constant-rate repeat from here.
        let timer = DispatchSource.makeTimerSource(queue: queue)
        timer.schedule(deadline: .now(), repeating: .milliseconds(1000 / STREAM_FPS))
        timer.setEventHandler { [weak self] in self?.tick() }
        timer.resume()
        self.timer = timer
        preventDisplaySleep()
    }

    /// Idempotent: every stop path (lease end, watchdog `stopped`, sidecar gone,
    /// the helper quitting) may call it.
    func stop() {
        guard !stopped else { return }
        stopped = true
        timer?.cancel()
        timer = nil
        let stream = self.stream
        self.stream = nil
        queue.async { [weak self] in
            guard let self else { return }
            stream?.stopCapture { _ in }
            self.encoders.values.forEach { $0.invalidate() }
            self.encoders.removeAll()
            self.lastBuffer = nil
        }
        allowDisplaySleep()
    }

    /// A peer asked for a keyframe (a PLI/FIR, forwarded by LV1b's sidecar). The
    /// next submitted frame is an IDR, unless one just went out.
    func requestKeyframe() {
        queue.async { [weak self] in
            // Hidden: nothing is encoded; the resume IDR covers the request.
            guard let self, !self.stopped, self.visibility == .visible else { return }
            guard self.stillLeased() else {
                self.stop()
                return
            }
            let now = self.clock()
            let (decision, next) = keyframeDecision(
                .keyframeRequest, state: self.keyframe, targetBitrate: self.targetBitrate, now: now
            )
            self.keyframe = next
            guard decision.forceIdr, let buffer = self.lastBuffer else { return }
            self.submit(buffer, decision: decision, at: now)
        }
    }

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

    /// The tick carries no frame: it reports `idle` (no new pixels), except that
    /// a `suspended`/`stopped` stream stays so until the OS says otherwise.
    private func tick() {
        let status: StreamFrameStatus = lastStatus == .suspended || lastStatus == .stopped
            ? lastStatus : .idle
        step(status: status, pixels: nil)
    }

    /// One decision, always on `queue`: a delivered frame or a tick.
    private func step(status: StreamFrameStatus, pixels: CVPixelBuffer?) {
        guard !stopped else { return }
        // No frame is encoded after the token dies: the token's own lease is the
        // authority, checked before anything else.
        guard stillLeased() else {
            stop()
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
            key, state: keyframe, targetBitrate: targetBitrate, now: now
        )
        keyframe = next
        submit(buffer, decision: decision, at: now)
    }

    private func submit(_ buffer: CVPixelBuffer, decision: KeyframeDecision, at now: TimeInterval) {
        guard !stopped, stillLeased() else {
            stop()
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
        guard !stopped else { return }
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
        assertion = created == kIOReturnSuccess ? id : 0
    }

    private func allowDisplaySleep() {
        guard assertion != 0 else { return }
        IOPMAssertionRelease(assertion)
        assertion = 0
    }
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
