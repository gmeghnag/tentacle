import XCTest

@testable import tentacle_voice

/// The barge-in gate (docs/feat/voice-mac-engine.md): level >= -48 dBFS for >= 60 ms
/// (3 consecutive 32 ms windows), 1 s debounce, only while the assistant plays.
/// The pins are the C1 measurements (docs/feat/voice-conversation.md, "(2) False
/// barge-in"): AGC-off residual p50 -79 dBFS, isolated spikes up to -40.6.
final class BargeInGateTests: XCTestCase {
    private func run(_ gate: inout BargeInGate, _ levels: [Double], playing: Bool = true) -> [Int] {
        var out: [Int] = []
        for dbfs in levels {
            if let ms = gate.feed(ms: 32, dbfs: dbfs, playing: playing) { out.append(ms) }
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

    func testSustainedSpeechBargesInAt96ms() {
        var gate = BargeInGate()
        XCTAssertEqual(run(&gate, [-80, -40, -40, -40]), [128])
    }

    func testOneShortBurstIsNotABargeIn() {
        var gate = BargeInGate()
        XCTAssertEqual(run(&gate, [-80, -40, -80, -80, -40, -40, -80]), [])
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
        XCTAssertEqual(hits.first, 96)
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
        XCTAssertEqual(run(&open, [Double](repeating: -100, count: 3)), [96])
    }
}
