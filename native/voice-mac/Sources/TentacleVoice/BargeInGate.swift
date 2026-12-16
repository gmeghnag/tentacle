import Foundation

/// The barge-in gate (docs/feat/voice-mac-engine.md, decision 2, fix round 1).
/// Pure: no AVFoundation, a fold over `(ms, dbfs, speech)` windows, so "trace
/// matches C1" is a unit test.
///
/// A barge-in is SPEECH: `minWindows` speech windows (5 x 32 ms = 160 ms; the
/// owner's live run: the level gate alone stopped on a table knock and on a heavy
/// breath), seen WHILE the assistant plays, at most once per `debounceMs` of
/// audio time. A window is speech when its post-AEC level is >= `levelFloorDbfs`
/// (AGC off) AND its voicing probability (`VoiceActivity`, the seam where Silero
/// would go) is >= 0.5. One missed window inside a run is tolerated (unvoiced
/// consonants); two in a row end it.
public struct BargeInGate {
    public struct Window {
        public let ms: Int
        public let dbfs: Double
        /// Voicing probability of the window, 0...1.
        public let speech: Double
    }

    /// Speakers: the measured floor with no margin. A headset route lowers it.
    public static let levelFloorDbfs = -48.0
    public static let headsetLevelFloorDbfs = -55.0

    private let speechProbability: (Window) -> Double
    private let minWindows: Int
    private let debounceMs: Int
    private var clockMs = 0
    private var run = 0
    private var misses = 0
    private var lastFiredAt: Int?

    public init(
        minWindows: Int = 5,
        debounceMs: Int = 1000,
        levelFloorDbfs: Double = BargeInGate.levelFloorDbfs,
        speechProbability: ((Window) -> Double)? = nil
    ) {
        self.minWindows = minWindows
        self.debounceMs = debounceMs
        self.speechProbability = speechProbability
            ?? { $0.dbfs >= levelFloorDbfs && $0.speech >= 0.5 ? 1 : 0 }
    }

    /// Feed one window. Returns the audio-clock ms of the barge-in when this
    /// window completes one, else nil. Time advances on every window, playing or
    /// not; a window while not playing also breaks any run in progress.
    public mutating func feed(ms: Int, dbfs: Double, speech: Double = 1, playing: Bool) -> Int? {
        clockMs += ms
        guard playing else {
            run = 0
            misses = 0
            return nil
        }
        if speechProbability(Window(ms: ms, dbfs: dbfs, speech: speech)) >= 0.5 {
            run += 1
            misses = 0
        } else {
            misses += 1
            if misses >= 2 || run == 0 {
                run = 0
                misses = 0
            }
        }
        guard run >= minWindows else { return nil }
        if let last = lastFiredAt, clockMs - last < debounceMs { return nil }
        lastFiredAt = clockMs
        run = 0
        misses = 0
        return clockMs
    }
}

/// The start of an utterance in a continuous listen (`utter{id}`): the first
/// speech window after at least `quietMs` of non-speech. Pure.
public struct UtteranceDetector {
    private let quietMs: Int
    private var quiet: Int

    public init(quietMs: Int = 500) {
        self.quietMs = quietMs
        quiet = quietMs  // the first speech after the mic opens starts one
    }

    /// True on the window that starts an utterance.
    public mutating func feed(ms: Int, speech: Bool) -> Bool {
        if speech {
            defer { quiet = 0 }
            return quiet >= quietMs
        }
        quiet += ms
        return false
    }
}
