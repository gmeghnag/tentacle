import XCTest

@testable import tentacle_desktop

/// Premise A, as a decision function (docs/feat/live-lv1.md LV1a step 4): the
/// stream exists only while the leased window is actually visible. Each test
/// names the mutation it catches.
final class StreamWatchdogTests: XCTestCase {
    private func facts(
        current: StreamVisibility = .visible,
        msSinceLastFrame: Int = 0,
        windowOnScreen: Bool = true,
        screenLocked: Bool = false,
        status: StreamFrameStatus = .complete
    ) -> StreamFacts {
        StreamFacts(
            current: current,
            msSinceLastFrame: msSinceLastFrame,
            windowOnScreen: windowOnScreen,
            screenLocked: screenLocked,
            lastFrameStatus: status
        )
    }

    // Mutation: drop the staleness conjunct → a momentary list glitch hides the
    // stream (this is red).
    func testFreshFramesOffScreenAreNotHidden() {
        XCTAssertEqual(
            streamWatchdog(facts(msSinceLastFrame: 100, windowOnScreen: false)), .noChange
        )
        XCTAssertEqual(streamWatchdog(facts(msSinceLastFrame: 0, screenLocked: true)), .noChange)
    }

    // Mutation: the wrong reason, or «hidden» without asking why.
    func testNoFramesAndWindowOffScreenIsWindowHidden() {
        XCTAssertEqual(
            streamWatchdog(facts(msSinceLastFrame: 251, windowOnScreen: false)),
            .hidden(.windowHidden)
        )
    }

    func testNoFramesAndScreenLockedIsScreenLocked() {
        XCTAssertEqual(
            streamWatchdog(facts(msSinceLastFrame: 251, screenLocked: true)),
            .hidden(.screenLocked)
        )
    }

    // Locked wins: it explains the missing frames better than «off screen».
    func testLockedAndOffScreenReportsTheLock() {
        XCTAssertEqual(
            streamWatchdog(facts(msSinceLastFrame: 400, windowOnScreen: false, screenLocked: true)),
            .hidden(.screenLocked)
        )
    }

    // The 250 ms boundary is exact: 249 keeps the last decision, 250 hides.
    func testHiddenAfterExactlyTwoHundredFiftyMilliseconds() {
        XCTAssertEqual(
            streamWatchdog(facts(msSinceLastFrame: 249, windowOnScreen: false)), .noChange
        )
        XCTAssertEqual(
            streamWatchdog(facts(msSinceLastFrame: 250, windowOnScreen: false)),
            .hidden(.windowHidden)
        )
        XCTAssertEqual(STREAM_HIDDEN_AFTER_MS, 250)
    }

    // The OS says the stream itself is not delivering: hide at once, no wait.
    func testSuspendedStatusIsHiddenImmediately() {
        XCTAssertEqual(streamWatchdog(facts(status: .suspended)), .hidden(.suspended))
    }

    func testStoppedStatusIsHiddenImmediately() {
        XCTAssertEqual(streamWatchdog(facts(status: .stopped)), .hidden(.stopped))
    }

    // Mutation: treat a stale frame as hidden → a window the person is reading
    // but not touching goes black. The constant-rate repeat covers it instead.
    func testStaticWindowOnScreenIsNeverHidden() {
        XCTAssertEqual(
            streamWatchdog(facts(msSinceLastFrame: 60_000, status: .idle)), .noChange
        )
        XCTAssertEqual(
            streamWatchdog(facts(msSinceLastFrame: 60_000, status: .complete)), .noChange
        )
    }

    // Coming back: only a real (`complete`) frame resumes, and it forces an IDR.
    func testFirstCompleteFrameAfterHiddenResumesWithIdr() {
        XCTAssertEqual(
            streamWatchdog(facts(current: .hidden(.windowHidden), msSinceLastFrame: 4_000)),
            .visible(resumeIdr: true)
        )
        XCTAssertEqual(
            streamWatchdog(
                facts(current: .hidden(.screenLocked), msSinceLastFrame: 10, status: .idle)
            ),
            .noChange
        )
    }

    // One event per transition, not one per frame of the state.
    func testSameHiddenStateRepeatsNothing() {
        XCTAssertEqual(
            streamWatchdog(
                facts(current: .hidden(.windowHidden), msSinceLastFrame: 9_000, windowOnScreen: false)
            ),
            .noChange
        )
        // …but a DIFFERENT reason is news (hidden → locked).
        XCTAssertEqual(
            streamWatchdog(
                facts(current: .hidden(.windowHidden), msSinceLastFrame: 9_000, screenLocked: true)
            ),
            .hidden(.screenLocked)
        )
    }

    // Mutation: no repeat → a static window starves the receiver; a repeat while
    // hidden → pixels of a window premise A says must not be streamed.
    func testTheConstantRateRepeatRunsOnlyWhileVisible() {
        // 30 fps ⇒ one frame interval is 33 ms.
        XCTAssertFalse(streamRepeatDue(.visible, msSinceLastSubmit: 32, fps: 30))
        XCTAssertTrue(streamRepeatDue(.visible, msSinceLastSubmit: 33, fps: 30))
        XCTAssertTrue(streamRepeatDue(.visible, msSinceLastSubmit: 60_000, fps: 30))
        for reason in [StreamHiddenReason.windowHidden, .screenLocked, .suspended, .stopped] {
            XCTAssertFalse(
                streamRepeatDue(.hidden(reason), msSinceLastSubmit: 60_000, fps: 30), "\(reason)"
            )
        }
    }

    // A visible stream that keeps delivering says nothing.
    func testAHealthyStreamIsNoChange() {
        XCTAssertEqual(streamWatchdog(facts(msSinceLastFrame: 33)), .noChange)
    }
}
