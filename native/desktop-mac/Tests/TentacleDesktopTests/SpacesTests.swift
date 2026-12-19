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
            bring: { brought += 1 }, pause: {}
        )
        XCTAssertTrue(found.onScreen)
        XCTAssertEqual(brought, 1)
    }

    func testAWindowThatStaysAwayIsSaidSo() async {
        do {
            _ = try await broughtBack(fact(onScreen: false), shown: { nil }, bring: {}, pause: {})
            XCTFail("it never came")
        } catch let error as HelperError {
            XCTAssertEqual(error.code, FailureCode.notFocused)
            XCTAssertTrue(error.message.contains(NOT_ON_SCREEN))
        } catch { XCTFail("\(error)") }
    }

    // It fits in the time an act has (30 s) with room to spare.
    func testTheWaitIsTwoSeconds() {
        XCTAssertEqual(Double(BRING_BACK_ATTEMPTS) * Double(FOCUS_POLL_NANOS) / 1e9, 2)
    }
}
