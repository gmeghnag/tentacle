import XCTest

@testable import tentacle_desktop

/// `close` says «closed» only for a window that is gone (docs/fix/desktop-hand-test.md).
final class CloseTests: XCTestCase {
    /// A window, and what was done to it.
    private final class Window {
        var open = true
        var fullScreen = false
        /// Does its button work?
        var closes = true
        var closesInFullScreen = false
        var leaves = true
        /// Leaving full screen: on the screen for a moment, then on no Space until that time.
        var backAfter: TimeInterval = 1
        private(set) var left: TimeInterval?
        private(set) var pressedAt: TimeInterval = 0
        private var onItsWay: Bool { left.map { now > $0 + 0.2 && now < $0 + backAfter } ?? false }
        var done: [String] = []
        var armed: ([String]) -> Bool = { _ in true }
        private var now: TimeInterval = 0

        func close() async throws -> Bool {
            try await closedWindow(
                press: {
                    self.done.append("press")
                    self.pressedAt = self.now
                    if self.closes, !self.fullScreen || self.closesInFullScreen, !self.onItsWay {
                        self.open = false
                    }
                },
                gone: { !self.open || self.onItsWay },
                settled: { self.open && !self.onItsWay },
                fullScreen: { self.fullScreen },
                leaveFullScreen: {
                    self.done.append("leave")
                    if self.leaves { (self.fullScreen, self.left) = (false, self.now) }
                },
                pause: {},
                clock: {
                    self.now += 0.1
                    return self.now
                },
                stillArmed: {
                    if !self.armed(self.done) {
                        throw HelperError(code: FailureCode.stopped, message: "paused")
                    }
                }
            )
        }
    }

    private func full(_ change: (Window) -> Void = { _ in }) -> Window {
        let window = Window()
        window.fullScreen = true
        change(window)
        return window
    }

    func testAnOrdinaryWindowIsPressedOnce() async throws {
        let window = Window()
        let closed = try await window.close()
        XCTAssertTrue(closed)
        XCTAssertEqual(window.done, ["press"])
    }

    // The live find: «closed» for a window that was still there. Its app may be asking first.
    // Mutation: `true` after the press, as before → red; a second press → red.
    func testOneThatStaysOpenIsSaidSoAndIsNotPressedAgain() async throws {
        for (window, done) in [(Window(), ["press"]), (full(), ["leave", "press"])] {
            window.closes = false
            let closed = try await window.close()
            XCTAssertFalse(closed)
            XCTAssertEqual(window.done, done)
        }
    }

    // Live, a window with two tabs. Mutation: press as soon as it says it is out of full
    // screen, or count from before it went → red.
    func testOneInFullScreenIsPressedWhenItHasBeenBackForAWhile() async throws {
        let window = full()
        let closed = try await window.close()
        XCTAssertTrue(closed)
        XCTAssertEqual(window.done, ["leave", "press"])
        let left = try XCTUnwrap(window.left)
        XCTAssertGreaterThanOrEqual(window.pressedAt, left + window.backAfter + SETTLED_SECONDS)
    }

    // Mutation: press all the same, or ask `gone` → red.
    func testOneThatIsStillOnItsWayIsNotPressed() async throws {
        let window = full { $0.backAfter = 1_000 }
        let closed = try await window.close()
        XCTAssertFalse(closed)
        XCTAssertEqual(window.done, ["leave"])
    }

    // Mutation: give up when it does not leave → red.
    func testOneThatDoesNotLeaveFullScreenIsPressedOnceAsItIs() async throws {
        for closes in [true, false] {
            let window = full { ($0.leaves, $0.closesInFullScreen) = (false, closes) }
            let closed = try await window.close()
            XCTAssertEqual(closed, closes)
            XCTAssertEqual(window.done, ["leave", "press"])
        }
    }

    // Mutation: drop either `stillArmed` → red.
    func testAPauseOrAStopRefusesTheRest() async {
        for steps in [[], ["leave"]] {
            let window = full()
            window.armed = { $0 != steps }
            do {
                _ = try await window.close()
                XCTFail("it went on")
            } catch { XCTAssertEqual(window.done, steps) }
        }
    }
}
