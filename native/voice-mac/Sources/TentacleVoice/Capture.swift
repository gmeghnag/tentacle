import AVFoundation
import CoreAudio
import Foundation

/// Microphone capture (docs/feat/voice-dictation.md §2; v2 in docs/feat/voice-mac-engine.md).
///
/// **The engine owns a dedicated THREAD, and that is load-bearing.** Measured on
/// this Mac (V1's scratch, `audiothread3.swift` vs `pool2.swift`): an
/// `AVAudioEngine` created on a cooperative-pool thread loses its audio entirely
/// when the pool is busy. The same engine on its own `Thread`, pumping a run loop,
/// kept 105 % of realtime under 16 pool-saturating tasks. So this class starts one
/// thread, creates the engine there, and never touches it from anywhere else.
///
/// **v2 capture is an `AVAudioSinkNode`, not `installTap`** (C1: with voice
/// processing on, a tap delivers fixed 100 ms blocks and ignores `bufferSize`; a
/// sink node delivers 11.6 ms blocks). The IO-thread block only copies channel 0
/// into a preallocated `SampleRing`; a serial drain queue turns the ring into the
/// take (`native`), the 32 ms level windows and the barge-in observer. Voice
/// processing AGC is OFF (C1: -7 dB echo residual, -9 dB floor).
///
/// The engine runs only between `start` and `stop`/`unlisten`, so the orange mic
/// indicator is honest.
public final class Capture {
    /// What the capture produced for one dictation.
    public struct Result {
        public let samples: [Float]
        public let sampleRate: Double
        public let device: String
        /// The take at the DEVICE's rate, as captured: the live path feeds its
        /// unfed tail to the analyzer (docs/feat/voice-live-transcript.md).
        public let native: [Float]
        public let nativeRate: Double
    }

    /// One analysis window is at least this long (V1's tap gave ~93 ms; the sink
    /// node gives 11.6 ms blocks, aggregated so `vad` stays a modest cadence).
    static let windowMs = 32

    private let lock = NSLock()
    private var native: [Float] = []
    private var nativeRate: Double = 44100
    private var threadDbfs: Double = -160
    /// One analysis window's worth of audio time, with the level it measured.
    private var windows: [(ms: Int, dbfs: Double)] = []
    private var winFrames = 0
    private var winSumSq = 0.0
    private var winBuf: [Float] = []

    private let ring = SampleRing(capacity: 48000 * 4)
    private let drainQueue = DispatchQueue(label: "tentacle-voice.drain")
    private var drainTimer: DispatchSourceTimer?

    /// Half-duplex: while this returns true the drained audio is DISCARDED.
    public var muted: () -> Bool = { false }
    /// Every analysis window, on the drain queue (the barge-in gate lives here).
    public var onWindow: ((Int, Double, Double) -> Void)?
    /// A route/VP notice: `(reason, vp, output)`.
    public var onRoute: ((String, Bool, String) -> Void)?
    /// A failure with no request to hang on (the route could not be restored).
    public var onError: ((HelperError) -> Void)?
    /// The speaker's player node, attached to the SAME engine (the AEC reference).
    public var playerNode: AVAudioPlayerNode?
    public private(set) var voiceProcessingActive = false

    private var wantVoiceProcessing = true
    private var thread: Thread?
    private var engine: AVAudioEngine?
    private var observer: NSObjectProtocol?
    /// True between `start` and `stop`/`unlisten`. The engine outlives `stop`
    /// (the player node lives on it), so this — not `engine != nil` — is what a
    /// configuration change must consult: rebuilding an idle engine would turn
    /// the mic on with no listen.
    private var capturingFlag = false

    /// What an `AVAudioEngineConfigurationChange` should do. Pure, so the guard
    /// that keeps an idle capture's engine off is unit-tested.
    public enum RouteChangeAction: Equatable {
        case ignore
        case rebuild
    }

    public static func routeChangeAction(capturing: Bool, hasEngine: Bool) -> RouteChangeAction {
        capturing && hasEngine ? .rebuild : .ignore
    }

    /// True while the mic is open (the orange dot is honest).
    public var isCapturing: Bool {
        lock.lock()
        defer { lock.unlock() }
        return capturingFlag
    }

    private var bluetoothFlag = false

    /// True while the input route is a Bluetooth headset (VP off, output in the ears).
    public var bluetoothRoute: Bool {
        lock.lock()
        defer { lock.unlock() }
        return bluetoothFlag
    }

    private func setBluetooth(_ value: Bool) {
        lock.lock()
        bluetoothFlag = value
        lock.unlock()
    }

    private func setCapturing(_ value: Bool) {
        lock.lock()
        capturingFlag = value
        lock.unlock()
    }

    public init() {}

    /// The level of the last analysis window, in dBFS (for the strip's meter).
    public var lastDbfs: Double {
        lock.lock()
        defer { lock.unlock() }
        return threadDbfs
    }

    /// The windows captured since the last call, each with its duration in AUDIO
    /// time. The protocol loop turns them into `vad` lines, so the TUI's elapsed
    /// clock and `voice.maxSeconds` cap count HEARD audio rather than wall time.
    public func drainWindows() -> [(ms: Int, dbfs: Double)] {
        lock.lock()
        defer { lock.unlock() }
        let out = windows
        windows = []
        return out
    }

    /// The device rate of the take in progress (the live resampler's source).
    public var currentNativeRate: Double {
        lock.lock()
        defer { lock.unlock() }
        return nativeRate
    }

    /// The take's native samples from `index` on — what the live analyzer has
    /// not been fed yet. A copy of the NEW part only.
    public func nativeSince(_ index: Int) -> [Float] {
        lock.lock()
        defer { lock.unlock() }
        guard index < native.count else { return [] }
        return Array(native[max(0, index)...])
    }

    /// The input device's name, for `listening{device}`.
    public private(set) var deviceName: String = "default"

    /// Ask for microphone access if it was never decided. Returns false when it
    /// is denied or restricted — the caller sends `mic_denied`, never a silent
    /// empty transcript (F1).
    public static func ensureAuthorized() async -> Bool {
        switch AVCaptureDevice.authorizationStatus(for: .audio) {
        case .authorized:
            return true
        case .notDetermined:
            return await AVCaptureDevice.requestAccess(for: .audio)
        case .denied, .restricted:
            return false
        @unknown default:
            return false
        }
    }

    /// Start capturing. Throws when no input exists (`no_input`) or, after the
    /// VP-off retry, the route cannot be opened (`route_lost`).
    public func start(voiceProcessing: Bool, preferredInput: String) throws {
        deviceName = Self.currentInputName(preferred: preferredInput)
        wantVoiceProcessing = voiceProcessing
        ensureThread()
        if engine?.isRunning != true {
            try bringUp(reason: nil)
        }
        setCapturing(true)
        resetTake()
        startDrain()
    }

    private func resetTake() {
        lock.lock()
        native = []
        windows = []
        winFrames = 0
        winSumSq = 0
        winBuf = []
        lock.unlock()
    }

    private func startDrain() {
        guard drainTimer == nil else { return }
        let timer = DispatchSource.makeTimerSource(queue: drainQueue)
        timer.schedule(deadline: .now(), repeating: .milliseconds(10))
        timer.setEventHandler { [weak self] in self?.drainOnce() }
        timer.resume()
        drainTimer = timer
    }

    /// Ring -> take + windows + observer. On `drainQueue`.
    private func drainOnce() {
        let dropped = ring.takeDroppedNotice()
        if dropped > 0 { onRoute?("overrun", voiceProcessingActive, "") }
        let samples = ring.drain()
        if samples.isEmpty { return }
        if muted() {
            // Half-duplex: the assistant is speaking; its echo is not the user.
            lock.lock()
            winFrames = 0
            winSumSq = 0
            winBuf = []
            lock.unlock()
            return
        }
        consume(samples)
    }

    /// The thread + its run loop, once.
    private func ensureThread() {
        if thread != nil { return }
        let booted = DispatchSemaphore(value: 0)
        let audioThread = Thread { [weak self] in
            guard let self else { return }
            self.pending.loop = CFRunLoopGetCurrent()
            booted.signal()
            // Pump the run loop for this thread's whole life. Do NOT sleep here:
            // a parked thread is what starves the engine (`pool2.swift`). A run
            // loop with a LIVE source (a repeating timer) stays resident.
            let keepAlive = Timer(timeInterval: 0.05, repeats: true) { _ in self.pending.drain() }
            RunLoop.current.add(keepAlive, forMode: .default)
            RunLoop.current.add(keepAlive, forMode: .common)
            RunLoop.current.run()
        }
        audioThread.name = "tentacle-voice.audio"
        audioThread.stackSize = 4 << 20
        audioThread.start()
        booted.wait()
        thread = audioThread
    }

    /// Build + start a fresh engine ON the audio thread, falling back once to
    /// VP off (`-10875` on a Bluetooth input), reporting it as `route`.
    private func bringUp(reason: String?) throws {
        var failure: Error?
        onAudioThread { [self] in
            teardownEngine()
            var vp = wantVoiceProcessing
            let bluetooth = Self.inputIsBluetooth()
            setBluetooth(bluetooth)
            if vp, bluetooth {
                vp = false
                onRoute?("bluetooth_input", false, Self.outputName())
            }
            do {
                engine = try startedEngine(voiceProcessing: vp)
                voiceProcessingActive = vp
                if let reason { onRoute?(reason, vp, Self.outputName()) }
            } catch let noInput as HelperError where noInput == .noInput {
                failure = noInput
            } catch {
                guard vp else {
                    failure = HelperError.routeLost
                    return
                }
                // Voice processing could not start on this route: retry without it.
                teardownEngine()
                do {
                    engine = try startedEngine(voiceProcessing: false)
                    voiceProcessingActive = false
                    onRoute?("vp_unavailable", false, Self.outputName())
                } catch {
                    failure = HelperError.routeLost
                }
            }
        }
        if let failure { throw failure }
    }

    private func teardownEngine() {
        if let observer {
            NotificationCenter.default.removeObserver(observer)
            self.observer = nil
        }
        if let old = engine {
            old.stop()
            if let node = playerNode, node.engine === old { old.detach(node) }
        }
        engine = nil
    }

    /// Configure and START a new engine. On the audio thread.
    private func startedEngine(voiceProcessing: Bool) throws -> AVAudioEngine {
        let engine = AVAudioEngine()
        let input = engine.inputNode
        try input.setVoiceProcessingEnabled(voiceProcessing)
        if voiceProcessing {
            // C1: AGC off lowers the echo residual ~7 dB and the floor ~9 dB.
            input.isVoiceProcessingAGCEnabled = false
            if #available(macOS 14.0, *) {
                input.voiceProcessingOtherAudioDuckingConfiguration = .init(
                    enableAdvancedDucking: false,
                    duckingLevel: .min
                )
            }
        }
        let format = input.outputFormat(forBus: 0)
        guard format.sampleRate > 0, format.channelCount > 0 else {
            throw HelperError.noInput
        }
        lock.lock()
        nativeRate = format.sampleRate
        lock.unlock()
        let ring = self.ring
        let scratch = UnsafeMutablePointer<Float>.allocate(capacity: 16384)
        let sink = AVAudioSinkNode { _, frames, list in
            // IO thread: copy channel 0, nothing else (no allocation, no wait).
            let buffers = UnsafeMutableAudioBufferListPointer(UnsafeMutablePointer(mutating: list))
            guard let first = buffers.first, let data = first.mData else { return noErr }
            let channels = max(1, Int(first.mNumberChannels))
            let source = data.assumingMemoryBound(to: Float.self)
            let count = min(Int(frames), 16384)
            if channels == 1 {
                ring.write(source, count: count)
            } else {
                for index in 0..<count { scratch[index] = source[index * channels] }
                ring.write(scratch, count: count)
            }
            return noErr
        }
        engine.attach(sink)
        engine.connect(input, to: sink, format: format)
        if let node = playerNode {
            engine.attach(node)
            engine.connect(node, to: engine.mainMixerNode, format: nil)
        }
        engine.prepare()
        try engine.start()
        observer = NotificationCenter.default.addObserver(
            forName: .AVAudioEngineConfigurationChange, object: engine, queue: nil
        ) { [weak self] _ in self?.routeChanged() }
        return engine
    }

    /// An `AVAudioEngineConfigurationChange` (AirPods connected, a device went
    /// away): rebuild the engine on the audio thread and say so. NEVER a hang —
    /// the owner's 15 Nov run hung the V1 engine here.
    private func routeChanged() {
        // Async hop: the notification may fire on any thread, and `onAudioThread`
        // waits.
        pending.append { [self] in
            guard Self.routeChangeAction(capturing: isCapturing, hasEngine: engine != nil) == .rebuild
            else { return }
            onRoute?("config_change", voiceProcessingActive, Self.outputName())
            // Wait for the route to settle, rebuild, retry, then a clear error.
            rebuilder.routeChanged()
        }
        if let loop = pending.loop { CFRunLoopWakeUp(loop) }
    }

    /// Settle + retry policy (`RouteRebuilder`): its steps run on the audio thread.
    private lazy var rebuilder = RouteRebuilder(
        schedule: { [weak self] delay, work in
            DispatchQueue.global().asyncAfter(deadline: .now() + delay) {
                guard let self else { return }
                self.pending.append(work)
                if let loop = self.pending.loop { CFRunLoopWakeUp(loop) }
            }
        },
        attempt: { [weak self] in
            guard let self else { return }
            // A stop during the settle delay: the mic must stay off.
            guard Self.routeChangeAction(capturing: self.isCapturing, hasEngine: self.engine != nil) == .rebuild
            else { return }
            try self.bringUp(reason: nil)
            // The rebuild may have flipped VP (AirPods -> built-in, or the
            // `-10875` fallback): the last word on the route reports it.
            self.onRoute?("vp_change", self.voiceProcessingActive, Self.outputName())
        },
        onGaveUp: { [weak self] in self?.onError?(.routeLost) }
    )

    /// A queue of blocks the audio thread runs on its own run loop, plus the
    /// pointer needed to wake that run loop from another thread.
    private let pending = PendingBlocks()

    /// Run a synchronous block ON the audio thread and wait for it. If we already
    /// ARE the audio thread, run it inline (a rebuild from `routeChanged`).
    private func onAudioThread(_ block: @escaping () -> Void) {
        if Thread.current === thread {
            block()
            return
        }
        let done = DispatchSemaphore(value: 0)
        pending.append { block(); done.signal() }
        if let loop = pending.loop {
            CFRunLoopWakeUp(loop)
        }
        done.wait()
    }

    /// Append drained samples (channel 0, at the DEVICE's rate) to the take and
    /// cut them into >= 32 ms windows. On `drainQueue`.
    private func consume(_ samples: [Float]) {
        var fired: [(Int, Double, [Float])] = []
        lock.lock()
        native.append(contentsOf: samples)
        let rate = nativeRate
        let need = Int(rate * Double(Self.windowMs) / 1000)
        let wantAudio = onWindow != nil
        for value in samples {
            winSumSq += Double(value) * Double(value)
            if wantAudio { winBuf.append(value) }
            winFrames += 1
            if winFrames >= need {
                let dbfs = 20 * log10(max((winSumSq / Double(winFrames)).squareRoot(), 1e-8))
                // AUDIO time, from the count and the rate (a stalled pipe cannot
                // stretch the cap's clock).
                let ms = Int((Double(winFrames) / rate * 1000).rounded())
                windows.append((ms: ms, dbfs: dbfs))
                threadDbfs = dbfs
                fired.append((ms, dbfs, winBuf))
                winBuf = []
                winFrames = 0
                winSumSq = 0
            }
        }
        lock.unlock()
        // The voicing probability (the barge-in's speech gate) is computed off the lock.
        if let onWindow {
            for (ms, dbfs, audio) in fired {
                onWindow(ms, dbfs, VoiceActivity.probability(audio, rate: rate))
            }
        }
    }

    /// Stop capturing and hand back the whole take, resampled to 16 kHz mono.
    ///
    /// The ORDER matters: stopping the engine FIRST lets the audio thread finish
    /// the buffer it holds, so the tail reaches the take.
    public func stop() -> Result {
        setCapturing(false)
        if engine != nil {
            onAudioThread { [self] in engine?.stop() }
        }
        drainQueue.sync { drainOnce() }
        stopDrain()
        return takeResult()
    }

    /// The 10 ms drain timer only exists while audio flows: an idle helper must
    /// not wake every 10 ms forever (`start` re-arms it).
    private func stopDrain() {
        drainQueue.sync {
            drainTimer?.cancel()
            drainTimer = nil
        }
    }

    /// Hand back the take so far and keep the engine running (a continuous
    /// `listen` finishing one utterance).
    public func cut() -> Result {
        drainQueue.sync { drainOnce() }
        return takeResult()
    }

    private func takeResult() -> Result {
        lock.lock()
        let captured = native
        let rate = nativeRate
        native = []
        windows = []
        winFrames = 0
        winSumSq = 0
        winBuf = []
        lock.unlock()
        return Result(
            samples: Self.resample(captured, from: rate, to: 16000),
            sampleRate: 16000,
            device: deviceName,
            native: captured,
            nativeRate: rate
        )
    }

    /// True when the default input is a Bluetooth device (VP init fails there,
    /// `-10875`, and AirPods cancel echo acoustically anyway).
    static func inputIsBluetooth() -> Bool {
        var device = AudioObjectID(0)
        var size = UInt32(MemoryLayout<AudioObjectID>.size)
        var address = AudioObjectPropertyAddress(
            mSelector: kAudioHardwarePropertyDefaultInputDevice,
            mScope: kAudioObjectPropertyScopeGlobal, mElement: kAudioObjectPropertyElementMain)
        guard AudioObjectGetPropertyData(AudioObjectID(kAudioObjectSystemObject), &address, 0, nil, &size, &device) == noErr
        else { return false }
        var transport = UInt32(0)
        size = UInt32(MemoryLayout<UInt32>.size)
        address.mSelector = kAudioDevicePropertyTransportType
        guard AudioObjectGetPropertyData(device, &address, 0, nil, &size, &transport) == noErr else { return false }
        return transport == kAudioDeviceTransportTypeBluetooth
            || transport == kAudioDeviceTransportTypeBluetoothLE
    }

    /// The default output's name, for `route{output}`.
    static func outputName() -> String {
        var device = AudioObjectID(0)
        var size = UInt32(MemoryLayout<AudioObjectID>.size)
        var address = AudioObjectPropertyAddress(
            mSelector: kAudioHardwarePropertyDefaultOutputDevice,
            mScope: kAudioObjectPropertyScopeGlobal, mElement: kAudioObjectPropertyElementMain)
        guard AudioObjectGetPropertyData(AudioObjectID(kAudioObjectSystemObject), &address, 0, nil, &size, &device) == noErr
        else { return "" }
        var name: Unmanaged<CFString>?
        size = UInt32(MemoryLayout<Unmanaged<CFString>?>.size)
        address.mSelector = kAudioObjectPropertyName
        guard AudioObjectGetPropertyData(device, &address, 0, nil, &size, &name) == noErr,
              let value = name?.takeRetainedValue()
        else { return "" }
        return value as String
    }

    /// One linear-interpolating resample to 16 kHz mono. `AVAudioConverter` is
    /// higher quality but stateful; the recogniser is robust to this (S1's WER
    /// figures were measured through `AVAudioConverter`, and the resampled band
    /// is what the models see either way).
    static func resample(_ input: [Float], from source: Double, to target: Double) -> [Float] {
        if source == target || input.isEmpty { return input }
        let ratio = target / source
        let count = Int(Double(input.count) * ratio)
        guard count > 0 else { return [] }
        var out = [Float](repeating: 0, count: count)
        for index in 0..<count {
            let position = Double(index) / ratio
            let low = Int(position)
            let high = min(low + 1, input.count - 1)
            let t = Float(position - Double(low))
            out[index] = input[low] * (1 - t) + input[high] * t
        }
        return out
    }

    /// The Mac's current default input, as a name the strip can show.
    static func currentInputName(preferred: String) -> String {
        if preferred == "builtin" { return "built-in microphone" }
        return AVCaptureDevice.default(for: .audio)?.localizedName ?? "default input"
    }
}

/// Blocks waiting to run on the audio thread, with a pointer to its run loop so
/// another thread can wake it.
final class PendingBlocks: @unchecked Sendable {
    private let lock = NSLock()
    private var blocks: [() -> Void] = []
    private var storedLoop: CFRunLoop?

    var loop: CFRunLoop? {
        get { lock.lock(); defer { lock.unlock() }; return storedLoop }
        set { lock.lock(); storedLoop = newValue; lock.unlock() }
    }

    func append(_ block: @escaping () -> Void) {
        lock.lock()
        blocks.append(block)
        lock.unlock()
    }

    func drain() {
        lock.lock()
        let ready = blocks
        blocks = []
        lock.unlock()
        for block in ready { block() }
    }
}

/// The helper's own failures, mapped to wire codes by `main`.
public enum HelperError: Error, Equatable {
    case micDenied
    case noInput
    case modelsMissing(String)
    case modelLoadFailed(String)
    case sttFailed(String)
    case routeLost
    case badRequest(String)

    public var code: ErrorCode {
        switch self {
        case .micDenied: return .micDenied
        case .noInput: return .noInput
        case .modelsMissing: return .modelsMissing
        case .modelLoadFailed: return .modelLoadFailed
        case .sttFailed: return .sttFailed
        case .routeLost: return .routeLost
        case .badRequest: return .badRequest
        }
    }

    public var text: String {
        switch self {
        case .micDenied: return "microphone access was denied"
        case .noInput: return "no audio input device"
        case let .modelsMissing(what): return "missing model: \(what)"
        case let .modelLoadFailed(what): return "could not load the model: \(what)"
        case let .sttFailed(what): return "transcription failed: \(what)"
        case .routeLost: return "the audio route changed and could not be restored"
        case let .badRequest(what): return what
        }
    }
}
