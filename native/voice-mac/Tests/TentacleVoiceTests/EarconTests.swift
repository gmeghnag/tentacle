import XCTest

@testable import tentacle_voice

/// docs/feat/voice-tui-conversation.md, decision 1: the earcon is a CONTINUOUS
/// stop's cue only, it is one play per stop, and `--earcon off` silences it.
/// Mutations that must turn this red: `earconDue` drops `continuous` → the
/// dictation case plays; drops `enabled` → the off case plays; `stopped` plays
/// twice → the one-play case fails.
final class EarconTests: XCTestCase {
    private final class SpyCue: CuePlaying, @unchecked Sendable {
        let lock = NSLock()
        private(set) var plays = 0

        func play() {
            lock.lock()
            plays += 1
            lock.unlock()
        }
    }

    func testAContinuousStopPlaysExactlyOneCue() {
        let spy = SpyCue()
        Earcon(cue: spy).stopped(continuous: true, enabled: true)
        XCTAssertEqual(spy.plays, 1)
    }

    func testADictationStopIsSilent() {
        // A dictation's stop already has a visible answer; a cue would be noise.
        let spy = SpyCue()
        Earcon(cue: spy).stopped(continuous: false, enabled: true)
        XCTAssertEqual(spy.plays, 0)
        XCTAssertFalse(earconDue(continuous: false, enabled: true))
    }

    func testEarconOffSilencesTheCue() {
        let spy = SpyCue()
        Earcon(cue: spy).stopped(continuous: true, enabled: false)
        XCTAssertEqual(spy.plays, 0)
    }

    func testTwoStopsAreTwoCues() {
        // "Once per stop": a repeated stop is a second event, not a second cue
        // for the first.
        let spy = SpyCue()
        let earcon = Earcon(cue: spy)
        earcon.stopped(continuous: true, enabled: true)
        earcon.stopped(continuous: true, enabled: true)
        XCTAssertEqual(spy.plays, 2)
    }
}
