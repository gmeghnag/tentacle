import AVFoundation
import XCTest

@testable import tentacle_voice

private func chunk() -> AVAudioPCMBuffer {
    guard let format = AVAudioFormat(commonFormat: .pcmFormatFloat32, sampleRate: 22050, channels: 1, interleaved: false),
          let buffer = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: 8)
    else { fatalError("cannot build a test buffer") }
    buffer.frameLength = 8
    return buffer
}

private final class FakeSynth: SpeechSynth, @unchecked Sendable {
    var installed: Set<Language> = [.it, .en]
    var warmed: [Language] = []
    var written: [(text: String, lang: Language)] = []
    var cancelled = 0
    var onBuffer: ((AVAudioPCMBuffer) -> Void)?
    var onDone: ((Error?) -> Void)?
    func hasVoice(_ lang: Language) -> Bool { installed.contains(lang) }
    func warm(_ lang: Language) { warmed.append(lang) }
    func synthesize(text: String, lang: Language, onBuffer: @escaping (AVAudioPCMBuffer) -> Void, onDone: @escaping (Error?) -> Void) {
        written.append((text, lang))
        self.onBuffer = onBuffer
        self.onDone = onDone
    }
    func cancel() {
        cancelled += 1
        onBuffer = nil
        onDone = nil
    }
}

private final class FakePlayer: AudioOut, @unchecked Sendable {
    var scheduled: [() -> Void] = []
    var stopped = 0
    /// True: every buffer is refused, as `PlayerNodeOut` does with one it cannot convert.
    var refuse = false
    func schedule(_ buffer: AVAudioPCMBuffer, completion: @escaping () -> Void) -> Bool {
        if refuse { return false }
        scheduled.append(completion)
        return true
    }
    func stop() {
        stopped += 1
        scheduled.removeAll()
    }
    func finishAll() {
        let all = scheduled
        scheduled = []
        for done in all { done() }
    }
}

private final class Sink: @unchecked Sendable {
    private let lock = NSLock()
    private var all: [Message] = []
    func add(_ message: Message) { lock.lock(); all.append(message); lock.unlock() }
    var messages: [Message] { lock.lock(); defer { lock.unlock() }; return all }
}

final class SpeakerTests: XCTestCase {
    private func make(synthTimeoutMs: Int = 30_000) -> (Speaker, FakeSynth, FakePlayer, Sink) {
        let synth = FakeSynth()
        let player = FakePlayer()
        let sink = Sink()
        return (
            Speaker(synth: synth, player: player, emit: sink.add, synthTimeoutMs: synthTimeoutMs),
            synth, player, sink
        )
    }

    func testWarmUpWritesOnePerInstalledVoiceBeforeReady() {
        let (speaker, synth, _, _) = make()
        synth.installed = [.it, .en]
        speaker.warmUp()
        XCTAssertEqual(Set(synth.warmed), [.it, .en])
        XCTAssertEqual(synth.warmed.count, 2)
    }

    func testSpeakReportsSpeakingThenSpokenWhenPlaybackEnds() {
        let (speaker, synth, player, sink) = make()
        speaker.speak(seq: 1, text: "ciao", lang: .it)
        speaker.flush()
        XCTAssertEqual(synth.written.count, 1)
        synth.onBuffer?(chunk())
        synth.onDone?(nil)
        speaker.flush()
        XCTAssertEqual(sink.messages, [.speaking(seq: 1)])
        XCTAssertTrue(speaker.isPlaying)
        player.finishAll()
        speaker.flush()
        XCTAssertEqual(sink.messages, [.speaking(seq: 1), .spoken(seq: 1)])
        XCTAssertFalse(speaker.isPlaying)
    }

    func testHushStopsAndReportsNothingFurtherForHushedSeqs() {
        let (speaker, synth, player, sink) = make()
        speaker.speak(seq: 1, text: "uno", lang: .it)
        speaker.speak(seq: 2, text: "due", lang: .it)
        speaker.flush()
        synth.onBuffer?(chunk())
        speaker.flush()
        let late = synth.onDone  // an in-flight callback that races the hush
        let latePlayback = player.scheduled
        speaker.hush()
        speaker.flush()
        XCTAssertEqual(player.stopped, 1)
        XCTAssertGreaterThanOrEqual(synth.cancelled, 1)
        late?(nil)
        for done in latePlayback { done() }
        speaker.flush()
        XCTAssertEqual(sink.messages, [.speaking(seq: 1)], "no spoken for hushed seqs, seq 2 never starts")
        XCTAssertFalse(speaker.isPlaying)
        XCTAssertEqual(synth.written.count, 1)
    }

    /// docs/fix/voice-mode-stops-after-tool.md Review finding 2: a buffer the
    /// player refuses is never a silent drop. ONE `tts_failed` per seq (not one
    /// per buffer), and the seq still ends with `spoken` so the reply queue moves.
    func testRefusedBuffersReportOneTtsFailedPerSeqAndTheSeqEnds() {
        let (speaker, synth, player, sink) = make()
        player.refuse = true
        speaker.speak(seq: 1, text: "ciao", lang: .it)
        speaker.flush()
        synth.onBuffer?(chunk())
        synth.onBuffer?(chunk())
        synth.onDone?(nil)
        speaker.flush()
        let failures = sink.messages.filter {
            if case .error(_, .ttsFailed, _) = $0 { return true }
            return false
        }
        XCTAssertEqual(failures.count, 1, "one tts_failed for the seq: \(sink.messages)")
        XCTAssertEqual(sink.messages.last, .spoken(seq: 1))
        XCTAssertFalse(speaker.isPlaying)
    }

    func testHushIsIdempotentAndSilentWhenIdle() {
        let (speaker, _, _, sink) = make()
        speaker.hush()
        speaker.hush()
        speaker.flush()
        XCTAssertEqual(sink.messages, [])
    }

    func testSpeakAfterHushStartsFresh() {
        let (speaker, synth, player, sink) = make()
        speaker.speak(seq: 1, text: "uno", lang: .it)
        speaker.hush()
        speaker.speak(seq: 2, text: "due", lang: .en)
        speaker.flush()
        XCTAssertEqual(synth.written.map(\.text), ["due"], "the hushed seq is never synthesized")
        synth.onBuffer?(chunk())
        synth.onDone?(nil)
        speaker.flush()
        player.finishAll()
        speaker.flush()
        XCTAssertEqual(sink.messages, [.speaking(seq: 2), .spoken(seq: 2)])
    }

    func testMissingVoiceErrorsAndStillClearsTheSeq() {
        let (speaker, synth, _, sink) = make()
        synth.installed = [.en]
        speaker.speak(seq: 4, text: "ciao", lang: .it)
        speaker.flush()
        XCTAssertEqual(synth.written.count, 0)
        guard case let .error(_, code, _)? = sink.messages.first else { return XCTFail("no error") }
        XCTAssertEqual(code, .voiceMissing)
        XCTAssertEqual(sink.messages.last, .spoken(seq: 4))
        XCTAssertFalse(speaker.isPlaying)
    }

    func testTtsFailureReportsSpokenOnce() {
        let (speaker, synth, _, sink) = make()
        speaker.speak(seq: 9, text: "x", lang: .en)
        speaker.flush()
        struct Boom: Error {}
        synth.onDone?(Boom())
        speaker.flush()
        let spoken = sink.messages.filter { $0 == .spoken(seq: 9) }
        XCTAssertEqual(spoken.count, 1)
        XCTAssertTrue(sink.messages.contains { if case .error(_, .ttsFailed, _) = $0 { return true } else { return false } })
        XCTAssertFalse(speaker.isPlaying)
    }

    /// Review finding 2: empty/unspeakable text never reaches the synthesizer,
    /// and the seq is still reported once so the reducer's `inFlight` clears.
    func testAnEmptyTextReportsSpokenOnceWithoutSynthesizing() {
        let (speaker, synth, _, sink) = make()
        speaker.speak(seq: 7, text: "  \n ", lang: .it)
        speaker.flush()
        XCTAssertEqual(synth.written.count, 0)
        XCTAssertTrue(sink.messages.contains { if case .error(_, .ttsFailed, _) = $0 { return true } else { return false } })
        XCTAssertEqual(sink.messages.filter { $0 == .spoken(seq: 7) }.count, 1)
        XCTAssertFalse(speaker.isPlaying)
    }

    /// Review finding 2: `AVSpeechSynthesizer.write` may never deliver its
    /// terminal buffer. The watchdog frees the seq with exactly one `spoken`,
    /// so later replies are not stuck behind it.
    func testASynthesisThatNeverFinishesIsReportedOnceAndFreesTheSeq() {
        let (speaker, synth, player, sink) = make(synthTimeoutMs: 30)
        speaker.speak(seq: 5, text: "ciao", lang: .it)
        speaker.flush()
        XCTAssertEqual(synth.written.count, 1, "the fake never calls back")
        let deadline = Date().addingTimeInterval(5)
        while Date() < deadline, !sink.messages.contains(.spoken(seq: 5)) { usleep(5_000) }
        speaker.flush()
        usleep(120_000)  // a second report would land inside this window
        speaker.flush()
        XCTAssertEqual(sink.messages.filter { $0 == .spoken(seq: 5) }.count, 1)
        XCTAssertTrue(sink.messages.contains { if case .error(_, .ttsFailed, _) = $0 { return true } else { return false } })
        XCTAssertGreaterThanOrEqual(player.stopped, 1, "a stalled seq stops its playback")
        XCTAssertFalse(speaker.isPlaying)
        speechIsNotStuck(speaker: speaker, synth: synth)
    }

    private func speechIsNotStuck(speaker: Speaker, synth: FakeSynth) {
        speaker.speak(seq: 6, text: "dopo", lang: .it)
        speaker.flush()
        XCTAssertEqual(synth.written.last?.text, "dopo", "a stalled seq must not block the next one")
    }

    func testQueuedSeqsPlayInOrder() {
        let (speaker, synth, player, sink) = make()
        speaker.speak(seq: 1, text: "a", lang: .it)
        speaker.speak(seq: 2, text: "b", lang: .it)
        speaker.flush()
        XCTAssertEqual(synth.written.count, 1, "one at a time")
        synth.onBuffer?(chunk()); synth.onDone?(nil)
        speaker.flush(); player.finishAll(); speaker.flush()
        XCTAssertEqual(synth.written.count, 2)
        synth.onBuffer?(chunk()); synth.onDone?(nil)
        speaker.flush(); player.finishAll(); speaker.flush()
        XCTAssertEqual(sink.messages, [.speaking(seq: 1), .spoken(seq: 1), .speaking(seq: 2), .spoken(seq: 2)])
    }
}
