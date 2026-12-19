import CoreGraphics
import Foundation

/// Live video of a LEASED window (docs/feat/live-lv1c.md): one registry, keyed by
/// the lease token, of streams that each pair LV1b's sidecar with LV1a's
/// pipeline.
///
/// The binding (§7 «a stream exists only inside a live lease, on that lease's
/// window»):
/// * the window comes from the TOKEN, never from the request;
/// * `stillLeased` is `latch.lookup(token)` still a `lease` on that same window
///   (OD-C8), asked by the pipeline before every step, so no frame is encoded
///   after the lease dies whatever TS does;
/// * every latch end (`disarm`, `stopAll`, `tick`) also calls `stop` here — the
///   prompt path; the per-frame check is the guarantee.

/// One stream's two halves, as the registry drives them. The real one is a
/// `SidecarBridge` + `StreamPipeline`; tests inject a fake.
protocol LiveStreamHandle: AnyObject {
    /// Hand the offer to the sidecar (`bridge.start(offer:)`).
    func start(offer: String)
    /// LV4: the same, with our relay's ICE servers (empty = LV1's frame).
    func start(offer: String, ice: [IceServer])
    /// live-video-hd: the same, naming the sidecar's estimator ceiling (HD only).
    func start(offer: String, ice: [IceServer], maxBps: Int?)
    /// Start capture (`pipeline.start()`); `false` = it is not running (a stop
    /// landed first).
    func startCapture() async throws -> Bool
    /// Idempotent: stops the pipeline, whose `onStop` stops the sidecar.
    func stop()
}

extension LiveStreamHandle {
    /// A handle without TURN support (a test fake) forwards the offer alone.
    func start(offer: String, ice: [IceServer]) { start(offer: offer) }
    /// A handle that cannot raise the estimator ceiling (a test fake) ignores it.
    func start(offer: String, ice: [IceServer], maxBps: Int?) { start(offer: offer, ice: ice) }
}

/// What a handle reports, each at most in this order; `onEnd` / `onEncoderStop`
/// may both fire (either side ending ends the other).
struct LiveStreamCallbacks {
    var onAnswer: (String) -> Void
    var onConnected: () -> Void
    var onVisibility: (StreamVisibility) -> Void
    var onEnd: (SidecarEnd) -> Void
    /// `sidecarDetail`: the sidecar had already failed with this detail (its end
    /// stops the encoder before `onEnd` arrives); nil = the encoder stopped first.
    var onEncoderStop: (_ sidecarDetail: String?) -> Void
    /// live-video-hd: the profile name and encoded size the encoder ended up with.
    var onFormat: (String, Int, Int) -> Void = { _, _, _ in }
    /// One short line for the helper's log: numbers and codes, never a title.
    var onTrace: (String) -> Void = { _ in }
}

protocol LiveStreamFactory {
    /// The sidecar exists (the probe's `stream`; `unsupported` otherwise).
    var available: Bool { get }
    func make(
        token: String,
        window: CGWindowID,
        stillLeased: @escaping () -> Bool,
        callbacks: LiveStreamCallbacks
    ) -> LiveStreamHandle
    /// live-video-hd: the same, with the named profile.
    func make(
        token: String,
        window: CGWindowID,
        profile: StreamProfile,
        stillLeased: @escaping () -> Bool,
        callbacks: LiveStreamCallbacks
    ) -> LiveStreamHandle
}

extension LiveStreamFactory {
    /// A factory without profiles (a test fake) streams auto.
    func make(
        token: String,
        window: CGWindowID,
        profile: StreamProfile,
        stillLeased: @escaping () -> Bool,
        callbacks: LiveStreamCallbacks
    ) -> LiveStreamHandle {
        make(token: token, window: window, stillLeased: stillLeased, callbacks: callbacks)
    }
}

/// How long `stream_start` waits for the sidecar's answer (OD-C4: spawn +
/// `hello` ≤ 3 s, gathering ≤ 2 s; TS aborts at 8 s).
let STREAM_ANSWER_TIMEOUT: TimeInterval = 6

final class LiveStreams: @unchecked Sendable {
    private struct Entry {
        let token: String
        let handle: LiveStreamHandle
        /// Set by an explicit stop before the handle stops: the `stopped` event's reason.
        var endReason: String?
        /// What failed, when this side knew before the handle stopped (`capture`);
        /// wins over the detail of whichever end then arrives.
        var detail: String?
        /// A superseded stream (latest start wins) or a start that failed before
        /// its answer: ends without an event (TS already knows, or a newer
        /// stream owns the token).
        var silent = false
    }

    private let lock = NSLock()
    private let latch: ActionLatch
    /// feat/desktop-live-view-manual: the person's view latch. A stream may be
    /// bound to a `lease` in `latch` OR a `view` in this one — never to a `once`.
    private let viewLatch: ActionLatch?
    private let factory: LiveStreamFactory
    private let emit: (DesktopEvent) -> Void
    private let windowExists: (String) -> Bool
    private let answerTimeout: TimeInterval
    /// One line into the helper's stderr (helper.log), for an end that has no event.
    private let note: (String) -> Void
    /// The ordered life of a stream, one short line per event, with the time in
    /// milliseconds and WHO asked for each stop. Never a window title or owner.
    private let trace: (String) -> Void
    /// Every stream not yet ended, by generation.
    private var entries: [Int: Entry] = [:]
    /// The live generation of each token.
    private var current: [String: Int] = [:]
    private var generation = 0
    /// `stream_stop` for a token with no stream yet: a start that began before
    /// it refuses to adopt (requests run concurrently, so a stop may overtake).
    private var tombstones: [String: Int] = [:]
    private var seq = 0
    /// The indicator's refresh (the status menu's «Live view on a phone»).
    var onChange: (() -> Void)?

    init(
        latch: ActionLatch,
        factory: LiveStreamFactory,
        emit: @escaping (DesktopEvent) -> Void,
        windowExists: @escaping (String) -> Bool = { windowFact($0) != nil },
        answerTimeout: TimeInterval = STREAM_ANSWER_TIMEOUT,
        note: @escaping (String) -> Void = { line in
            FileHandle.standardError.write(Data((line + "\n").utf8))
        },
        viewLatch: ActionLatch? = nil,
        trace: @escaping (String) -> Void = { line in
            let stamp = ISO8601DateFormatter()
            stamp.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
            FileHandle.standardError.write(Data("\(stamp.string(from: Date())) helper live \(line)\n".utf8))
        }
    ) {
        self.trace = trace
        self.note = note
        self.latch = latch
        self.viewLatch = viewLatch
        self.factory = factory
        self.emit = emit
        self.windowExists = windowExists
        self.answerTimeout = answerTimeout
    }

    /// Is any stream running or starting (the status menu's line)?
    var isActive: Bool {
        lock.lock()
        defer { lock.unlock() }
        return !current.isEmpty
    }

    /// Start a stream of the token's window and return the sidecar's SDP answer.
    /// `preflight` is the desktop-usable check (`requireUsableDesktop`).
    func start(
        token: String, offer: String, ice: [IceServer] = [], preflight: () throws -> Void = {}
    ) async throws -> String {
        try await startStream(token: token, offer: offer, ice: ice, quality: nil, preflight: preflight)
            .answer
    }

    /// `start` with the named quality (live-video-hd); also reports the profile
    /// the stream was started with (`"auto"` or `"hd"`).
    func startStream(
        token: String, offer: String, ice: [IceServer] = [], quality: String?,
        preflight: () throws -> Void = {}
    ) async throws -> (answer: String, quality: String) {
        let profile = streamProfile(quality)
        let startSeq = nextSeq()
        trace("start-request profile=\(profile.name)")
        // 1–2: a live LEASE token with a window; a `once` token is refused.
        let latch = self.latch
        let viewLatch = self.viewLatch
        // A lease in the acting latch, or a person's view in the view latch.
        let holder = { () -> ArmedToken? in
            if let lease = latch.lookup(token), lease.isLease { return lease }
            if let view = viewLatch?.lookup(token), view.isView { return view }
            return nil
        }
        guard let armed = holder(),
              let windowString = armed.window, let window = CGWindowID(windowString)
        else {
            throw HelperError(code: FailureCode.notArmed, message: "no lease armed for that token")
        }
        // 3–5
        guard windowExists(windowString) else {
            throw HelperError(code: FailureCode.noSuchWindow, message: "window \(windowString) is gone")
        }
        try preflight()
        guard factory.available else {
            throw HelperError(code: FailureCode.unsupported, message: "no media sidecar")
        }
        let stillLeased = { () -> Bool in
            guard let held = holder() else { return false }
            return held.window == windowString
        }
        let answer = OneShot<AnswerOutcome>()
        var gen = 0
        let callbacks = LiveStreamCallbacks(
            onAnswer: { sdp in answer.resolve(.answer(sdp)) },
            onConnected: { [weak self] in
                self?.trace("gen=\(gen) sidecar-connected")
                self?.connected(gen)
            },
            onVisibility: { [weak self] visibility in self?.visibility(gen, visibility) },
            onEnd: { [weak self] end in
                self?.trace("gen=\(gen) stop-by=sidecar-end \(end)")
                guard case let .failed(detail) = end else {
                    answer.resolve(.ended(nil))
                    self?.finish(gen, fallback: nil)
                    return
                }
                answer.resolve(.ended(detail))
                self?.finish(gen, fallback: StreamEventReason.failed, detail: detail)
            },
            onEncoderStop: { [weak self] sidecarDetail in
                self?.trace("gen=\(gen) stop-by=pipeline cause=\(sidecarDetail ?? "none") leased=\(stillLeased())")
                answer.resolve(.ended(sidecarDetail))
                self?.finish(
                    gen, fallback: stillLeased() ? StreamEventReason.failed : StreamEventReason.leaseEnded,
                    // Every end the pipeline decides carries its cause. «encoder» was
                    // the old default, and it was wrong for a capture failure.
                    detail: sidecarDetail ?? "unknown"
                )
            },
            onFormat: { [weak self] name, w, h in self?.format(gen, name, w, h) },
            onTrace: { [weak self] line in self?.trace("gen=\(gen) \(line)") }
        )
        // 6–7, under the lock: the latest start wins; a stop that overtook this
        // start (tombstone) or a lease that ended meanwhile adopts nothing.
        let handle = factory.make(
            token: token, window: window, profile: profile, stillLeased: stillLeased,
            callbacks: callbacks
        )
        let superseded: LiveStreamHandle?
        do {
            (gen, superseded) = try register(
                token: token, handle: handle, startSeq: startSeq, stillLeased: stillLeased
            )
        } catch {
            // Never adopted: nothing started, nothing to report (gen 0 has no entry).
            handle.stop()
            throw error
        }
        if superseded != nil { trace("gen=\(gen) supersedes an earlier stream of the token") }
        superseded?.stop()
        onChange?()

        // 8: the answer, bounded; a timeout or an end first is `failed`.
        handle.start(offer: offer, ice: ice, maxBps: profile == .auto ? nil : profile.maxBps)
        let timeout = answerTimeout
        DispatchQueue.global().asyncAfter(deadline: .now() + timeout) { answer.resolve(.timeout) }
        let outcome = await answer.wait()
        guard case let .answer(sdp) = outcome, isCurrent(gen) else {
            // This end is silent (no event), so its cause goes to the log here.
            switch outcome {
            case .timeout: note("helper live start failed detail=answer-timeout")
            case let .ended(detail?): note("helper live start failed detail=\(detail)")
            default: break
            }
            stopGeneration(gen, silent: true)
            throw HelperError(code: FailureCode.internalError, message: "the live view did not start")
        }
        return (sdp, profile.name)
    }

    /// Does the token have a stream running?
    func isStreaming(token: String) -> Bool {
        lock.lock()
        defer { lock.unlock() }
        return current[token] != nil
    }

    /// Stop the token's stream (idempotent; no live token needed, OD-C5).
    /// `tombstone`: a `stream_stop` from TS, which must also refuse a start of
    /// this token still in flight.
    func stop(token: String, reason: String = StreamEventReason.stopped, tombstone: Bool = false) {
        lock.lock()
        guard let gen = current.removeValue(forKey: token), var entry = entries[gen] else {
            if tombstone {
                seq += 1
                tombstones[token] = seq
            }
            lock.unlock()
            return
        }
        if entry.endReason == nil { entry.endReason = reason }
        entries[gen] = entry
        lock.unlock()
        trace("gen=\(gen) stop-by=request reason=\(reason) tombstone=\(tombstone)")
        entry.handle.stop()
        onChange?()
    }

    func stopAll(reason: String = StreamEventReason.leaseEnded) {
        lock.lock()
        let tokens = Array(current.keys)
        lock.unlock()
        for token in tokens { stop(token: token, reason: reason) }
    }

    // MARK: - private

    private enum AnswerOutcome {
        case answer(String)
        case ended(String?)
        case timeout
    }

    /// Adopt `handle` as the token's stream, or refuse: a `stream_stop` that
    /// overtook this start (tombstone newer than `startSeq`), or a lease that
    /// ended meanwhile. Returns the new generation and the superseded handle.
    private func register(
        token: String,
        handle: LiveStreamHandle,
        startSeq: Int,
        stillLeased: () -> Bool
    ) throws -> (Int, LiveStreamHandle?) {
        lock.lock()
        defer { lock.unlock() }
        if let tomb = tombstones.removeValue(forKey: token), tomb > startSeq {
            throw HelperError(code: FailureCode.stopped, message: "stopped before it started")
        }
        guard stillLeased() else {
            throw HelperError(code: FailureCode.notArmed, message: "the lease ended")
        }
        generation += 1
        var superseded: LiveStreamHandle?
        if let old = current[token], var oldEntry = entries[old] {
            oldEntry.silent = true
            entries[old] = oldEntry
            superseded = oldEntry.handle
        }
        current[token] = generation
        entries[generation] = Entry(token: token, handle: handle)
        return (generation, superseded)
    }

    private func nextSeq() -> Int {
        lock.lock()
        defer { lock.unlock() }
        seq += 1
        return seq
    }

    private func isCurrent(_ gen: Int) -> Bool {
        lock.lock()
        defer { lock.unlock() }
        guard let entry = entries[gen] else { return false }
        return current[entry.token] == gen
    }

    private func stopGeneration(_ gen: Int, silent: Bool) {
        trace("gen=\(gen) stop-by=start-failed silent=\(silent)")
        lock.lock()
        guard var entry = entries[gen] else {
            lock.unlock()
            return
        }
        if silent { entry.silent = true }
        entries[gen] = entry
        if current[entry.token] == gen { current.removeValue(forKey: entry.token) }
        lock.unlock()
        entry.handle.stop()
        onChange?()
    }

    /// 9: capture starts only once a peer exists (OD-C3).
    private func connected(_ gen: Int) {
        guard let handle = handleIfCurrent(gen) else { return }
        Task {
            let running: Bool
            var detail = "capture"
            self.trace("gen=\(gen) capture-start")
            do {
                running = try await handle.startCapture()
                self.trace("gen=\(gen) capture-started running=\(running)")
            } catch {
                detail = captureCause(error)
                self.trace("gen=\(gen) capture-start-error \(detail)")
                running = false
            }
            if !running { self.endFailed(gen, detail: detail) }
        }
    }

    private func endFailed(_ gen: Int, detail: String) {
        trace("gen=\(gen) stop-by=capture-not-running")
        lock.lock()
        guard var entry = entries[gen] else {
            lock.unlock()
            return
        }
        if entry.endReason == nil {
            entry.endReason = StreamEventReason.failed
            entry.detail = detail
        }
        entries[gen] = entry
        if current[entry.token] == gen { current.removeValue(forKey: entry.token) }
        lock.unlock()
        entry.handle.stop()
        // A pipeline that never armed reports no `onStop`: end it here too.
        finish(gen, fallback: StreamEventReason.failed)
        onChange?()
    }

    private func handleIfCurrent(_ gen: Int) -> LiveStreamHandle? {
        lock.lock()
        defer { lock.unlock() }
        guard let entry = entries[gen], current[entry.token] == gen else { return nil }
        return entry.handle
    }

    private func visibility(_ gen: Int, _ visibility: StreamVisibility) {
        lock.lock()
        let token = entries[gen].flatMap { current[$0.token] == gen ? $0.token : nil }
        lock.unlock()
        guard let token else { return }
        switch visibility {
        case .visible:
            emit(DesktopEvent(event: DesktopEvent.stream, token: token, state: StreamEventState.visible))
        case let .hidden(reason):
            let text = reason == .screenLocked ? StreamEventReason.screenLocked : StreamEventReason.windowHidden
            emit(
                DesktopEvent(
                    event: DesktopEvent.stream, token: token, reason: text, state: StreamEventState.hidden
                )
            )
        }
    }

    /// live-video-hd: what the encoder really runs, for the CURRENT generation only.
    private func format(_ gen: Int, _ quality: String, _ width: Int, _ height: Int) {
        lock.lock()
        let token = entries[gen].flatMap { current[$0.token] == gen ? $0.token : nil }
        lock.unlock()
        guard let token else { return }
        emit(
            DesktopEvent(
                event: DesktopEvent.stream, token: token, state: StreamEventState.format,
                quality: quality, width: width, height: height
            )
        )
    }

    /// The ONE end of a generation: the first caller emits (unless silent).
    private func finish(_ gen: Int, fallback: String?, detail: String? = nil) {
        lock.lock()
        guard let entry = entries.removeValue(forKey: gen) else {
            lock.unlock()
            return
        }
        if current[entry.token] == gen { current.removeValue(forKey: entry.token) }
        lock.unlock()
        // Either side ending ends the other (idempotent).
        entry.handle.stop()
        onChange?()
        guard !entry.silent else { return }
        let reason = entry.endReason ?? fallback ?? StreamEventReason.stopped
        if reason == StreamEventReason.failed {
            // The cause reaches the helper log too, not only the wire event.
            note("helper live stop failed detail=\(entry.detail ?? detail ?? "unknown")")
        }
        emit(
            DesktopEvent(
                event: DesktopEvent.stream, token: entry.token, reason: reason, state: StreamEventState.stopped,
                detail: reason == StreamEventReason.failed ? entry.detail ?? detail : nil
            )
        )
    }
}

/// Lets the pipeline's own `onStop` read the pipeline that owns it. Weak: the pipeline
/// keeps `onStop`, so a strong one would keep every stopped pipeline alive for good.
final class PipelineBox: @unchecked Sendable {
    weak var pipeline: StreamPipeline?
}

/// A value set once, awaited once (the first `resolve` wins, and says so).
final class OneShot<Value>: @unchecked Sendable {
    private let lock = NSLock()
    private var value: Value?
    private var waiter: CheckedContinuation<Value, Never>?

    @discardableResult
    func resolve(_ next: Value) -> Bool {
        lock.lock()
        guard value == nil else {
            lock.unlock()
            return false
        }
        value = next
        let pending = waiter
        waiter = nil
        lock.unlock()
        pending?.resume(returning: next)
        return true
    }

    func wait() async -> Value {
        await withCheckedContinuation { continuation in
            lock.lock()
            if let value {
                lock.unlock()
                continuation.resume(returning: value)
                return
            }
            waiter = continuation
            lock.unlock()
        }
    }
}

// MARK: - the real halves

/// The sidecar beside this helper + the pipeline (LV1b bridge contract).
struct SidecarStreamFactory: LiveStreamFactory {
    var executable: String? = ownSidecarPath()

    var available: Bool {
        guard let executable else { return false }
        return FileManager.default.isExecutableFile(atPath: executable)
    }

    func make(
        token: String,
        window: CGWindowID,
        stillLeased: @escaping () -> Bool,
        callbacks: LiveStreamCallbacks
    ) -> LiveStreamHandle {
        make(token: token, window: window, profile: .auto, stillLeased: stillLeased, callbacks: callbacks)
    }

    func make(
        token: String,
        window: CGWindowID,
        profile: StreamProfile,
        stillLeased: @escaping () -> Bool,
        callbacks: LiveStreamCallbacks
    ) -> LiveStreamHandle {
        SidecarLiveStream(
            executable: executable ?? "", token: token, window: window, profile: profile,
            stillLeased: stillLeased, callbacks: callbacks
        )
    }
}

final class SidecarLiveStream: LiveStreamHandle {
    private let bridge: SidecarBridge
    private let pipeline: StreamPipeline

    init(
        executable: String,
        token: String,
        window: CGWindowID,
        profile: StreamProfile = .auto,
        stillLeased: @escaping () -> Bool,
        callbacks: LiveStreamCallbacks
    ) {
        // 1. the bridge with its events
        let bridge = SidecarBridge(
            executable: executable,
            events: SidecarEvents(
                onAnswer: { sdp, _, _ in callbacks.onAnswer(sdp) },
                onConnected: callbacks.onConnected,
                onEnd: callbacks.onEnd
            ),
            stderr: STDERR_FILENO
        )
        let owner = PipelineBox()
        // 2. the pipeline: sink → bridge.send, onStop → bridge.encoderStopped
        let pipeline = StreamPipeline(
            token: token,
            window: window,
            profile: profile,
            stillLeased: stillLeased,
            sink: { unit in bridge.send(unit) },
            onVisibility: callbacks.onVisibility,
            onFormat: callbacks.onFormat,
            onStop: {
                // Read before `encoderStopped`: that stops the sidecar.
                let detail = bridge.failureDetail ?? owner.pipeline?.stopCause
                bridge.encoderStopped()
                callbacks.onEncoderStop(detail)
            },
            onTrace: callbacks.onTrace
        )
        // 3. bind (the caller then starts with the offer)
        owner.pipeline = pipeline
        bridge.bind(pipeline)
        self.bridge = bridge
        self.pipeline = pipeline
    }

    func start(offer: String) { bridge.start(offer: offer) }
    func start(offer: String, ice: [IceServer]) { bridge.start(offer: offer, ice: ice) }
    func start(offer: String, ice: [IceServer], maxBps: Int?) {
        bridge.start(offer: offer, ice: ice, maxBps: maxBps)
    }

    func startCapture() async throws -> Bool {
        try await pipeline.start()
        return pipeline.isRunning
    }

    func stop() { pipeline.stop() }
}
