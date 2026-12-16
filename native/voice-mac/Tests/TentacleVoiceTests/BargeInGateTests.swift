import XCTest

@testable import tentacle_voice

/// The barge-in gate (docs/feat/voice-mac-engine.md): level >= -48 dBFS for >= 60 ms
/// (3 consecutive 32 ms windows), 1 s debounce, only while the assistant plays.
/// The pins are the C1 measurements (docs/feat/voice-conversation.md, "(2) False
/// barge-in"): AGC-off residual p50 -79 dBFS, isolated spikes up to -40.6.
final class BargeInGateTests: XCTestCase {
    private func run(
        _ gate: inout BargeInGate, _ levels: [Double], playing: Bool = true, speech: Double = 1
    ) -> [Int] {
        var out: [Int] = []
        for dbfs in levels {
            if let ms = gate.feed(ms: 32, dbfs: dbfs, speech: speech, playing: playing) { out.append(ms) }
        }
        return out
    }

    /// 5 min of 32 ms windows of echo residual: -79 dBFS floor with an isolated
    /// -41 dBFS spike every ~0.5 s (the measured max is -40.6, never sustained).
    func testMeasuredResidualGivesZeroFalseBargeIns() {
        var gate = BargeInGate()
        let windows = 5 * 60 * 1000 / 32
        var levels = [Double](repeating: -79, count: windows)
        for index in stride(from: 7, to: windows, by: 16) { levels[index] = -41 }
        XCTAssertEqual(run(&gate, levels), [])
    }

    func testSustainedSpeechBargesInAt160ms() {
        var gate = BargeInGate()
        XCTAssertEqual(run(&gate, [-80, -40, -40, -40, -40, -40]), [192])
    }

    func testOneShortBurstIsNotABargeIn() {
        var gate = BargeInGate()
        XCTAssertEqual(run(&gate, [-80, -40, -80, -80, -40, -40, -40, -80]), [])
    }

    func testBelowTheLevelFloorIsNotSpeech() {
        var gate = BargeInGate()
        XCTAssertEqual(run(&gate, [Double](repeating: -49, count: 100)), [])
    }

    func testNeverWhileNotPlaying() {
        var gate = BargeInGate()
        XCTAssertEqual(run(&gate, [Double](repeating: -30, count: 50), playing: false), [])
        // and a run that started while idle does not carry into playing.
        XCTAssertEqual(run(&gate, [-30, -30], playing: false), [])
        XCTAssertEqual(run(&gate, [-30, -30], playing: true), [])
    }

    func testDebounceOneSecond() {
        var gate = BargeInGate()
        // Continuous speech for ~2 s: first at 96 ms, then not again until 1 s later.
        let hits = run(&gate, [Double](repeating: -30, count: 64))
        XCTAssertEqual(hits.first, 160)
        XCTAssertEqual(hits.count, 2)
        XCTAssertGreaterThanOrEqual((hits.last ?? 0) - (hits.first ?? 0), 1000)
    }

    func testUtteranceStartsOncePerUtteranceAfterQuiet() {
        var detector = UtteranceDetector()
        var starts = 0
        // speech, a short gap (< 500 ms), more speech = ONE; 20 quiet windows; speech = a second.
        let pattern: [Bool] = [true, true, false, false, true, true] + [Bool](repeating: false, count: 20) + [true]
        for speech in pattern where detector.feed(ms: 32, speech: speech) { starts += 1 }
        XCTAssertEqual(starts, 2)
    }

    /// The seam: Silero (a probability) can replace the level map without touching
    /// the fold.
    func testSpeechProbabilitySeamDecides() {
        var gate = BargeInGate(speechProbability: { _ in 0 })
        XCTAssertEqual(run(&gate, [Double](repeating: -10, count: 20)), [])
        var open = BargeInGate(speechProbability: { _ in 1 })
        XCTAssertEqual(run(&open, [Double](repeating: -100, count: 5)), [160])
    }

    // --- fix round 1: a barge-in needs SPEECH, not only level -----------------

    /// LOUD but not speech (a knock, a breath): the level passes, the voicing does not.
    func testLoudNonSpeechNeverBargesIn() {
        var gate = BargeInGate()
        XCTAssertEqual(run(&gate, [Double](repeating: -20, count: 200), speech: 0), [])
    }

    /// Speech that is too quiet is not a barge-in either (the level gate stays).
    func testQuietSpeechIsNotABargeIn() {
        var gate = BargeInGate()
        XCTAssertEqual(run(&gate, [Double](repeating: -60, count: 50), speech: 1), [])
    }

    /// 128 ms of voicing (4 windows) is under the 160 ms bar.
    func testShortSpeechUnder160msIsNotABargeIn() {
        var gate = BargeInGate()
        XCTAssertEqual(run(&gate, [-30, -30, -30, -30, -80, -80]), [])
    }

    /// Real speech has unvoiced gaps: one missed window does not reset the run,
    /// two do.
    func testOneMissedWindowIsTolerated() {
        var gate = BargeInGate()
        var hits = 0
        for speech in [1.0, 1, 1, 0, 1, 1] {
            if gate.feed(ms: 32, dbfs: -30, speech: speech, playing: true) != nil { hits += 1 }
        }
        XCTAssertEqual(hits, 1)
        var strict = BargeInGate()
        var none = 0
        for speech in [1.0, 1, 1, 0, 0, 1, 1, 1] {
            if strict.feed(ms: 32, dbfs: -30, speech: speech, playing: true) != nil { none += 1 }
        }
        XCTAssertEqual(none, 0)
    }

    /// The headset floor is configurable (AirPods at -55: the owner's note).
    func testLevelFloorIsConfigurable() {
        var quiet = BargeInGate(levelFloorDbfs: -55)
        XCTAssertEqual(run(&quiet, [Double](repeating: -52, count: 5)), [160])
        var dflt = BargeInGate()
        XCTAssertEqual(run(&dflt, [Double](repeating: -52, count: 5)), [])
    }

    /// Fixtures through the real detector + gate: no barge-in on knock/thud/breath/
    /// cough/rumble, one on a short phrase (it and en-like), at the HFP rate too.
    func testFixturesThroughDetectorAndGate() {
        for rate in [24000.0, 48000.0] {
            let negatives: [[Float]] = [
                VoiceFixtures.knock(rate: rate), VoiceFixtures.thud(rate: rate),
                VoiceFixtures.breath(rate: rate, peak: 0.3), VoiceFixtures.rumble(rate: rate),
                VoiceFixtures.cough(rate: rate, peak: 0.5),
            ]
            for audio in negatives { XCTAssertEqual(gateHits(audio, rate: rate), 0) }
            let positives: [[Float]] = [
                VoiceFixtures.phrase(rate: rate, f0: 120, formants: [700, 1300], syllables: 4),
                VoiceFixtures.phrase(rate: rate, f0: 220, formants: [400, 2000], syllables: 4),
            ]
            for audio in positives { XCTAssertEqual(gateHits(audio, rate: rate), 1) }
        }
    }

    private func gateHits(_ audio: [Float], rate: Double) -> Int {
        var gate = BargeInGate()
        let need = Int(rate * 0.032)
        var hits = 0
        var index = 0
        while index + need <= audio.count {
            let window = Array(audio[index..<(index + need)])
            let sum = window.reduce(0.0) { $0 + Double($1) * Double($1) }
            let dbfs = 20 * log10(max((sum / Double(need)).squareRoot(), 1e-8))
            let speech = VoiceActivity.probability(window, rate: rate)
            if gate.feed(ms: 32, dbfs: dbfs, speech: speech, playing: true) != nil { hits += 1 }
            index += need
        }
        return hits
    }
}
