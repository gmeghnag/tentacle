import XCTest

@testable import tentacle_desktop

/// docs/feat/live-video-hd.md: the named stream profiles. `.auto` is today's
/// constants byte-for-byte; `.hd` is the owner-chosen «Alta definizione»; the
/// wire carries only the NAME, and anything unknown is auto.
final class StreamProfileTests: XCTestCase {
    func testAutoIsTodaysConstants() {
        let auto = StreamProfile.auto
        XCTAssertEqual(auto.maxEdge, 1440)
        XCTAssertEqual(auto.fallbackEdge, 1280)
        XCTAssertEqual(auto.targetBps, 6_000_000)
        XCTAssertEqual(auto.minBps, 1_000_000)
        XCTAssertEqual(auto.maxBps, 6_000_000)
        XCTAssertEqual(auto.startQpFloor, 38)
        XCTAssertEqual(auto.halfResSeconds, 1.0)
        XCTAssertEqual(auto.name, "auto")
    }

    func testHdCaps() {
        let hd = StreamProfile.hd
        XCTAssertEqual(hd.name, "hd")
        XCTAssertEqual(hd.maxEdge, 2560)
        XCTAssertEqual(hd.fallbackEdge, 2048)
        XCTAssertEqual(hd.targetBps, 20_000_000)
        XCTAssertEqual(hd.maxBps, 20_000_000)
        XCTAssertEqual(hd.minBps, 1_000_000)
        XCTAssertEqual(hd.halfResSeconds, 0)
        XCTAssertEqual(hd.startQpFloor, HD_STREAM_START_QP_FLOOR)
    }

    // Mutation: map an unknown value to `.hd` → this is red.
    func testOnlyExactHdSelectsHd() {
        XCTAssertEqual(streamProfile("hd"), .hd)
        for raw in [nil, "x", "AUTO", "", "HD", "hd ", "auto"] as [String?] {
            XCTAssertEqual(streamProfile(raw), .auto, "\(String(describing: raw))")
        }
    }

    func testHdStartAndResumeAreFullResolution() {
        for event in [StreamKeyEvent.start, .resume] {
            let (decision, state) = keyframeDecision(
                event, state: KeyframeState(qpFloor: 30), targetBitrate: 20_000_000, now: 5,
                halfResSeconds: StreamProfile.hd.halfResSeconds
            )
            XCTAssertEqual(decision.scale, 1.0)
            XCTAssertTrue(decision.forceIdr)
            XCTAssertEqual(decision.qpFloor, 30)
            XCTAssertNil(state.halfResUntil)
            // No ramp end is owed later: the next frame is an ordinary one.
            let (next, _) = keyframeDecision(
                .frame, state: state, targetBitrate: 20_000_000, now: 99,
                halfResSeconds: 0
            )
            XCTAssertFalse(next.forceIdr)
            XCTAssertEqual(next.scale, 1.0)
        }
    }

    func testAutoStartIsStillHalfResolution() {
        let (decision, state) = keyframeDecision(
            .start, state: KeyframeState(), targetBitrate: 6_000_000, now: 5,
            halfResSeconds: StreamProfile.auto.halfResSeconds
        )
        XCTAssertEqual(decision.scale, 0.5)
        XCTAssertEqual(state.halfResUntil, 6)
    }

    func testDecodeRequestCarriesQuality() {
        let line = #"{"id":3,"op":"stream_start","token":"t","offer":"v=0","quality":"hd"}"#
        guard case let .request(request) = decodeRequest(line) else {
            return XCTFail("not a request")
        }
        XCTAssertEqual(request.quality, "hd")
        let plain = #"{"id":4,"op":"stream_start","token":"t","offer":"v=0"}"#
        guard case let .request(older) = decodeRequest(plain) else {
            return XCTFail("not a request")
        }
        XCTAssertNil(older.quality)
        let garbage = #"{"id":5,"op":"stream_start","quality":7}"#
        guard case let .request(odd) = decodeRequest(garbage) else {
            return XCTFail("not a request")
        }
        XCTAssertNil(odd.quality)
        XCTAssertEqual(streamProfile(odd.quality), .auto)
    }

    func testAutoOfferFrameHasNoMaxBps() throws {
        XCTAssertEqual(
            try sidecarCtrlFrame(offerCtrlMessage(offer: "v=0", ice: [])),
            try sidecarCtrlFrame(["t": "offer", "sdp": "v=0"])
        )
        let hd = try sidecarCtrlFrame(offerCtrlMessage(offer: "v=0", ice: [], maxBps: 20_000_000))
        XCTAssertTrue(String(decoding: hd, as: UTF8.self).contains(#""maxBps":20000000"#))
    }
}
