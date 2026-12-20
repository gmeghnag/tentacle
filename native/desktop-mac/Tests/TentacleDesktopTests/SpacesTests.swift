import XCTest

@testable import tentacle_desktop

/// P3 (docs/feat/desktop-whole-pc.md): a window that no screen shows.
final class SpacesTests: XCTestCase {
    private func place(
        hidden: Bool = false, _ spaces: SpacesOfWindow?, minimized: Bool = false
    ) -> OffScreen {
        offScreen(appHidden: hidden, spaces: spaces, minimized: { minimized })
    }

    // Mutation: `minimized` for everything off screen, as before → red.
    func testEachReasonHasItsOwnName() {
        let here = SpacesOfWindow(current: true)
        XCTAssertEqual(place(SpacesOfWindow(other: true)), .space)
        XCTAssertEqual(place(here, minimized: true), .minimized)
        XCTAssertEqual(place(hidden: true, here), .hidden)
        XCTAssertEqual(place(here), .unknown)
        XCTAssertEqual(place(SpacesOfWindow()), .unknown, "a window its app never showed")
        XCTAssertEqual(place(nil, minimized: true), .minimized, "a macOS without the call")
        XCTAssertEqual(place(nil), .unknown)
    }

    // One slow app must not be asked for a window whose place is already known.
    func testAccessibilityIsAskedOnlyWhenItDecides() {
        for (hidden, spaces) in [(true, nil), (false, SpacesOfWindow(other: true)), (false, SpacesOfWindow())] {
            _ = offScreen(appHidden: hidden, spaces: spaces, minimized: {
                XCTFail("asked")
                return false
            })
        }
    }

    private func fact(onScreen: Bool) -> WindowFact {
        WindowFact(id: "7", pid: 1, app: "TextEdit", title: "", frame: .zero, onScreen: onScreen)
    }

    // Mutation: look once → red.
    func testAWindowBroughtBackIsWaitedFor() async throws {
        var looks = 0
        var brought = 0
        let found = try await broughtBack(
            fact(onScreen: false),
            shown: {
                looks += 1
                return looks < 12 ? nil : fact(onScreen: true)
            },
            ways: [{ brought += 1 }], pause: {}, clock: ticking(0.1)
        )
        XCTAssertTrue(found.onScreen)
        XCTAssertEqual(brought, 1)
    }

    func testAWindowThatStaysAwayIsSaidSo() async {
        do {
            _ = try await broughtBack(fact(onScreen: false), shown: { nil }, ways: [{}], pause: {}, clock: ticking(1))
            XCTFail("it never came")
        } catch let error as HelperError {
            XCTAssertEqual(error.code, FailureCode.notFocused)
            XCTAssertTrue(error.message.contains(NOT_ON_SCREEN))
        } catch { XCTFail("\(error)") }
    }

    // Two windows of one title: the first item may show the other one.
    // Mutation: only the first way → red.
    func testEachWayIsTriedUntilTheWindowItselfIsShown() async throws {
        var tried: [Int] = []
        let found = try await broughtBack(
            fact(onScreen: false),
            shown: { tried.last == 2 ? fact(onScreen: true) : nil },
            ways: [1, 2, 3].map { way in { tried.append(way) } }, pause: {}, clock: ticking(1)
        )
        XCTAssertTrue(found.onScreen)
        XCTAssertEqual(tried, [1, 2])
    }

    // The person's touch between two ways: nothing more is pressed.
    // Nor before the first one: the menus of a slow app take seconds to read.
    // Nor is one in the last wait told as «macOS did not bring it back».
    // Mutation: no `stillArmed` in the loop, after it, or only from the second way on → red.
    func testAPauseRefusesTheWaysThatAreLeft() async {
        for before in [0, 1, 2] {
            var tried = 0
            do {
                _ = try await broughtBack(
                    fact(onScreen: false), shown: { nil },
                    ways: [{ tried += 1 }, { tried += 1 }], pause: {}, clock: ticking(1),
                    stillArmed: {
                        if tried == before {
                            throw HelperError(code: FailureCode.notArmed, message: "paused")
                        }
                    }
                )
                XCTFail("it went on")
            } catch let error as HelperError {
                XCTAssertEqual(error.code, FailureCode.notArmed)
                XCTAssertEqual(tried, before)
            } catch { XCTFail("\(error)") }
        }
    }

    private func item(_ title: String, _ identifier: String = SHOW_WINDOW_ITEM) -> WindowMenuItem<Int> {
        WindowMenuItem(identifier: identifier, title: title, element: 0)
    }

    // Mutation: match on the title alone → a command of the same name is pressed → red.
    func testOnlyTheWindowsOwnItemsArePressed() {
        let menu = [
            item("Minimize", "performMiniaturize:"), item("a.txt", "deleteDocument:"),
            item("a.txt"), item("b.txt"), item("a.txt"), item(""),
        ]
        XCTAssertEqual(itemsOfWindow(titled: "a.txt", in: menu).count, 2)
        XCTAssertEqual(itemsOfWindow(titled: "A.txt", in: menu).count, 0)
        XCTAssertEqual(itemsOfWindow(titled: "", in: menu).count, 0)
        XCTAssertEqual(
            itemsOfWindow(titled: "a.txt", in: Array(repeating: item("a.txt"), count: 9)).count, SAME_TITLE_MAX
        )
    }

    // Mutation: `no_such_window`, as before → the model starts the app again → red.
    func testAnOpenWindowThatAccessibilityDoesNotGiveIsNeverNoSuchWindow() {
        let away = noAXWindow(fact(onScreen: false))
        XCTAssertEqual(away.code, FailureCode.notFocused)
        XCTAssertTrue(away.message.contains(NOT_ON_SCREEN))
        let kept = noAXWindow(fact(onScreen: true))
        XCTAssertEqual(kept.code, FailureCode.internalError)
        XCTAssertTrue(kept.message.contains("is open"))
    }

    /// A clock that goes on by `step` each time it is read.
    private func ticking(_ step: TimeInterval) -> () -> TimeInterval {
        var now: TimeInterval = 0
        return {
            now += step
            return now
        }
    }

    // Each look took 60 ms on a real Mac. Mutation: count the looks → red.
    func testTheWaitGoesByTheClockNotByTheLooks() async {
        var looks = 0
        _ = try? await broughtBack(
            fact(onScreen: false),
            shown: {
                looks += 1
                return nil
            },
            ways: [{}], pause: {}, clock: ticking(0.5)
        )
        XCTAssertEqual(looks, 5)
    }

    // It fits in the time an act has (30 s) with room to spare.
    func testEveryWayFitsInTheTimeOfAnAct() {
        XCTAssertLessThanOrEqual(Double(SAME_TITLE_MAX) * BRING_BACK_SECONDS, 10)
    }
}
