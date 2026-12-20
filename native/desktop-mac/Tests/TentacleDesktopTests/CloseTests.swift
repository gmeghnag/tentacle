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
        var hasButton = true
        /// What happens while its app is asked for the button.
        var whileRead: (Window) -> Void = { _ in }
        var leaves = true
        /// Leaving full screen: on the screen for a moment, then on no Space until that time.
        var backAfter: TimeInterval = 1
        private(set) var left: TimeInterval?
        private(set) var pressedAt: TimeInterval = 0
        private var onItsWay: Bool { left.map { now > $0 + 0.2 && now < $0 + backAfter } ?? false }
        var done: [String] = []
        var armed: ([String]) -> Bool = { _ in true }
        private var now: TimeInterval = 0

        func close() async throws -> CloseOutcome {
            try await closedWindow(
                button: {
                    self.whileRead(self)
                    return !self.hasButton ? nil : {
                        self.done.append("press")
                        self.pressedAt = self.now
                        if self.closes, !self.fullScreen || self.closesInFullScreen, !self.onItsWay {
                            self.open = false
                        }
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
        XCTAssertEqual(closed, .closed)
        XCTAssertEqual(window.done, ["press"])
    }

    // The live find: «closed» for a window that was still there. Its app may be asking first.
    // Mutation: `true` after the press, as before → red; a second press → red.
    func testOneThatStaysOpenIsSaidSoAndIsNotPressedAgain() async throws {
        for (window, done) in [(Window(), ["press"]), (full(), ["leave", "press"])] {
            window.closes = false
            let closed = try await window.close()
            XCTAssertEqual(closed, .open)
            XCTAssertEqual(window.done, done)
        }
    }

    // Live, a window with two tabs. Mutation: press as soon as it says it is out of full
    // screen, or count from before it went → red.
    func testOneInFullScreenIsPressedWhenItHasBeenBackForAWhile() async throws {
        let window = full()
        let closed = try await window.close()
        XCTAssertEqual(closed, .closed)
        XCTAssertEqual(window.done, ["leave", "press"])
        let left = try XCTUnwrap(window.left)
        XCTAssertGreaterThanOrEqual(window.pressedAt, left + window.backAfter + SETTLED_SECONDS)
    }

    // Mutation: press all the same, or ask `gone` → red.
    func testOneThatIsStillOnItsWayIsNotPressed() async throws {
        let window = full { $0.backAfter = 1_000 }
        let closed = try await window.close()
        XCTAssertEqual(closed, .notPressed)
        XCTAssertEqual(window.done, ["leave"])
    }

    // Mutation: give up when it does not leave → red.
    func testOneThatDoesNotLeaveFullScreenIsPressedOnceAsItIs() async throws {
        for closes in [true, false] {
            let window = full { ($0.leaves, $0.closesInFullScreen) = (false, closes) }
            let closed = try await window.close()
            XCTAssertEqual(closed, closes ? .closed : .open)
            XCTAssertEqual(window.done, ["leave", "press"])
        }
    }

    // An app slow to give its button: the person's stop in that time holds.
    // Mutation: look at the token before the button is read → red.
    func testAStopWhileTheButtonIsReadComesBeforeThePress() async {
        let window = Window()
        window.whileRead = { $0.armed = { _ in false } }
        do {
            _ = try await window.close()
            XCTFail("it went on")
        } catch { XCTAssertEqual(window.done, []) }
    }

    // Mutation: say it was pressed → red.
    func testOneWhoseButtonWentAwayIsNotPressed() async throws {
        let window = Window()
        window.hasButton = false
        let closed = try await window.close()
        XCTAssertEqual(closed, .notPressed)
    }

    // Mutation: `notPressed` with no look at the token → the pause is not told → red.
    func testAPauseWhileItLeavesFullScreenIsSaid() async {
        let window = full { $0.backAfter = 1_000 }
        var looks = 0
        window.armed = { _ in
            looks += 1
            return looks == 1
        }
        do {
            _ = try await window.close()
            XCTFail("the pause was not said")
        } catch { XCTAssertEqual(window.done, ["leave"]) }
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
