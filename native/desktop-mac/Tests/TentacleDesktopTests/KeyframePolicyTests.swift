import XCTest

@testable import tentacle_desktop

/// The IDR rules (docs/feat/live-lv1.md LV1a step 2): no periodic keyframes,
/// a 200 ms-of-link budget, a QP floor that learns from the last IDR's bytes,
/// and a half-res IDR on start/resume. Pure, so no VideoToolbox runs here.
final class KeyframePolicyTests: XCTestCase {
    private let sixMbit = 6_000_000

    private func decide(
        _ event: StreamKeyEvent,
        _ state: KeyframeState = KeyframeState(),
        now: TimeInterval = 0,
        bitrate: Int? = nil
    ) -> (KeyframeDecision, KeyframeState) {
        keyframeDecision(event, state: state, targetBitrate: bitrate ?? sixMbit, now: now)
    }

    // Mutation: a periodic-IDR interval sneaks in → one of the hour's frames
    // forces an IDR (this is red).
    func testNoPeriodicKeyframesOverAnHour() {
        var state = KeyframeState()
        var forced = 0
        for frame in 0..<(30 * 3600) {
            let (decision, next) = decide(.frame, state, now: Double(frame) / 30)
            if decision.forceIdr { forced += 1 }
            state = next
        }
        XCTAssertEqual(forced, 0)
        XCTAssertNil(state.lastIdrAt)
    }

    // The budget is 200 ms of link: 6 Mbit/s ⇒ 150 KB; the eval's acceptance.
    func testIdrBudgetIsTwoHundredMillisecondsOfLink() {
        XCTAssertEqual(idrBudgetBytes(targetBitrate: 3_000_000), 75_000)
        XCTAssertEqual(idrBudgetBytes(targetBitrate: 6_000_000), 150_000)
        XCTAssertEqual(idrBudgetBytes(targetBitrate: 10_000_000), 250_000)
        XCTAssertEqual(KEYFRAME_BUDGET_SECONDS, 0.200)
    }

    // Start and resume are the only places an IDR is forced with no request.
    func testStartAndResumeForceAnIdrAtHalfResolution() {
        for event in [StreamKeyEvent.start, .resume] {
            let (decision, state) = decide(event, now: 100)
            XCTAssertTrue(decision.forceIdr, "\(event)")
            XCTAssertEqual(decision.scale, 0.5, "\(event)")
            XCTAssertEqual(state.halfResUntil, 100 + KEYFRAME_HALF_RES_SECONDS, "\(event)")
        }
    }

    // Mutation: drop the coalescing window → a burst of PLIs re-encodes 30 IDRs/s.
    func testRequestsInsideHalfASecondCoalesce() {
        let atIdr = KeyframeState(lastIdrAt: 10, lastIdrBytes: 40_000)
        let inside = decide(.keyframeRequest, atIdr, now: 10.49)
        XCTAssertFalse(inside.0.forceIdr)
        let atBoundary = decide(.keyframeRequest, atIdr, now: 10.5)
        XCTAssertTrue(atBoundary.0.forceIdr)
        XCTAssertEqual(KEYFRAME_COALESCE_SECONDS, 0.5)
    }

    // Mutation: learn from a half-res IDR → its small byte count decays the floor
    // and the next FULL IDR overshoots the budget.
    func testHalfResolutionIdrsTeachTheFloorNothing() {
        let state = KeyframeState(qpFloor: 40, halfResUntil: 10)
        let budget = idrBudgetBytes(targetBitrate: sixMbit)
        let (_, small) = decide(.accessUnit(bytes: 20_000, keyframe: true), state, now: 2)
        XCTAssertEqual(small.qpFloor, 40)
        let (_, large) = decide(.accessUnit(bytes: budget * 2, keyframe: true), state, now: 2)
        XCTAssertEqual(large.qpFloor, 40)
        // …and after the ramp the same measurements DO teach it.
        let (_, learned) = decide(.accessUnit(bytes: budget * 2, keyframe: true), state, now: 12)
        XCTAssertEqual(learned.qpFloor, 44)
    }

    // A request with no IDR yet (or a long time after one) is honoured.
    func testARequestAfterTheWindowForcesAnIdr() {
        XCTAssertTrue(decide(.keyframeRequest, now: 1).0.forceIdr)
        XCTAssertTrue(
            decide(.keyframeRequest, KeyframeState(lastIdrAt: 1), now: 9).0.forceIdr
        )
    }

    // Mutation: no learning → an over-budget IDR keeps being produced (E9's
    // 865 KB). The floor steps up, and decays back down once under budget.
    func testTheQpFloorRisesAfterAnOverBudgetIdrAndDecaysAfterUnder() {
        var state = KeyframeState()
        var floor = 0
        let budget = idrBudgetBytes(targetBitrate: sixMbit)
        for step in 0..<3 {
            let (_, next) = decide(.accessUnit(bytes: budget + 1, keyframe: true), state, now: 1)
            state = next
            floor = state.qpFloor
            XCTAssertEqual(floor, (step + 1) * KEYFRAME_QP_STEP)
            XCTAssertEqual(state.lastIdrBytes, budget + 1)
            let (decision, _) = decide(.keyframeRequest, state, now: 5)
            XCTAssertEqual(decision.qpFloor, floor)
        }
        // Under the budget (with the decay margin): the floor walks back down,
        // 12 → 6 in three steps, and stops at 0 rather than going negative.
        for _ in 0..<6 {
            let (_, next) = decide(
                .accessUnit(bytes: Int(Double(budget) * KEYFRAME_UNDER_BUDGET_RATIO), keyframe: true),
                state,
                now: 9
            )
            state = next
        }
        XCTAssertEqual(state.qpFloor, 0)
        XCTAssertEqual(KEYFRAME_UNDER_BUDGET_RATIO, 0.5)
    }

    // The floor is clamped: never past the encoder's top QP (51), never negative.
    func testTheQpFloorIsClamped() {
        var state = KeyframeState(qpFloor: KEYFRAME_QP_FLOOR_MAX)
        for _ in 0..<5 {
            let (_, next) = decide(
                .accessUnit(bytes: idrBudgetBytes(targetBitrate: sixMbit) * 4, keyframe: true),
                state,
                now: 1
            )
            state = next
        }
        XCTAssertEqual(state.qpFloor, KEYFRAME_QP_FLOOR_MAX)

        state = KeyframeState(qpFloor: 0)
        let (_, next) = decide(.accessUnit(bytes: 10, keyframe: true), state, now: 1)
        XCTAssertEqual(next.qpFloor, 0)
    }

    // Between the budget and the decay margin the floor neither rises nor falls.
    func testAnIdrNearTheBudgetHoldsTheFloor() {
        let budget = idrBudgetBytes(targetBitrate: sixMbit)
        let state = KeyframeState(qpFloor: 8)
        let (_, next) = decide(.accessUnit(bytes: budget, keyframe: true), state, now: 1)
        XCTAssertEqual(next.qpFloor, 8)
    }

    // Mutation: half resolution forever (soft after the resume) or never.
    func testTheHalfResIdrRampsBackToFullSize() {
        let (_, afterStart) = decide(.start, now: 0)
        XCTAssertEqual(decide(.frame, afterStart, now: 0.5).0.scale, 0.5)
        XCTAssertEqual(decide(.frame, afterStart, now: 0.99).0.scale, 0.5)
        XCTAssertEqual(decide(.frame, afterStart, now: 1.0).0.scale, 1.0)
        // A request after the ramp is a FULL-size IDR (only start/resume halve).
        XCTAssertEqual(decide(.keyframeRequest, afterStart, now: 2).0.scale, 1.0)
    }

    // A non-keyframe access unit teaches the policy nothing (no measured IDR).
    func testNonKeyframeAccessUnitsDoNotMoveTheFloor() {
        let state = KeyframeState(qpFloor: 8)
        let (_, next) = decide(.accessUnit(bytes: 999_999, keyframe: false), state, now: 1)
        XCTAssertEqual(next.qpFloor, 8)
        XCTAssertNil(next.lastIdrAt)
    }

    // The measured IDR is what the coalescing window counts from.
    func testAnIdrAccessUnitStampsTheCoalescingClock() {
        let (_, next) = decide(.accessUnit(bytes: 40_000, keyframe: true), KeyframeState(), now: 12)
        XCTAssertEqual(next.lastIdrAt, 12)
        XCTAssertFalse(decide(.keyframeRequest, next, now: 12.2).0.forceIdr)
    }

    // Mutation: let the ramp end be an ordinary frame → the full-res session's
    // first frame is VT's implicit, FLOORLESS IDR (measured 271 KB of a 150 KB
    // budget) and, on resume, a P-frame the receiver cannot decode at all
    // (docs/feat/live-lv1.md Review #1, HIGH). The ramp end is a policy event:
    // a forced, floored IDR at full size, exactly once.
    func testTheRampEndIsAForcedFlooredIdrAtFullSize() {
        let state = KeyframeState(qpFloor: 38, halfResUntil: 10)
        let (decision, next) = decide(.frame, state, now: 10)
        XCTAssertTrue(decision.forceIdr, "the ramp end owes an IDR")
        XCTAssertEqual(decision.scale, 1.0, "…at full resolution")
        XCTAssertEqual(decision.qpFloor, 38, "…with the learned floor installed")
        XCTAssertNil(next.halfResUntil, "…once, not on every frame after it")
        let after = decide(.frame, next, now: 10.04).0
        XCTAssertFalse(after.forceIdr)
        XCTAssertEqual(after.scale, 1.0)
    }

    // Both ramp ends, because the resume one is the one that makes the first
    // post-hidden frame of the full session decodable.
    func testBothRampEndsForceTheFullResIdr() {
        for event in [StreamKeyEvent.start, .resume] {
            let (_, ramping) = decide(event, now: 100)
            let midRamp = decide(.frame, ramping, now: 100.5).0
            XCTAssertFalse(midRamp.forceIdr, "\(event)")
            XCTAssertEqual(midRamp.scale, 0.5, "\(event)")
            let end = decide(.frame, ramping, now: 100 + KEYFRAME_HALF_RES_SECONDS).0
            XCTAssertTrue(end.forceIdr, "\(event) ramp end")
            XCTAssertEqual(end.scale, 1.0, "\(event) ramp end")
        }
    }

    // A request that lands on the ramp end IS that IDR: full size, floored, and
    // the ramp does not come back.
    func testARequestOnTheRampEndIsTheFullResIdr() {
        let state = KeyframeState(qpFloor: 40, halfResUntil: 10)
        let (decision, next) = decide(.keyframeRequest, state, now: 10)
        XCTAssertTrue(decision.forceIdr)
        XCTAssertEqual(decision.scale, 1.0)
        XCTAssertEqual(decision.qpFloor, 40)
        XCTAssertNil(next.halfResUntil)
    }

    // The ramp-end IDR is full size, so unlike a half-res one its bytes DO teach
    // the floor (otherwise the full session runs floorless after the ramp).
    func testTheRampEndIdrTeachesTheFloor() {
        let (_, atEnd) = decide(.frame, KeyframeState(qpFloor: 38, halfResUntil: 10), now: 10)
        let (_, learned) = decide(
            .accessUnit(bytes: idrBudgetBytes(targetBitrate: sixMbit) * 2, keyframe: true),
            atEnd,
            now: 10
        )
        XCTAssertEqual(learned.qpFloor, 38 + KEYFRAME_QP_STEP)
    }
}
