import AppKit
import ApplicationServices
import Foundation
import XCTest

@testable import tentacle_desktop

/// The latch and the re-checks before anything is posted (d3b S4). Everything
/// here is pure: no TCC grant, no OS call, so it runs in CI.
///
/// Each test names the mutation it catches — a change that makes the OS less safe
/// must make one of these red.
final class ControlTests: XCTestCase {
    private let ready = ControlFacts(hotkey: true, inputTap: true)

    private func token(
        _ name: String,
        session: String = "tentacle-desktop · 1a2b3c4d",
        window: String? = "42",
        kind: String = "lease",
        expiresIn: TimeInterval = 600
    ) -> ArmedToken {
        ArmedToken(
            token: name,
            window: window,
            app: "TextEdit",
            title: "Untitled",
            session: session,
            kind: kind,
            expiresAt: expiresIn
        )
    }

    // MARK: - O13: nothing is armed on a helper nothing can stop

    // Mutation: drop the `controlsMissingReason` check from `arm` → a helper whose
    // tap failed arms anyway and the model's typing has no kill switch → red.
    func testArmIsRefusedWithoutLiveControls() {
        let latch = ActionLatch(clock: { 0 })
        let refused = latch.arm(token("a"), controls: ControlFacts(hotkey: false, inputTap: true))
        XCTAssertEqual(refused, .refused(code: "not_armed", message: "kill switch unavailable (hotkey)"))
        XCTAssertNil(latch.lookup("a"))
        XCTAssertFalse(latch.isArmed)

        let neither = latch.arm(token("b"), controls: ControlFacts(hotkey: false, inputTap: false))
        XCTAssertEqual(
            neither,
            .refused(code: "not_armed", message: "kill switch unavailable (hotkey, event tap)")
        )
        let noTap = latch.arm(token("c"), controls: ControlFacts(hotkey: true, inputTap: false))
        XCTAssertEqual(noTap, .refused(code: "not_armed", message: "kill switch unavailable (event tap)"))
        XCTAssertNil(latch.lookup("c"))
    }

    // MARK: - fix/desktop-input-monitoring

    // Owner's Mac: the tap was created (start-up snapshot true) but never enabled.
    // Mutation: make `probeControls` return `control.facts` (the snapshot) → the
    // probe says `inputTap: true` while `arm` refuses → red.
    func testProbeReportsTheLiveTapNotTheStartupSnapshot() {
        let control = DesktopControl(
            latch: ActionLatch(clock: { 0 }),
            emit: { _ in },
            tapIsLive: { _ in false }
        )
        control.note(ControlFacts(hotkey: true, inputTap: true))
        XCTAssertEqual(control.facts.inputTap, true)
        XCTAssertEqual(probeControls(control), ControlFacts(hotkey: true, inputTap: false))
        XCTAssertEqual(control.facts.inputTap, false)
    }

    // Mutation: drop the hint → the model gets no cause → red.
    func testArmRefusalNamesInputMonitoringOnlyWhenItIsMissing() async {
        let dead = DesktopControl(
            latch: ActionLatch(clock: { 0 }),
            emit: { _ in },
            tapIsLive: { _ in false },
            inputMonitoring: { false }
        )
        dead.note(ControlFacts(hotkey: true, inputTap: false))
        let refused = await armOutcome(token("a"), control: dead)
        XCTAssertEqual(
            refused,
            .refused(
                code: "not_armed",
                message:
                    "kill switch unavailable (event tap): grant Input Monitoring to tentacle-desktop (tentacle desktop setup)"
            )
        )

        // Granted but the tap is dead anyway (another cause): the exact old text.
        let other = DesktopControl(
            latch: ActionLatch(clock: { 0 }),
            emit: { _ in },
            tapIsLive: { _ in false },
            inputMonitoring: { true }
        )
        other.note(ControlFacts(hotkey: true, inputTap: false))
        let plain = await armOutcome(token("b"), control: other)
        XCTAssertEqual(
            plain,
            .refused(code: "not_armed", message: "kill switch unavailable (event tap)")
        )
    }

    func testControlsMissingReasonHintOnlyForTheTap() {
        let noTap = ControlFacts(hotkey: true, inputTap: false)
        XCTAssertEqual(
            controlsMissingReason(noTap, inputMonitoring: false),
            "kill switch unavailable (event tap)" + INPUT_MONITORING_HINT
        )
        XCTAssertEqual(
            controlsMissingReason(ControlFacts(hotkey: false, inputTap: true), inputMonitoring: false),
            "kill switch unavailable (hotkey)"
        )
        XCTAssertNil(
            controlsMissingReason(ControlFacts(hotkey: true, inputTap: true), inputMonitoring: false)
        )
    }

    func testControlsMissingReasonTable() {
        XCTAssertNil(controlsMissingReason(ControlFacts(hotkey: true, inputTap: true)))
        XCTAssertEqual(
            controlsMissingReason(ControlFacts(hotkey: false, inputTap: true)),
            "kill switch unavailable (hotkey)"
        )
        XCTAssertEqual(
            controlsMissingReason(ControlFacts(hotkey: true, inputTap: false)),
            "kill switch unavailable (event tap)"
        )
        XCTAssertEqual(
            controlsMissingReason(ControlFacts(hotkey: false, inputTap: false)),
            "kill switch unavailable (hotkey, event tap)"
        )
    }

    // MARK: - one session at a time, and a re-arm is an update

    // Mutation: let two sessions arm → the second session's typing lands in the
    // first session's leased window → red.
    func testAnotherSessionsArmIsBusy() {
        let latch = ActionLatch(clock: { 0 })
        XCTAssertEqual(latch.arm(token("a"), controls: ready), .armed(updated: false))
        XCTAssertEqual(
            latch.arm(token("b", session: "other · 9z8y7x6w"), controls: ready),
            .refused(code: "busy", message: "armed for another session")
        )
        // The same session may hold several tokens (a lease plus a one-shot).
        XCTAssertEqual(
            latch.arm(token("c", kind: "once"), controls: ready),
            .armed(updated: false)
        )
        XCTAssertEqual(latch.live().map(\.token), ["a", "c"])
    }

    // Mutation: treat a same-session re-arm as a refusal → the indicator's +10 min
    // can never lengthen a lease → red.
    func testSameSessionsReArmOnlyUpdatesTheExpiry() {
        let latch = ActionLatch(clock: { 0 })
        _ = latch.arm(token("a", expiresIn: 600), controls: ready)
        XCTAssertEqual(latch.arm(token("a", expiresIn: 1200), controls: ready), .armed(updated: true))
        XCTAssertEqual(latch.lookup("a")?.expiresAt, 1200)
        XCTAssertEqual(latch.live().count, 1)
    }

    // Mutation: let a token of another session arm under an EXISTING token name →
    // an op sent with the wrong session's token would act → red.
    func testReArmOfAnotherSessionsTokenIsBusy() {
        let latch = ActionLatch(clock: { 0 })
        _ = latch.arm(token("a"), controls: ready)
        XCTAssertEqual(
            latch.arm(token("a", session: "other · 9z8y7x6w"), controls: ready),
            .refused(code: "busy", message: "armed for another session")
        )
        XCTAssertEqual(latch.lookup("a")?.session, "tentacle-desktop · 1a2b3c4d")
    }

    func testDisarmIsIdempotent() {
        let latch = ActionLatch(clock: { 0 })
        _ = latch.arm(token("a"), controls: ready)
        XCTAssertEqual(latch.disarm("a")?.token, "a")
        XCTAssertNil(latch.disarm("a"))
        XCTAssertFalse(latch.isArmed)
    }

    // MARK: - the expiry backstop

    // Mutation: compare against wall time (or not at all) → a dead token keeps
    // accepting ops until TS's timer happens to fire → red.
    func testAnExpiredTokenIsNeverLookedUpAndIsReportedOnce() {
        var now: TimeInterval = 100
        let latch = ActionLatch(clock: { now })
        _ = latch.arm(token("a", expiresIn: now + 60), controls: ready)
        XCTAssertNotNil(latch.lookup("a"))
        now = 161
        XCTAssertNil(latch.lookup("a"))
        // `lookup` already dropped it; a second sweep reports nothing.
        XCTAssertTrue(latch.collectExpired().isEmpty)

        _ = latch.arm(token("b", expiresIn: now + 60), controls: ready)
        now = 300
        XCTAssertEqual(latch.collectExpired().map(\.token), ["b"])
        XCTAssertFalse(latch.isArmed)
    }

    // Mutation: clear only one token on a stop → the other keeps acting after the
    // person pressed the kill switch → red.
    func testClearAllReportsEveryTokenAndEmptiesTheLatch() {
        let latch = ActionLatch(clock: { 0 })
        _ = latch.arm(token("b", kind: "once"), controls: ready)
        _ = latch.arm(token("a"), controls: ready)
        XCTAssertEqual(latch.clearAll().map(\.token), ["a", "b"])
        XCTAssertTrue(latch.clearAll().isEmpty)
        XCTAssertNil(latch.lookup("a"))
    }

    // MARK: - the re-checks before posting

    // Mutation: drop the `moved` comparison (or make it always false) → the model
    // clicks the wrong spot after a resize → red.
    func testFrameMoved() {
        let frame = CGRect(x: 10, y: 20, width: 300, height: 200)
        XCTAssertFalse(frameMoved(expect: nil, actual: frame))
        XCTAssertFalse(frameMoved(expect: frame, actual: frame))
        // Two points of slack for the AX/CG rounding, not more.
        XCTAssertFalse(frameMoved(expect: frame, actual: frame.offsetBy(dx: 1.5, dy: -1.5)))
        XCTAssertTrue(frameMoved(expect: frame, actual: frame.offsetBy(dx: 3, dy: 0)))
        XCTAssertTrue(
            frameMoved(expect: frame, actual: CGRect(x: 10, y: 20, width: 340, height: 200))
        )
    }

    // MARK: - covered: who would receive the click

    // Finder's column view keeps files past the window's edge in its tree: the
    // desktop is under them, and no window covers anything. Mutation: always say
    // «another window» → red.
    func testANodePastTheWindowsEdgeIsOutOfViewNotCovered() {
        let window = CGRect(x: 404, y: 173, width: 920, height: 436)
        let message = { (x: Double, node: Bool) in
            coveredMessage(point: CGPoint(x: x, y: 254), window: window, aimsAtNode: node)
        }
        XCTAssertEqual(message(1351, true), NODE_OUT_OF_VIEW)
        XCTAssertEqual(message(700, true), "another window covers that spot")
        // A point the model chose itself is not a node to scroll to.
        XCTAssertEqual(message(1351, false), "another window covers that spot")
    }

    // A node under a sheet is in view: scrolling cannot help, a window covers it.
    // Mutation: always «scroll it into view» → red.
    func testANodeUnderASheetIsCoveredNotOutOfView() {
        XCTAssertEqual(unreachedNodeMessage(receiver: 7, window: "7"), NODE_OUT_OF_VIEW)
        XCTAssertEqual(unreachedNodeMessage(receiver: 55, window: "7"), "another window covers that spot")
        XCTAssertEqual(unreachedNodeMessage(receiver: nil, window: "7"), "another window covers that spot")
    }

    private let finder = CGPoint(x: 951, y: 478)
    private let elsewhere = CGPoint(x: 1560, y: 90)

    func testTheLeasedWindowAsReceiverIsNotCovered() {
        XCTAssertTrue(uncovered([finder], window: "2514") { _ in 2514 })
    }

    // A banner, another app's panel, the Dock, the helper's own open menu (a
    // number in no on-screen list). Mutation: always return true → red.
    func testAnyOtherReceiverIsCovered() {
        for other in [41, 5098, 37, 5103] {
            XCTAssertFalse(uncovered([finder], window: "2514") { _ in other }, "\(other)")
        }
    }

    // Mutation: accept `nil` (or 0) as clear → red.
    func testNoReceiverIsCovered() {
        XCTAssertFalse(uncovered([finder], window: "2514") { _ in nil })
        XCTAssertFalse(uncovered([finder], window: "2514") { _ in 0 })
        XCTAssertFalse(uncovered([finder], window: "0") { _ in 0 })
    }

    // Mutation: check only the first point → red.
    func testADragThatEndsOnAnotherReceiverIsCovered() {
        let drag = mouseReach(
            MouseAction(action: "drag", x: finder.x, y: finder.y, toX: elsewhere.x, toY: elsewhere.y)
        )
        XCTAssertFalse(uncovered(drag, window: "2514") { $0 == self.finder ? 2514 : 41 })
        XCTAssertTrue(uncovered(drag, window: "2514") { _ in 2514 })
    }

    // Mutation: drop the vertical flip → red.
    func testAWirePointIsFlippedAroundThePrimaryDisplay() {
        func flipped(_ x: CGFloat, _ y: CGFloat) -> CGPoint {
            appKitPoint(CGPoint(x: x, y: y), primaryHeight: 1117)
        }
        XCTAssertEqual(flipped(951, 478), CGPoint(x: 951, y: 639))
        // A display above the primary, then one to its left.
        XCTAssertEqual(flipped(100, -200), CGPoint(x: 100, y: 1317))
        XCTAssertEqual(flipped(-300, 50), CGPoint(x: -300, y: 1067))
    }

    // Mutation: hit-test only where a drag starts → a drag that ENDS over a
    // banner still reports a click there → red.
    func testADragIsHitTestedAtBothEnds() {
        XCTAssertEqual(
            mouseReach(MouseAction(action: "click", x: 10, y: 20)),
            [CGPoint(x: 10, y: 20)]
        )
        XCTAssertEqual(
            mouseReach(MouseAction(action: "drag", x: 10, y: 20, toX: 300, toY: 400)),
            [CGPoint(x: 10, y: 20), CGPoint(x: 300, y: 400)]
        )
        XCTAssertEqual(
            mouseReach(MouseAction(action: "scroll", x: 5, y: 6, deltaY: -1)),
            [CGPoint(x: 5, y: 6)]
        )
    }

    // MARK: - O13: the controls are LIVE, not a start-time snapshot

    // Mutation: arm against `control.facts` (what `start()` saw) instead of the
    // live read → a tap the OS revoked still reports `inputTap: true`, the arm
    // succeeds, and "any input of yours stops it" is dead while the model types
    // → red.
    func testArmReadsTheControlsLiveNotTheStartupSnapshot() async {
        var tapEnabled = true
        let control = DesktopControl(
            latch: ActionLatch(clock: { 0 }),
            emit: { _ in },
            tapIsLive: { _ in tapEnabled },
            // Pinned: the real read depends on the test host's TCC state.
            inputMonitoring: { true }
        )
        control.note(ControlFacts(hotkey: true, inputTap: true))
        let first = await armOutcome(token("a"), control: control)
        XCTAssertEqual(first, .armed(updated: false))

        // The OS takes the session tap away after start-up.
        tapEnabled = false
        let second = await armOutcome(token("b"), control: control)
        XCTAssertEqual(
            second,
            .refused(code: "not_armed", message: "kill switch unavailable (event tap)")
        )
        // And the snapshot now reports it: the read landed in `facts`.
        XCTAssertEqual(control.facts, ControlFacts(hotkey: true, inputTap: false))
        XCTAssertEqual(control.refreshFacts(), ControlFacts(hotkey: true, inputTap: false))
    }

    // Mutation: check Secure Event Input after the password field (or skip either)
    // → the model types into a password prompt → red.
    func testInputRefusalsInOrder() {
        XCTAssertNil(inputRefusal(secureInput: false, passwordField: false))
        XCTAssertEqual(
            inputRefusal(secureInput: false, passwordField: true),
            InputRefusal(code: "password_field", message: "the focused field is a password field")
        )
        XCTAssertEqual(
            inputRefusal(secureInput: true, passwordField: false),
            InputRefusal(code: "secure_input", message: "secure keyboard entry is on")
        )
        // Secure Event Input covers the whole keyboard, so it wins.
        XCTAssertEqual(
            inputRefusal(secureInput: true, passwordField: true)?.code,
            "secure_input"
        )
    }

    // MARK: - a person, or us?

    // Mutation: treat every event as the person's → the helper stops itself as
    // soon as it posts one key → red.
    func testEventOriginTellsOurEventsFromAPersons() {
        XCTAssertEqual(eventOrigin(marker: DESKTOP_EVENT_MARKER), .marked)
        XCTAssertEqual(eventOrigin(marker: 0), .human)
        XCTAssertEqual(eventOrigin(marker: DESKTOP_EVENT_MARKER &+ 1), .human)
        XCTAssertEqual(eventOrigin(marker: -1), .human)
    }

    // Mutation: act on a marked menu click → the model extends its own lease or
    // presses its own Stop (a "user" stop it caused) → red.
    func testAMarkedMenuClickOnlyClosesAndStops() {
        XCTAssertEqual(menuDecision(.stop, origin: .human), .act)
        XCTAssertEqual(menuDecision(.stop, origin: .marked), .closeAndStop)
        XCTAssertEqual(menuDecision(.extend(token: "a"), origin: .human), .act)
        // The one path that would let the model extend its own lease.
        XCTAssertEqual(menuDecision(.extend(token: "a"), origin: .marked), .closeAndStop)
    }

    func testStopReasonsAreTheTSSidesSpellings() {
        XCTAssertEqual(
            [
                StopReason.hotkey,
                StopReason.menu,
                StopReason.userInput,
                StopReason.windowClosed,
                StopReason.expired,
                StopReason.controlsLost,
            ],
            ["hotkey", "menu", "user-input", "window-closed", "expired", "controls-lost"]
        )
    }

    // fix/desktop-background-windows OD3: focus is no longer a stop, so a
    // trackpad gesture that switches apps must be the person's input. Mutation:
    // drop GESTURE_EVENT_TYPES from the mask → red.
    func testTheTapHearsKeysClicksTheWheelAndTrackpadGestures() {
        let mask = personEventMask()
        let raws: [UInt64] = [
            UInt64(CGEventType.keyDown.rawValue),
            UInt64(CGEventType.leftMouseDown.rawValue),
            UInt64(CGEventType.scrollWheel.rawValue),
            UInt64(NSEvent.EventType.gesture.rawValue),
            UInt64(NSEvent.EventType.magnify.rawValue),
            UInt64(NSEvent.EventType.swipe.rawValue),
            UInt64(NSEvent.EventType.rotate.rawValue),
            UInt64(NSEvent.EventType.smartMagnify.rawValue),
        ]
        for raw in raws {
            XCTAssertNotEqual(mask & (1 << raw), 0, "event type \(raw) missing from the tap mask")
        }
        // A pointer move counts while a step acts (feat/desktop-whole-pc P1), also
        // with a button held. Mutation: drop a type from the mask → red.
        for type in [CGEventType.mouseMoved, .leftMouseDragged, .rightMouseDragged, .otherMouseDragged] {
            XCTAssertNotEqual(mask & (1 << UInt64(type.rawValue)), 0, "\(type.rawValue) missing")
        }
    }
}
