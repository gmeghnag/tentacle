import AudioToolbox
import Foundation

/// The earcon (docs/feat/voice-tui-conversation.md, decision 1): the short cue a
/// person hears when a CONTINUOUS listen registers their stop. The mic stays
/// open, so nothing else marks that moment; a dictation `stop` never cues (the
/// strip already shows the transcription), and `--earcon off` (`voice.earcon`)
/// makes the helper silent.
///
/// It is a SYSTEM sound, not the speaker's player node: it must never wait
/// behind a queued spoken reply, and it must not touch the capture engine's
/// audio graph.

public protocol CuePlaying: AnyObject, Sendable {
    func play()
}

/// The ONE decision, pure so a unit test owns it: a continuous stop only, never
/// when the person turned the earcon off.
public func earconDue(continuous: Bool, enabled: Bool) -> Bool {
    continuous && enabled
}

/// The cue's one caller: at most one play per stop event (`stop` may be repeated
/// by an insistent TUI; each is its own event, and a dictation's is silent).
public final class Earcon: @unchecked Sendable {
    private let cue: CuePlaying

    public init(cue: CuePlaying = SystemCue()) {
        self.cue = cue
    }

    public func stopped(continuous: Bool, enabled: Bool) {
        if earconDue(continuous: continuous, enabled: enabled) { cue.play() }
    }
}

/// The real cue: the soft system "Tink". Fire-and-forget, no buffers, no graph.
public final class SystemCue: CuePlaying, @unchecked Sendable {
    public init() {}

    public func play() {
        AudioServicesPlaySystemSound(1104)
    }
}
