import ApplicationServices
import Foundation
import XCTest

@testable import tentacle_desktop

/// The helper's pure side (docs/feat/desktop-control-d2.md Tests): everything
/// here holds with NO TCC grant, so it runs in CI (`bun run desktop:test`).
///
/// The shapes asserted are the ones `packages/tools/src/desktop-wire.ts` parses;
/// a field renamed on one side without the other is what this file catches.
final class ProtocolTests: XCTestCase {
    // MARK: - request decoding

    func testDecodesTheFourOpsTheTSSideSends() {
        // The exact lines `encodeDesktopRequest` produces (protocol.test parity).
        let probe = decodeRequest(#"{"id":5,"op":"probe","protocol":1}"#)
        XCTAssertEqual(
            probe,
            .request(HelperRequest(id: 5, op: "probe", protocolNumber: 1))
        )
        let shot = decodeRequest(#"{"id":6,"op":"shot","window":"42","maxEdge":768}"#)
        XCTAssertEqual(
            shot,
            .request(
                HelperRequest(id: 6, op: "shot", window: "42", maxEdge: 768)
            )
        )
        let tree = decodeRequest(#"{"id":7,"op":"tree","window":"42","maxNodes":800}"#)
        XCTAssertEqual(
            tree,
            .request(HelperRequest(id: 7, op: "tree", window: "42", maxNodes: 800))
        )
        let windows = decodeRequest(#"{"id":8,"op":"windows"}"#)
        XCTAssertEqual(windows, .request(HelperRequest(id: 8, op: "windows")))
    }

    // Mutation: `.strict()` decoding (reject an unknown member) → a newer
    // tentacle's extra field breaks the helper → red.
    func testAnUnknownMemberIsIgnored() {
        let decoded = decodeRequest(#"{"id":1,"op":"probe","protocol":1,"future":true}"#)
        XCTAssertEqual(decoded, .request(HelperRequest(id: 1, op: "probe", protocolNumber: 1)))
    }

    // Mutation: default a garbage line to "serve something" → the wire answers
    // an id nobody waits on → red (id 0 is the id-less answer).
    func testGarbageAndAMissingIdAreUnparseable() {
        XCTAssertEqual(decodeRequest(#"{"id": 11, "op": "probe""#), .unparseable)
        XCTAssertEqual(decodeRequest("not json at all"), .unparseable)
        XCTAssertEqual(decodeRequest(#"{"op":"probe"}"#), .unparseable)
        XCTAssertEqual(decodeRequest(#"{"id":-3,"op":"probe"}"#), .unparseable)
        XCTAssertEqual(decodeRequest(#"{"id":"5","op":"probe"}"#), .unparseable)
    }

    // Mutation: accept any `op` as known → an unlisted op would be attempted
    // instead of refused with bad_request → red.
    func testAnUnknownOpIsCarriedButNotKnown() {
        let decoded = decodeRequest(#"{"id":9,"op":"click","window":"1"}"#)
        guard case let .request(request) = decoded else { return XCTFail("expected a request") }
        XCTAssertEqual(request.op, "click")
        XCTAssertNil(request.known)
        // The whole op surface, in wire order (d3b: the acting eight landed).
        XCTAssertEqual(
            HelperOp.allCases.map(\.rawValue),
            [
                "probe", "windows", "shot", "tree",
                "arm", "disarm", "input", "focus", "launch", "close",
                "clipboard_read", "clipboard_write",
            ]
        )
    }

    // Mutation: leave the number at 1 (or the probe without `controls`) → TS sees
    // a v1 helper, offers the read-only three and the owner's tools vanish → red.
    func testTheHelperSpeaksProtocolTwo() {
        XCTAssertEqual(HELPER_PROTOCOL_VERSION, 2)
        let outcome = ProbeOutcome(
            state: .ok,
            detail: nil,
            screenRecording: true,
            accessibility: true,
            controls: ControlFacts(hotkey: true, inputTap: false)
        )
        let json = outcome.json
        XCTAssertEqual(json["protocol"] as? Int, 2)
        XCTAssertEqual(json["controls"] as? [String: Bool], ["hotkey": true, "inputTap": false])
        // A probe with no controls at all is still a well-formed line (fail closed).
        let bare = ProbeOutcome(state: .ok, detail: nil, screenRecording: true, accessibility: true)
        XCTAssertEqual(bare.json["controls"] as? [String: Bool], ["hotkey": false, "inputTap": false])
    }

    // Mutation: drop `expect`, `input` or `expiresInMs` from the decode → an acting
    // op loses its target check or its deadline → red.
    func testDecodesTheActingOpsTheTSSideSends() {
        let arm = decodeRequest(
            #"{"id":10,"op":"arm","token":"t1","window":"42","app":"TextEdit","title":"Untitled","session":"proj · 1a2b3c4d","kind":"lease","expiresInMs":600000}"#
        )
        XCTAssertEqual(
            arm,
            .request(
                HelperRequest(
                    id: 10,
                    op: "arm",
                    window: "42",
                    token: "t1",
                    app: "TextEdit",
                    title: "Untitled",
                    session: "proj · 1a2b3c4d",
                    kind: "lease",
                    expiresInMs: 600000
                )
            )
        )
        // `arm` with no window is legal: a `launch`/clipboard token has none.
        let launchArm = decodeRequest(
            #"{"id":11,"op":"arm","token":"t2","kind":"once","expiresInMs":30000}"#
        )
        guard case let .request(launched) = launchArm else { return XCTFail("expected a request") }
        XCTAssertNil(launched.window)
        XCTAssertEqual(launched.known, .arm)

        let input = decodeRequest(
            #"{"id":12,"op":"input","token":"t1","window":"42","expect":{"x":0,"y":0,"w":800,"h":600},"input":{"kind":"keys","chords":["cmd+s"]}}"#
        )
        XCTAssertEqual(
            input,
            .request(
                HelperRequest(
                    id: 12,
                    op: "input",
                    window: "42",
                    token: "t1",
                    expect: CGRect(x: 0, y: 0, width: 800, height: 600),
                    input: .keys(["cmd+s"])
                )
            )
        )

        let clipboard = decodeRequest(
            #"{"id":13,"op":"clipboard_write","token":"t2","text":"hello"}"#
        )
        XCTAssertEqual(
            clipboard,
            .request(HelperRequest(id: 13, op: "clipboard_write", token: "t2", text: "hello"))
        )
        let close = decodeRequest(#"{"id":14,"op":"close","token":"t1","window":"42"}"#)
        XCTAssertEqual(close, .request(HelperRequest(id: 14, op: "close", window: "42", token: "t1")))
        let focus = decodeRequest(#"{"id":15,"op":"focus","token":"t1","window":"42"}"#)
        XCTAssertEqual(focus, .request(HelperRequest(id: 15, op: "focus", window: "42", token: "t1")))
        let launch = decodeRequest(
            #"{"id":16,"op":"launch","token":"t2","app":"TextEdit","args":["-n"]}"#
        )
        XCTAssertEqual(
            launch,
            .request(HelperRequest(id: 16, op: "launch", token: "t2", app: "TextEdit", args: ["-n"]))
        )
    }

    // Mutation: give the event an `id` → the TS side reads it as a malformed reply
    // and kills the child (losing every lease the wrong way) → red.
    func testEncodesEventsWithNoId() throws {
        XCTAssertEqual(
            try encodeEvent(DesktopEvent(event: "stopped", token: "t1", reason: "hotkey")),
            #"{"event":"stopped","reason":"hotkey","token":"t1"}"#
        )
        XCTAssertEqual(
            try encodeEvent(DesktopEvent(event: "extend", token: "t1", reason: nil)),
            #"{"event":"extend","token":"t1"}"#
        )
    }

    // MARK: - reply encoding

    // Mutation: put `result` under another key, or omit `ok` → the TS
    // `parseDesktopReply` returns null and the link kills the child → red.
    func testEncodesTheRepliesTheTSSideParses() throws {
        let ok = try encodeReply(.ok(id: 3, result: ["windows": [], "displays": []]))
        XCTAssertEqual(
            ok,
            #"{"id":3,"ok":true,"result":{"displays":[],"windows":[]}}"#
        )
        let failure = try encodeReply(.failure(id: 4, code: "no_such_window", message: "gone"))
        XCTAssertEqual(
            failure,
            #"{"error":{"code":"no_such_window","message":"gone"},"id":4,"ok":false}"#
        )
    }

    // Mutation: send the grants as a string, or under another name → `status`
    // loses a line and the contract table fails → red.
    func testProbeResultCarriesProtocolOsStateAndGrants() {
        let outcome = ProbeOutcome(
            state: .ok,
            detail: nil,
            screenRecording: true,
            accessibility: true
        )
        let json = outcome.json
        XCTAssertEqual(json["protocol"] as? Int, HELPER_PROTOCOL_VERSION)
        XCTAssertEqual(json["os"] as? String, "darwin")
        XCTAssertEqual(json["state"] as? String, "ok")
        let grants = json["grants"] as? [String: Bool]
        XCTAssertEqual(grants, ["screenRecording": true, "accessibility": true])
        XCTAssertNil(json["detail"])
    }

    // MARK: - the password rule

    // Mutation: encode `value` for a password node → the model reads a secret
    // straight off `desktop_tree` → red.
    func testAPasswordNodeNeverEncodesItsValue() {
        var node = NodeFact(i: 2, depth: 1, role: "AXTextField", name: "Password")
        node.password = true
        node.value = "hunter2"
        let json = node.json
        XCTAssertNil(json["value"])
        XCTAssertEqual(json["password"] as? Bool, true)

        var ordinary = NodeFact(i: 3, role: "AXStaticText")
        ordinary.value = "hello"
        XCTAssertEqual(ordinary.json["value"] as? String, "hello")
        XCTAssertNil(ordinary.json["password"])
    }

    // MARK: - the state table

    // Mutation: check the locked flag before the console session (or skip
    // either) → an ssh session reports `locked` and the person chases the wrong
    // thing → red.
    func testTheProbeStateTableInOrder() {
        let ok = SessionFacts(onConsole: true, screenLocked: false)
        let ssh = SessionFacts(onConsole: false, screenLocked: false)
        let locked = SessionFacts(onConsole: true, screenLocked: true)

        XCTAssertEqual(probeState(session: ok, screenRecording: true, accessibility: true).state, .ok)
        XCTAssertNil(probeState(session: ok, screenRecording: true, accessibility: true).detail)
        XCTAssertEqual(probeState(session: ssh, screenRecording: true, accessibility: true).state, .noDesktop)
        XCTAssertEqual(probeState(session: locked, screenRecording: true, accessibility: true).state, .locked)
        // Both grants are required (decision 3): one missing names exactly which.
        let screenOnly = probeState(session: ok, screenRecording: true, accessibility: false)
        XCTAssertEqual(screenOnly.state, .noPermission)
        XCTAssertEqual(screenOnly.detail, "Accessibility")
        let axOnly = probeState(session: ok, screenRecording: false, accessibility: true)
        XCTAssertEqual(axOnly.detail, "Screen Recording")
        let neither = probeState(session: ok, screenRecording: false, accessibility: false)
        XCTAssertEqual(neither.detail, "Screen Recording and Accessibility")
        // The session wins over the grants: nothing to capture anyway.
        XCTAssertEqual(probeState(session: ssh, screenRecording: false, accessibility: false).state, .noDesktop)
    }

    func testSessionFactsReadTheCGKeys() {
        XCTAssertEqual(
            sessionFacts(["kCGSSessionOnConsoleKey": 1, "CGSSessionScreenIsLocked": 0]),
            SessionFacts(onConsole: true, screenLocked: false)
        )
        XCTAssertEqual(
            sessionFacts(["kCGSSessionOnConsoleKey": 1, "CGSSessionScreenIsLocked": 1]),
            SessionFacts(onConsole: true, screenLocked: true)
        )
        // An ssh session has no dictionary at all.
        XCTAssertEqual(sessionFacts(nil), SessionFacts(onConsole: false, screenLocked: false))
    }

    // MARK: - the disclaim plan

    // Mutation: serve without the disclaim when the SPI is missing → the helper
    // silently runs attributed to the terminal (decision 1) → red.
    func testDisclaimPlanTable() {
        XCTAssertEqual(disclaimPlan(symbolFound: true, alreadyDisclaimed: false), .respawn)
        XCTAssertEqual(disclaimPlan(symbolFound: true, alreadyDisclaimed: true), .serve)
        XCTAssertEqual(disclaimPlan(symbolFound: false, alreadyDisclaimed: false), .serveUnisolated)
        XCTAssertEqual(disclaimPlan(symbolFound: false, alreadyDisclaimed: true), .serve)
        // An unisolated helper is never "ok", whatever the OS says.
        XCTAssertEqual(liveProbe(unisolated: true).state, .noPermission)
        XCTAssertEqual(liveProbe(unisolated: true).detail, UNISOLATED_DETAIL)
    }

    // MARK: - the shot's size rule

    // Mutation: report the window's point frame as pixels (or ignore `maxEdge`)
    // → a Retina window answers 2× and over the tool's bound → red.
    func testTheShotIsScaledSoTheLongEdgeFits() {
        let wide = CGRect(x: 0, y: 0, width: 1600, height: 900)
        let scaled = targetPixelSize(frame: wide, maxEdge: 768, scale: 2)
        XCTAssertEqual(max(scaled.width, scaled.height), 768)
        // A window already inside the bound keeps its pixel size (never upscaled).
        let small = CGRect(x: 0, y: 0, width: 200, height: 100)
        XCTAssertEqual(targetPixelSize(frame: small, maxEdge: 768, scale: 1), CGSize(width: 200, height: 100))
    }
}
