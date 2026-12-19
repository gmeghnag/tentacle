import AppKit
import CoreGraphics
import XCTest
@testable import tentacle_desktop

/// docs/feat/desktop-whole-pc.md D4/D5: who counts as «at this Mac», and what the
/// helper says when a consent must end with nothing armed.
final class PresenceTests: XCTestCase {
    private func control(
        _ events: @escaping (DesktopEvent) -> Void = { _ in }
    ) -> DesktopControl {
        DesktopControl(
            latch: ActionLatch(clock: { 0 }), emit: events, tapIsLive: { _ in true },
            inputMonitoring: { true }
        )
    }

    private func key(marker: Int64) throws -> CGEvent {
        let event = try XCTUnwrap(
            CGEvent(keyboardEventSource: nil, virtualKey: 0, keyDown: true))
        event.setIntegerValueField(.eventSourceUserData, value: marker)
        return event
    }

    func testTheOpIsKnownAndItsReplyHasTheTSShape() {
        XCTAssertEqual(HelperOp(rawValue: "presence"), .presence)
        let known = presenceResult(
            session: SessionFacts(onConsole: true, screenLocked: false), idle: 1.5)
        XCTAssertEqual(
            known as NSDictionary,
            ["onConsole": true, "screenLocked": false, "hidIdleMs": 1500] as NSDictionary)
        // Locked is said as a fact, not as a refusal; an unknown idle is ABSENT.
        let locked = SessionFacts(onConsole: true, screenLocked: true)
        for idle in [nil, TimeInterval.infinity] {
            XCTAssertEqual(
                presenceResult(session: locked, idle: idle) as NSDictionary,
                ["onConsole": true, "screenLocked": true] as NSDictionary)
        }
    }

    // Mutation: note every event, marked ones too → the agent's own clicks keep
    // «present» true for ever → red.
    func testOnlyAPersonsEventsCountAsInput() throws {
        let control = control()
        control.tapFired(type: .keyDown, event: try key(marker: DESKTOP_EVENT_MARKER))
        XCTAssertNil(control.humanInput.idle())
        control.tapFired(type: .keyDown, event: try key(marker: 0))
        XCTAssertNotNil(control.humanInput.idle())
    }

    func testIdleGrowsAndAnOlderInputNeverMovesItBack() {
        var now: TimeInterval = 1000
        let input = HumanInput(clock: { now })
        XCTAssertNil(input.idle())
        input.note(ago: 60)
        XCTAssertEqual(input.idle(), 60)
        now += 30
        input.note(ago: 500)
        XCTAssertEqual(input.idle(), 90)
        input.note()
        XCTAssertEqual(input.idle(), 0)
    }

    // Nothing is armed between two actions, so no op sees this lock.
    // Mutation: do not observe the lock → unlocked again, the consent still lends → red.
    func testALockedScreenEndsTheConsentsWithNothingArmed() {
        let center = NotificationCenter()
        var events: [DesktopEvent] = []
        let control = DesktopControl(
            latch: ActionLatch(clock: { 0 }), emit: { events.append($0) }, tapIsLive: { _ in true },
            inputMonitoring: { true }, lockCenter: center
        )
        center.post(name: Notification.Name("com.apple.screenIsUnlocked"), object: nil)
        XCTAssertEqual(events, [])
        center.post(name: Notification.Name("com.apple.screenIsLocked"), object: nil)
        XCTAssertEqual(events, [DesktopEvent(event: "stopped", token: "*", reason: "locked")])
        withExtendedLifetime(control) {}
    }

    // Mutation: emit only for armed tokens → a consent between two actions
    // survives the kill switch → red.
    func testTheKillSwitchSpeaksWithNothingArmed() {
        var events: [DesktopEvent] = []
        control { events.append($0) }.hotKeyPressed()
        XCTAssertEqual(events, [DesktopEvent(event: "stopped", token: "*", reason: "hotkey")])
    }

    private let here = SessionFacts(onConsole: true, screenLocked: false)
    private let news = DesktopEvent(event: "presence", token: "*", reason: nil)

    // An older TS ends the helper over an event it does not know, and never asks.
    // Mutations: emit on every key, or to a TS that never asked → red.
    func testTheFirstInputIsToldOnceAndOnlyToOneWhoWasToldNobodyIsHere() throws {
        var events: [DesktopEvent] = []
        let control = control { events.append($0) }
        control.tapFired(type: .keyDown, event: try key(marker: 0))
        XCTAssertEqual(events, [], "nobody asked")
        // Asked while someone is here: nothing to tell.
        _ = control.presence(session: { self.here })
        control.tapFired(type: .keyDown, event: try key(marker: 0))
        XCTAssertEqual(events, [])
        // Told «nobody» (another user's session in front): the next input is news, once.
        _ = control.presence(session: { SessionFacts(onConsole: false, screenLocked: false) })
        control.tapFired(type: .keyDown, event: try key(marker: DESKTOP_EVENT_MARKER))
        XCTAssertEqual(events, [], "the agent's own key is not a person")
        control.tapFired(type: .keyDown, event: try key(marker: 0))
        control.tapFired(type: .keyDown, event: try key(marker: 0))
        XCTAssertEqual(events, [news])
    }

    // An input between the facts' read and the reply is not lost.
    // Mutation: `willAnswer` after the read → red.
    func testAnInputDuringTheReadIsTold() throws {
        var events: [DesktopEvent] = []
        let control = control { events.append($0) }
        let event = try key(marker: 0)
        _ = control.presence(session: {
            control.tapFired(type: .keyDown, event: event)
            return self.here
        })
        XCTAssertEqual(events, [news])
    }

    func testAnotherUsersSessionAndAWakeAreTold() {
        let center = NotificationCenter()
        var events: [DesktopEvent] = []
        let control = DesktopControl(
            latch: ActionLatch(clock: { 0 }), emit: { events.append($0) }, tapIsLive: { _ in true },
            inputMonitoring: { true }, workspaceCenter: center
        )
        let names = [
            NSWorkspace.sessionDidResignActiveNotification,
            NSWorkspace.sessionDidBecomeActiveNotification,
            NSWorkspace.didWakeNotification,
        ]
        for name in names { center.post(name: name, object: nil) }
        XCTAssertEqual(events, [], "nobody asked")
        _ = control.presence(session: { self.here })
        for name in names { center.post(name: name, object: nil) }
        XCTAssertEqual(events, [news, news, news])
    }
}
