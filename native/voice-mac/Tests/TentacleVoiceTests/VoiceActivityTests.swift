import XCTest

@testable import tentacle_voice

/// The speech detector behind the barge-in gate (fix round 1): knocks, thuds,
/// breaths, rumble and coughs are NOT speech; short voiced phrases (it/en-like
/// formant sets, male/female f0) ARE, at every route rate (HFP 24 kHz included).
final class VoiceActivityTests: XCTestCase {
    static let rates: [Double] = [16000, 24000, 48000]

    /// Fraction of consecutive 32 ms windows the detector calls speech (>= 0.5).
    private func speechShare(_ audio: [Float], rate: Double) -> Double {
        let need = Int(rate * 0.032)
        var hits = 0
        var total = 0
        var index = 0
        while index + need <= audio.count {
            let p = VoiceActivity.probability(Array(audio[index..<(index + need)]), rate: rate)
            if p >= 0.5 { hits += 1 }
            total += 1
            index += need
        }
        return total == 0 ? 0 : Double(hits) / Double(total)
    }

    func testNonSpeechIsRejectedAtEveryRate() {
        for rate in Self.rates {
            let cases: [(String, [Float])] = [
                ("knock", VoiceFixtures.knock(rate: rate)),
                ("thud", VoiceFixtures.thud(rate: rate)),
                ("breath", VoiceFixtures.breath(rate: rate)),
                ("rumble", VoiceFixtures.rumble(rate: rate)),
                ("cough", VoiceFixtures.cough(rate: rate)),
            ]
            for (name, audio) in cases {
                XCTAssertLessThan(speechShare(audio, rate: rate), 0.15, "\(name) @\(rate)")
            }
        }
    }

    func testShortPhrasesAreSpeechAtEveryRate() {
        // vowel-like formant sets (it: a/i/o, en: ae/uw), male and female pitch.
        let voices: [(String, Double, [Double])] = [
            ("it-a male", 110, [750, 1200]), ("it-i female", 210, [300, 2300]),
            ("en-ae male", 125, [650, 1700]), ("en-uw female", 230, [350, 900]),
            ("it-o male", 135, [500, 900]),
        ]
        for rate in Self.rates {
            for (name, f0, formants) in voices {
                let audio = VoiceFixtures.phrase(rate: rate, f0: f0, formants: formants, syllables: 3)
                XCTAssertGreaterThan(speechShare(audio, rate: rate), 0.5, "\(name) @\(rate)")
            }
        }
    }

    func testSilenceAndTooShortInputAreNotSpeech() {
        XCTAssertEqual(VoiceActivity.probability([Float](repeating: 0, count: 1536), rate: 48000), 0)
        XCTAssertEqual(VoiceActivity.probability([0.1, 0.2], rate: 48000), 0)
    }
}
