import Foundation

/// On-device speech detector for the barge-in gate (docs/feat/voice-mac-engine.md,
/// fix round 1). The owner's live run showed that a LEVEL gate alone stops the
/// assistant on a table knock (speakers) and on a heavy breath (AirPods), so a
/// barge-in must be SPEECH.
///
/// Silero would need an `onnxruntime` dependency in a deliberately
/// dependency-free helper; this is a deterministic voicing detector instead
/// (pure, no AVFoundation, unit-tested on synthesised fixtures):
///
/// - **periodicity**: the normalised autocorrelation peak inside the pitch range
///   (80-350 Hz). Voiced speech is periodic; breath, cough and the noise of a
///   knock are not.
/// - **brightness**: the first-difference / signal energy ratio. Speech has
///   formant energy well above the pitch; a thud or a rumble is a decaying low
///   sine (periodic, but dark) and is rejected here.
///
/// The probability is a seam like any other: Silero replaces `probability`
/// without touching the gate.
public enum VoiceActivity {
    /// Pitch range searched, Hz.
    static let pitchLow = 80.0
    static let pitchHigh = 350.0
    /// Autocorrelation below this reads 0, above `periodicFull` reads 1.
    static let periodicFloor = 0.5
    static let periodicFull = 0.8
    /// First-difference energy / energy: a 120 Hz sine at 8 kHz is ~0.009.
    static let brightnessFloor = 0.03

    /// Probability in 0...1 that `samples` (mono, `rate` Hz, ~32 ms) is voiced speech.
    public static func probability(_ samples: [Float], rate: Double) -> Double {
        guard rate >= 8000, samples.count >= Int(rate * 0.02) else { return 0 }
        // Boxcar-decimate to ~8 kHz (a cheap low-pass), remove DC.
        let factor = max(1, Int((rate / 8000).rounded()))
        let n = samples.count / factor
        guard n >= 128 else { return 0 }
        var x = [Double](repeating: 0, count: n)
        for index in 0..<n {
            var sum = 0.0
            for k in 0..<factor { sum += Double(samples[index * factor + k]) }
            x[index] = sum / Double(factor)
        }
        let mean = x.reduce(0, +) / Double(n)
        for index in 0..<n { x[index] -= mean }
        let energy = x.reduce(0) { $0 + $1 * $1 }
        guard energy > 1e-12 else { return 0 }

        let fs = rate / Double(factor)
        let lagLow = max(2, Int(fs / pitchHigh))
        let lagHigh = min(n / 2, Int(fs / pitchLow))
        guard lagLow < lagHigh else { return 0 }
        var best = 0.0
        for lag in lagLow...lagHigh {
            var cross = 0.0
            var a = 0.0
            var b = 0.0
            for index in 0..<(n - lag) {
                cross += x[index] * x[index + lag]
                a += x[index] * x[index]
                b += x[index + lag] * x[index + lag]
            }
            let denom = (a * b).squareRoot()
            if denom > 0 { best = max(best, cross / denom) }
        }
        var diff = 0.0
        for index in 1..<n { diff += (x[index] - x[index - 1]) * (x[index] - x[index - 1]) }
        let brightness = diff / energy
        guard brightness >= brightnessFloor else { return 0 }
        return min(1, max(0, (best - periodicFloor) / (periodicFull - periodicFloor)))
    }
}
