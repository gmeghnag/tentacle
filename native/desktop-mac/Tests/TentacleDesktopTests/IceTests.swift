import Foundation
import XCTest

@testable import tentacle_desktop

/// LV4 (docs/feat/live-lv4.md tests §6): a `stream_start` may carry our relay's
/// ICE servers; they are decoded, bounded, and reach the sidecar's ctrl frame
/// only when non-empty (the LV1 frame stays byte-identical without TURN).
final class IceTests: XCTestCase {
    private func request(_ line: String) -> HelperRequest? {
        if case let .request(request) = decodeRequest(line) { return request }
        return nil
    }

    func testIceIsDecodedAndBounded() throws {
        let ok = request(#"{"id":1,"op":"stream_start","token":"t","offer":"v=0","ice":[{"urls":["stun:h:3478"],"username":"u","credential":"c"}]}"#)
        XCTAssertEqual(
            try streamIce(XCTUnwrap(ok)),
            [IceServer(urls: ["stun:h:3478"], username: "u", credential: "c")]
        )
        // Absent → none (LV1).
        let plain = request(#"{"id":1,"op":"stream_start","token":"t","offer":"v=0"}"#)
        XCTAssertEqual(try streamIce(XCTUnwrap(plain)), [])
        // Malformed, too many servers / URLs, or an oversize string → bad_request.
        let longURL = "stun:" + String(repeating: "h", count: 600)
        for bad in [
            #""ice":"x""#,
            #""ice":[{"urls":"stun:h"}]"#,
            #""ice":[{"urls":[]}]"#,
            #""ice":[{"urls":["stun:a","stun:b","stun:c","stun:d","stun:e"]}]"#,
            #""ice":[{"urls":["stun:a"]},{"urls":["stun:a"]},{"urls":["stun:a"]},{"urls":["stun:a"]},{"urls":["stun:a"]}]"#,
            "\"ice\":[{\"urls\":[\"\(longURL)\"]}]",
        ] {
            let decoded = try XCTUnwrap(request("{\"id\":1,\"op\":\"stream_start\",\"token\":\"t\",\"offer\":\"v=0\",\(bad)}"))
            XCTAssertThrowsError(try streamIce(decoded), bad)
        }
    }

    func testOfferFrameWithoutIceIsLV1ByteForByte() throws {
        XCTAssertEqual(
            try sidecarCtrlFrame(offerCtrlMessage(offer: "v=0", ice: [])),
            try sidecarCtrlFrame(["t": "offer", "sdp": "v=0"])
        )
        let withIce = try sidecarCtrlFrame(offerCtrlMessage(
            offer: "v=0", ice: [IceServer(urls: ["stun:h:3478"], username: "u", credential: nil)]
        ))
        let text = String(decoding: withIce, as: UTF8.self)
        XCTAssertTrue(text.contains(#""ice":[{"urls":["stun:h:3478"],"username":"u"}]"#), text)
    }
}
