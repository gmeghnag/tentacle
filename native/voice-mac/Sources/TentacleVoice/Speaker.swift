import AVFoundation
import Foundation

/// Speech out (docs/feat/voice-mac-engine.md "Speech out"): `AVSpeechSynthesizer.write`
/// buffers -> a player node on the SAME engine as the mic (so the voice-processing
/// IO unit has the TTS as its AEC reference) -> speakers.
///
/// The synthesizer and the player are behind two small seams so the state machine
/// (`Speaker`) is a unit test with fakes, no audio hardware.

public protocol SpeechSynth: AnyObject, Sendable {
    func hasVoice(_ lang: Language) -> Bool
    /// One silent `write`, so a cold voice does not cost the first reply 200-335 ms.
    func warm(_ lang: Language)
    /// Stream the buffers of `text`; `onDone(nil)` once after the last one.
    func synthesize(
        text: String, lang: Language,
        onBuffer: @escaping (AVAudioPCMBuffer) -> Void, onDone: @escaping (Error?) -> Void)
    func cancel()
}

public protocol AudioOut: AnyObject, Sendable {
    /// Queue a buffer; `completion` runs when it has been played (not on `stop`).
    /// False: the buffer could not be played (it is NOT queued and `completion`
    /// never runs) — the caller reports it, never drops it silently.
    @discardableResult
    func schedule(_ buffer: AVAudioPCMBuffer, completion: @escaping () -> Void) -> Bool
    /// Drop everything queued and silence now.
    func stop()
}

public final class Speaker: @unchecked Sendable {
    private struct Job {
        let seq: Int
        let text: String
        let lang: Language
        let epoch: Int
    }

    private let synth: SpeechSynth
    private let player: AudioOut
    private let emit: (Message) -> Void
    /// How long one seq may wait for the synthesizer's first/terminal buffer
    /// before it is declared failed (review finding 2: `write` can never deliver
    /// its terminal callback for empty/unspeakable text, and `current` would
    /// then block every later reply).
    private let synthTimeoutMs: Int
    private let queue = DispatchQueue(label: "tentacle-voice.speaker")

    // Shared with the capture side (read) and the caller (write): a counter and an
    // epoch under a lock, so `hush` is effective at once, before the queue runs.
    private let lock = NSLock()
    private var active = 0
    private var epoch = 0

    // Owned by `queue`.
    private var pending: [Job] = []
    private var current: Job?
    private var synthDone = false
    private var outstanding = 0
    private var announced = false
    /// This seq already reported a refused buffer (one `tts_failed` per seq).
    private var refused = false

    public init(
        synth: SpeechSynth, player: AudioOut, emit: @escaping (Message) -> Void,
        synthTimeoutMs: Int = 30_000
    ) {
        self.synth = synth
        self.player = player
        self.emit = emit
        self.synthTimeoutMs = synthTimeoutMs
    }

    /// True while any seq is queued or playing (half-duplex gates the mic on it).
    public var isPlaying: Bool {
        lock.lock()
        defer { lock.unlock() }
        return active > 0
    }

    /// The seq being spoken, for `bargein{seq}`.
    public var currentSeq: Int? {
        queue.sync { current?.seq }
    }

    /// Warm every installed voice. Synchronous: the helper calls it before `ready`.
    public func warmUp() {
        for lang in [Language.it, .en] where synth.hasVoice(lang) { synth.warm(lang) }
    }

    /// Wait for the queued work (tests, and `hush`'s ordering).
    public func flush() { queue.sync {} }

    public func speak(seq: Int, text: String, lang: Language) {
        lock.lock()
        active += 1
        let job = Job(seq: seq, text: text, lang: lang, epoch: epoch)
        lock.unlock()
        queue.async { [self] in
            pending.append(job)
            startNext()
        }
    }

    /// Stop now and drop everything. Silent: a hush the edge honours reports
    /// nothing further for the seqs it dropped. Idempotent.
    public func hush() {
        lock.lock()
        epoch += 1
        active = 0
        lock.unlock()
        queue.async { [self] in
            pending = []
            current = nil
            synthDone = false
            outstanding = 0
            announced = false
            refused = false
            synth.cancel()
            player.stop()
        }
    }

    // MARK: on `queue`

    private func live(_ job: Job) -> Bool {
        lock.lock()
        defer { lock.unlock() }
        return job.epoch == epoch
    }

    private func finish(_ job: Job) {
        emit(.spoken(seq: job.seq))
        lock.lock()
        if active > 0 { active -= 1 }
        lock.unlock()
        current = nil
        startNext()
    }

    private func startNext() {
        while current == nil, !pending.isEmpty {
            let job = pending.removeFirst()
            guard live(job) else { continue }
            guard synth.hasVoice(job.lang) else {
                emit(.error(id: nil, code: .voiceMissing, message: "no \(job.lang.rawValue) voice installed"))
                current = job
                finish(job)
                return
            }
            current = job
            synthDone = false
            outstanding = 0
            announced = false
            refused = false
            // Nothing to synthesize is not an error to hang on: report the seq
            // once (the reducer's `inFlight` clears) and move on.
            guard !job.text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else {
                emit(.error(id: nil, code: .ttsFailed, message: "nothing to speak"))
                finish(job)
                return
            }
            watch(job)
            synth.synthesize(
                text: job.text, lang: job.lang,
                onBuffer: { [weak self] buffer in
                    self?.queue.async { self?.onBuffer(job, buffer) }
                },
                onDone: { [weak self] error in
                    self?.queue.async { self?.onSynthDone(job, error) }
                })
        }
    }

    /// A stall watchdog per seq: `AVSpeechSynthesizer.write` has no completion
    /// timeout of its own, and a seq that never finishes synthesis would hold
    /// `current` (and every later reply) forever.
    private func watch(_ job: Job) {
        queue.asyncAfter(deadline: .now() + .milliseconds(synthTimeoutMs)) { [weak self] in
            self?.stalled(job)
        }
    }

    private func stalled(_ job: Job) {
        guard live(job), current?.seq == job.seq, !synthDone else { return }
        emit(.error(id: nil, code: .ttsFailed, message: "synthesis stalled"))
        synth.cancel()
        player.stop()
        outstanding = 0
        finish(job)
    }

    private func onBuffer(_ job: Job, _ buffer: AVAudioPCMBuffer) {
        guard live(job), current?.seq == job.seq else { return }
        let accepted = player.schedule(buffer) { [weak self] in
            self?.queue.async { self?.onPlayed(job) }
        }
        guard accepted else {
            // Never a silent drop: ONE `tts_failed` per seq (the TUI says the text
            // is on screen); the seq still ends with `spoken` when synthesis does.
            if !refused {
                refused = true
                emit(.error(id: nil, code: .ttsFailed, message: "a speech buffer could not be played"))
            }
            return
        }
        // The completion hops onto this queue, so counting after the call is safe.
        outstanding += 1
        if !announced {
            announced = true
            emit(.speaking(seq: job.seq))
        }
    }

    private func onPlayed(_ job: Job) {
        guard live(job), current?.seq == job.seq else { return }
        outstanding -= 1
        completeIfDone(job)
    }

    private func onSynthDone(_ job: Job, _ error: Error?) {
        guard live(job), current?.seq == job.seq else { return }
        synthDone = true
        if let error {
            emit(.error(id: nil, code: .ttsFailed, message: "\(error)"))
            // Whatever was scheduled is dropped: the seq is reported ONCE.
            player.stop()
            outstanding = 0
            finish(job)
            return
        }
        completeIfDone(job)
    }

    private func completeIfDone(_ job: Job) {
        if synthDone, outstanding <= 0 { finish(job) }
    }
}

// MARK: - the real thing

/// `AVSpeechSynthesizer.write` behind the seam.
public final class SystemSynth: NSObject, SpeechSynth, @unchecked Sendable {
    private var synthesizer = AVSpeechSynthesizer()
    private let lock = NSLock()

    /// `--tts-voice IDENTIFIER` (`voice.ttsVoice`): used for the language it speaks; the
    /// other language keeps the system voice. Set once from argv, before the loop.
    nonisolated(unsafe) public static var voiceIdentifier: String?
    /// `--tts-rate R` (`voice.ttsRate`, 1 = normal), clamped to 0.5...2 here too.
    nonisolated(unsafe) public static var rate: Double = 1

    /// The installed voice for `identifier`, or nil (the caller reports `voice_missing`).
    public static func installedVoice(_ identifier: String) -> AVSpeechSynthesisVoice? {
        AVSpeechSynthesisVoice(identifier: identifier)
    }

    /// AVSpeech's rate scale is not linear: 1 maps to the default, the range to min/max.
    static func utteranceRate(_ rate: Double) -> Float {
        let clamped = min(2, max(0.5, rate))
        let base = AVSpeechUtteranceDefaultSpeechRate
        return clamped >= 1
            ? base + Float(clamped - 1) * (AVSpeechUtteranceMaximumSpeechRate - base)
            : base - Float(1 - clamped) * 2 * (base - AVSpeechUtteranceMinimumSpeechRate)
    }

    private static func voice(_ lang: Language) -> AVSpeechSynthesisVoice? {
        let tag = lang == .it ? "it" : "en"
        if let id = voiceIdentifier, let chosen = installedVoice(id), chosen.language.hasPrefix(tag) {
            return chosen
        }
        return AVSpeechSynthesisVoice(language: lang == .it ? "it-IT" : "en-US")
    }

    public func hasVoice(_ lang: Language) -> Bool { Self.voice(lang) != nil }

    public func warm(_ lang: Language) {
        guard let voice = Self.voice(lang) else { return }
        let utterance = AVSpeechUtterance(string: " ")
        utterance.voice = voice
        let done = DispatchSemaphore(value: 0)
        let warmer = AVSpeechSynthesizer()
        var first = true
        warmer.write(utterance) { buffer in
            // The synthesizer ends with a zero-length buffer.
            if let pcm = buffer as? AVAudioPCMBuffer, pcm.frameLength == 0 || first {
                if pcm.frameLength == 0 { done.signal() }
                first = false
            }
        }
        _ = done.wait(timeout: .now() + 2)
    }

    public func synthesize(
        text: String, lang: Language,
        onBuffer: @escaping (AVAudioPCMBuffer) -> Void, onDone: @escaping (Error?) -> Void
    ) {
        guard let voice = Self.voice(lang) else {
            onDone(HelperError.badRequest("no voice for \(lang.rawValue)"))
            return
        }
        let utterance = AVSpeechUtterance(string: text)
        utterance.voice = voice
        utterance.rate = Self.utteranceRate(Self.rate)
        lock.lock()
        let synth = synthesizer
        lock.unlock()
        var finished = false
        synth.write(utterance) { buffer in
            guard let pcm = buffer as? AVAudioPCMBuffer else { return }
            if pcm.frameLength == 0 {
                if !finished {
                    finished = true
                    onDone(nil)
                }
            } else {
                onBuffer(pcm)
            }
        }
    }

    public func cancel() {
        lock.lock()
        let old = synthesizer
        synthesizer = AVSpeechSynthesizer()
        lock.unlock()
        old.stopSpeaking(at: .immediate)
    }
}

/// An `AVAudioPlayerNode` behind the seam. The node is attached to the capture
/// engine (`Capture.attach`) so the voice-processing unit sees the TTS as its AEC
/// reference.
///
/// The node plays only buffers in ITS output format (the mixer's, stereo on a
/// Mac's speakers), while the synthesizer writes mono 22.05 kHz (sometimes Int16):
/// scheduling one as is raised an uncatchable NSException that killed the helper
/// on its first `speak` (docs/fix/voice-mode-stops-after-tool.md). Every buffer is
/// converted first; one the converter cannot take is refused (`schedule` → false,
/// logged), and the speaker reports it as `tts_failed`.
public final class PlayerNodeOut: AudioOut, @unchecked Sendable {
    public let node = AVAudioPlayerNode()
    // Owned by the speaker's queue (its only caller).
    private var converter: AVAudioConverter?
    public init() {}

    @discardableResult
    public func schedule(_ buffer: AVAudioPCMBuffer, completion: @escaping () -> Void) -> Bool {
        guard let playable = playable(buffer) else {
            // helper.log is the helper's stderr: say which formats did not meet.
            let target = node.outputFormat(forBus: 0)
            FileHandle.standardError.write(Data(
                "tts: buffer not playable: \(buffer.format) (\(buffer.frameLength) frames) -> \(target)\n".utf8))
            return false
        }
        node.scheduleBuffer(playable, completionCallbackType: .dataPlayedBack) { _ in completion() }
        if !node.isPlaying { node.play() }
        return true
    }

    /// `buffer` in the node's output format, or nil when it cannot be converted.
    func playable(_ buffer: AVAudioPCMBuffer) -> AVAudioPCMBuffer? {
        let target = node.outputFormat(forBus: 0)
        guard target.sampleRate > 0, target.channelCount > 0 else { return nil }
        if buffer.format == target { return buffer }
        if converter?.inputFormat != buffer.format || converter?.outputFormat != target {
            converter = AVAudioConverter(from: buffer.format, to: target)
        }
        guard let converter else { return nil }
        converter.reset()
        let ratio = target.sampleRate / buffer.format.sampleRate
        let capacity = AVAudioFrameCount((Double(buffer.frameLength) * ratio).rounded(.up)) + 64
        guard let out = AVAudioPCMBuffer(pcmFormat: target, frameCapacity: capacity) else { return nil }
        var fed = false
        var error: NSError?
        let status = converter.convert(to: out, error: &error) { _, inputStatus in
            if fed {
                inputStatus.pointee = .endOfStream
                return nil
            }
            fed = true
            inputStatus.pointee = .haveData
            return buffer
        }
        guard status != .error, error == nil, out.frameLength > 0 else { return nil }
        return out
    }

    public func stop() { node.stop() }
}
