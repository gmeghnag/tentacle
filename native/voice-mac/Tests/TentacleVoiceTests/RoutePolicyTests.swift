import XCTest

@testable import tentacle_voice

/// Fix round 1 (owner's live run 16/12): duplex defaults from the numbers, and a
/// route change that waits, rebuilds, retries, then errors clearly.
final class RoutePolicyTests: XCTestCase {
    // (4) built-in speakers -> half-duplex; AirPods (Bluetooth) -> full-duplex.
    func testAutoIsHalfOnSpeakersAndFullOnBluetooth() {
        XCTAssertFalse(RoutePolicy.fullDuplex(requested: .auto, bluetooth: false, vpActive: true))
        XCTAssertTrue(RoutePolicy.fullDuplex(requested: .auto, bluetooth: true, vpActive: false))
    }

    func testHalfIsAlwaysHalf() {
        XCTAssertFalse(RoutePolicy.fullDuplex(requested: .half, bluetooth: true, vpActive: false))
    }

    /// (2) full requested but voice processing failed on a non-headset route: the
    /// echo is not cancelled, so the helper degrades to half-duplex, never to no voice.
    func testFullDegradesToHalfWithoutAecOrHeadset() {
        XCTAssertTrue(RoutePolicy.fullDuplex(requested: .full, bluetooth: false, vpActive: true))
        XCTAssertFalse(RoutePolicy.fullDuplex(requested: .full, bluetooth: false, vpActive: false))
        XCTAssertTrue(RoutePolicy.fullDuplex(requested: .full, bluetooth: true, vpActive: false))
    }

    func testHeadsetUsesTheLowerLevelFloor() {
        XCTAssertEqual(RoutePolicy.levelFloor(bluetooth: true), BargeInGate.headsetLevelFloorDbfs)
        XCTAssertEqual(RoutePolicy.levelFloor(bluetooth: false), BargeInGate.levelFloorDbfs)
    }

    func testDuplexModeParse() {
        XCTAssertEqual(DuplexMode(argument: "full"), .full)
        XCTAssertEqual(DuplexMode(argument: "half"), .half)
        XCTAssertEqual(DuplexMode(argument: "auto"), .auto)
        XCTAssertEqual(DuplexMode(argument: "bogus"), .auto)
    }

    // (3) route settle + retry + clear error.
    private final class Harness {
        var queued: [(TimeInterval, () -> Void)] = []
        var attempts = 0
        var failUntil = 0
        var gaveUp = 0
        lazy var rebuilder = RouteRebuilder(
            delays: [0.4, 1.0, 2.0],
            schedule: { [unowned self] delay, work in queued.append((delay, work)) },
            attempt: { [unowned self] in
                attempts += 1
                if attempts <= failUntil { throw HelperError.routeLost }
            },
            onGaveUp: { [unowned self] in gaveUp += 1 }
        )

        /// Run the next scheduled step; returns its delay.
        @discardableResult func step() -> TimeInterval? {
            guard !queued.isEmpty else { return nil }
            let (delay, work) = queued.removeFirst()
            work()
            return delay
        }
    }

    func testWaitsForTheRouteToSettleBeforeRebuilding() {
        let h = Harness()
        h.rebuilder.routeChanged()
        XCTAssertEqual(h.attempts, 0)
        XCTAssertEqual(h.queued.first?.0, 0.4)
        h.step()
        XCTAssertEqual(h.attempts, 1)
        XCTAssertEqual(h.gaveUp, 0)
        XCTAssertTrue(h.queued.isEmpty)
    }

    func testRetriesThenSucceeds() {
        let h = Harness()
        h.failUntil = 2
        h.rebuilder.routeChanged()
        XCTAssertEqual(h.step(), 0.4)
        XCTAssertEqual(h.step(), 1.0)
        XCTAssertEqual(h.step(), 2.0)
        XCTAssertEqual(h.attempts, 3)
        XCTAssertEqual(h.gaveUp, 0)
    }

    func testGivesUpExactlyOnceWithAClearError() {
        let h = Harness()
        h.failUntil = 99
        h.rebuilder.routeChanged()
        while h.step() != nil {}
        XCTAssertEqual(h.attempts, 3)
        XCTAssertEqual(h.gaveUp, 1)
        XCTAssertEqual(HelperError.routeLost.text, "the audio route changed and could not be restored")
    }

    /// Several notifications while the route flaps settle into ONE rebuild.
    func testBurstOfChangesCoalescesIntoOneRebuild() {
        let h = Harness()
        h.rebuilder.routeChanged()
        h.rebuilder.routeChanged()
        h.rebuilder.routeChanged()
        while h.step() != nil {}
        XCTAssertEqual(h.attempts, 1)
    }
}
