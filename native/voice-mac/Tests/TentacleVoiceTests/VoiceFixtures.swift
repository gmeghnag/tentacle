import Foundation

/// Synthesised audio fixtures for the speech gate (fix round 1). Deterministic
/// (an LCG, no `random`). They model the CLASSES the owner hit live, not real
/// recordings: table knock / thud (damped low sine + broadband click), heavy
/// breath (shaped noise, ~1 s), cough (noise bursts); and short voiced phrases
/// (harmonic pulse train, moving f0, formants, syllable envelope, gaps).
enum VoiceFixtures {
    struct Noise {
        var state: UInt64
        init(seed: UInt64) { state = seed }
        mutating func next() -> Double {  // uniform -1...1
            state = state &* 6364136223846793005 &+ 1442695040888963407
            return Double(Int64(bitPattern: state >> 11) % 2_000_001) / 1_000_000 - 1
        }
    }

    static func samples(seconds: Double, rate: Double, _ body: (Double) -> Double) -> [Float] {
        (0..<Int(seconds * rate)).map { Float(body(Double($0) / rate)) }
    }

    /// A table knock: a short broadband click then a damped ~140 Hz thud.
    static func knock(rate: Double, peak: Double = 0.2) -> [Float] {
        var noise = Noise(seed: 1)
        return samples(seconds: 0.25, rate: rate) { t in
            let thud = sin(2 * .pi * 140 * t) * exp(-t / 0.035)
            let click = exp(-t / 0.004) * noise.next()
            return peak * (0.8 * thud + 0.6 * click)
        }
    }

    /// A long ringing thud (worst case: ~200 ms of a dark periodic decay).
    static func thud(rate: Double, peak: Double = 0.2) -> [Float] {
        samples(seconds: 0.4, rate: rate) { t in peak * sin(2 * .pi * 110 * t) * exp(-t / 0.09) }
    }

    /// A heavy breath: ~1 s of noise with a slow swell, mild low-pass.
    static func breath(rate: Double, peak: Double = 0.1) -> [Float] {
        var noise = Noise(seed: 7)
        var last = 0.0
        return samples(seconds: 1.0, rate: rate) { t in
            last = 0.6 * last + 0.4 * noise.next()
            return peak * sin(.pi * t) * last * 2
        }
    }

    /// Low-frequency rumble (mic wind / handling noise): coloured noise < 200 Hz.
    static func rumble(rate: Double, peak: Double = 0.1) -> [Float] {
        var noise = Noise(seed: 11)
        var last = 0.0
        let alpha = 2 * Double.pi * 150 / rate
        return samples(seconds: 1.0, rate: rate) { _ in
            last += alpha * (noise.next() - last)
            return peak * 6 * last
        }
    }

    /// A cough: noise bursts of ~80 ms.
    static func cough(rate: Double, peak: Double = 0.2) -> [Float] {
        var noise = Noise(seed: 3)
        return samples(seconds: 0.5, rate: rate) { t in
            let burst = (t.truncatingRemainder(dividingBy: 0.16) < 0.08) ? 1.0 : 0.0
            return peak * burst * exp(-t / 0.3) * noise.next()
        }
    }

    /// A short voiced phrase: syllables (190 ms, 60 ms gaps) with a vowel-like
    /// harmonic spectrum shaped by `formants`, pitch `f0` with vibrato-like motion.
    static func phrase(
        rate: Double, f0: Double, formants: [Double], syllables: Int, peak: Double = 0.2
    ) -> [Float] {
        let syllable = 0.19
        let gap = 0.06
        let total = Double(syllables) * (syllable + gap)
        return samples(seconds: total, rate: rate) { t in
            let local = t.truncatingRemainder(dividingBy: syllable + gap)
            if local > syllable { return 0 }
            let env = sin(.pi * local / syllable)
            let pitch = f0 * (1 + 0.06 * sin(2 * Double.pi * 3 * t))
            // phase = the integral of the moving pitch (no chirp artefact)
            let wobble = 0.06 / (2 * Double.pi * 3) * (1 - cos(2 * Double.pi * 3 * t))
            let basePhase = 2 * Double.pi * f0 * (t + wobble)
            var out = 0.0
            var harmonic = 1.0
            while pitch * harmonic < 3200, pitch * harmonic < rate / 2 * 0.9 {
                let freq = pitch * harmonic
                let gain = formants.reduce(0.0) { $0 + exp(-pow((freq - $1) / 250, 2)) } + 0.05
                out += gain / harmonic.squareRoot() * sin(harmonic * basePhase)
                harmonic += 1
            }
            return peak * env * out / 3
        }
    }
}
