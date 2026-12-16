import Foundation

/// The barge-in gate (docs/feat/voice-mac-engine.md, decision 2). Pure: no
/// AVFoundation, a fold over `(ms, dbfs)` windows, so "trace matches C1" is a unit
/// test.
///
/// A barge-in is `minWindows` consecutive speech windows (3 x 32 ms = 96 ms >= the
/// 60 ms of the C1 sweep, docs/feat/voice-conversation.md "(2) False barge-in"),
/// seen WHILE the assistant plays, at most once per `debounceMs` of audio time.
///
/// `speechProbability` is the seam for Silero (a follow-up slice): today it is the
/// level map (post-AEC level >= -48 dBFS, AGC off — the measured floor with NO
/// margin, which is why half-duplex is the default).
public struct BargeInGate {
    public struct Window {
        public let ms: Int
        public let dbfs: Double
    }

    public static let levelFloorDbfs = -48.0

    private let speechProbability: (Window) -> Double
    private let minWindows: Int
    private let debounceMs: Int
    private var clockMs = 0
    private var run = 0
    private var lastFiredAt: Int?

    public init(
        minWindows: Int = 3,
        debounceMs: Int = 1000,
        speechProbability: @escaping (Window) -> Double = { $0.dbfs >= BargeInGate.levelFloorDbfs ? 1 : 0 }
    ) {
        self.minWindows = minWindows
        self.debounceMs = debounceMs
        self.speechProbability = speechProbability
    }

    /// Feed one window. Returns the audio-clock ms of the barge-in when this
    /// window completes one, else nil. Time advances on every window, playing or
    /// not; a window while not playing also breaks any run in progress.
    public mutating func feed(ms: Int, dbfs: Double, playing: Bool) -> Int? {
        clockMs += ms
        guard playing else {
            run = 0
            return nil
        }
        if speechProbability(Window(ms: ms, dbfs: dbfs)) >= 0.5 {
            run += 1
        } else {
            run = 0
        }
        guard run >= minWindows else { return nil }
        if let last = lastFiredAt, clockMs - last < debounceMs { return nil }
        lastFiredAt = clockMs
        run = 0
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
