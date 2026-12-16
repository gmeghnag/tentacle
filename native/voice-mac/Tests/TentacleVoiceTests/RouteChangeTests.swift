import XCTest

@testable import tentacle_voice

/// Review finding 1 (docs/feat/voice-mac-engine.md): a configuration change
/// while no listen is open must NOT rebuild the engine — `stop()` keeps the
/// engine, so a guard on `engine != nil` would start the mic with no listen.
final class RouteChangeTests: XCTestCase {
    func testAnIdleCaptureIgnoresAConfigurationChange() {
        XCTAssertEqual(Capture.routeChangeAction(capturing: false, hasEngine: true), .ignore)
    }

    func testWithoutAnEngineNothingRebuilds() {
        XCTAssertEqual(Capture.routeChangeAction(capturing: true, hasEngine: false), .ignore)
    }

    func testACapturingEngineIsRebuilt() {
        XCTAssertEqual(Capture.routeChangeAction(capturing: true, hasEngine: true), .rebuild)
    }
}
