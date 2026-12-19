import Foundation
import XCTest

@testable import tentacle_desktop

/// The TypeScript rigs fake this helper from ONE file,
/// `packages/tools/test/support/mac-helper-facts.json`. It must say what the helper
/// really offers: a rig that assumed a pause nobody had built proved behaviour the
/// owner's Mac never ran (docs/fix/live-video-encoder.md, review round 2).
///
/// Red here = the helper's capabilities changed: correct the file, then run the
/// desktop suites, which take their default helper from it.
final class HelperFactsTests: XCTestCase {
    private func facts() throws -> [String: Any] {
        let root = (0..<5).reduce(URL(fileURLWithPath: #filePath)) { url, _ in
            url.deletingLastPathComponent()
        }
        let file = root.appendingPathComponent("packages/tools/test/support/mac-helper-facts.json")
        let json = try JSONSerialization.jsonObject(with: Data(contentsOf: file))
        return try XCTUnwrap(json as? [String: Any])
    }

    // Mutation: add `"pause": true` to the file (or to `ControlFacts.json`) → red.
    func testTheRigsProbeIsThisHelpersOwn() throws {
        // The probe's own code, read-only (no prompt, no capture); only the facts of THIS
        // machine — grants, lock, sidecar — are set to a Mac where all is in place.
        var outcome = liveProbe(
            unisolated: false, controls: ControlFacts(hotkey: true, inputTap: true))
        outcome.state = .ok
        outcome.detail = nil
        outcome.screenRecording = true
        outcome.accessibility = true
        outcome.inputMonitoring = true
        outcome.stream = true
        let probe = try XCTUnwrap(try facts()["probe"] as? [String: Any])
        XCTAssertEqual(probe as NSDictionary, outcome.json as NSDictionary)
    }

    func testTheRigsOpsAreThisHelpersOwn() throws {
        let ops = try XCTUnwrap(try facts()["ops"] as? [String])
        XCTAssertEqual(Set(ops), Set(HelperOp.allCases.map(\.rawValue)))
    }
}
