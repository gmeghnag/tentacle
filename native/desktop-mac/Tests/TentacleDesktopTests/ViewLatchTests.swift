import AppKit
import CoreGraphics
import Foundation
import XCTest

@testable import tentacle_desktop

/// feat/desktop-live-view-manual slice 1: a person's VIEW token (kind `view`)
/// lives in `DesktopControl.viewLatch`, which no acting op reads.
///
/// The acting ops are the ones whose body calls `actingToken` / `tokenOnly` /
/// `actingWindow` in `main.swift` (`rg -n "actingToken|tokenOnly|actingWindow"`):
/// input, focus, close, launch, clipboard_read, clipboard_write. The first test
/// also pins the op list, so a new op is classified (acting or not) on purpose.
final class ViewLatchTests: XCTestCase {
    private let ready = ControlFacts(hotkey: true, inputTap: true)

    private func token(
        _ name: String,
        kind: String = "lease",
        session: String = "tentacle-desktop · 1a2b3c4d",
        window: String? = "42",
        expiresIn: TimeInterval = 600
    ) -> ArmedToken {
        ArmedToken(
            token: name, window: window, app: "Mail", title: "Inbox",
            session: session, kind: kind, expiresAt: expiresIn
        )
    }

    private func view(_ name: String, device: String = "iPhone", expiresIn: TimeInterval = 1800)
        -> ArmedToken
    {
        token(name, kind: "view", session: "\(device) · Mail", expiresIn: expiresIn)
    }

    final class Events: @unchecked Sendable {
        private let lock = NSLock()
        private var list: [DesktopEvent] = []
        func add(_ event: DesktopEvent) { lock.lock(); list.append(event); lock.unlock() }
        var all: [DesktopEvent] { lock.lock(); defer { lock.unlock() }; return list }
    }

    private func rig(
        tap: Bool = true, hotkey: Bool = true, factory: LiveStreamFactory? = nil,
        confirm: (() async -> Bool)? = nil
    ) -> (DesktopControl, Events) {
        let events = Events()
        let control = DesktopControl(
            latch: ActionLatch(clock: { 0 }),
            iconConfirm: confirm,
            emit: { events.add($0) },
            tapIsLive: { _ in tap },
            inputMonitoring: { true },
            streamFactory: factory ?? LiveStreamsTests.FakeFactory(),
            windowExists: { _ in true }
        )
        control.note(ControlFacts(hotkey: hotkey, inputTap: tap))
        return (control, events)
    }

    /// The acting ops and a request each one would otherwise accept.
    private static let actingRequests: [HelperOp: String] = [
        .input: #"{"id":1,"op":"input","token":"v","window":"42","input":{"kind":"type","text":"x"}}"#,
        .focus: #"{"id":1,"op":"focus","token":"v","window":"42"}"#,
        .close: #"{"id":1,"op":"close","token":"v","window":"42"}"#,
        .launch: #"{"id":1,"op":"launch","token":"v","app":"Mail"}"#,
        .clipboardRead: #"{"id":1,"op":"clipboard_read","token":"v"}"#,
        .clipboardWrite: #"{"id":1,"op":"clipboard_write","token":"v","text":"x"}"#,
    ]

    /// The ops that never act (read-only, lifecycle, the stream's own pair).
    private static let notActing: Set<HelperOp> = [
        .probe, .windows, .shot, .tree, .resolve, .arm, .disarm, .streamStart, .streamStop,
    ]

    // LOAD-BEARING. Mutation: arm a view into `control.latch` (main.swift
    // `armResult` → `armOutcome` for kind view, or `DesktopControl.viewLatch =
    // latch`) → the view token passes `actingToken` → every op below is red.
    func testAViewTokenIsNotArmedForEveryActingOp() async throws {
        let (control, _) = rig()
        let armed = await control.armView(view("v"))
        XCTAssertEqual(armed, .armed(updated: false))
        XCTAssertNotNil(control.viewLatch.lookup("v"))
        // Every op is classified: a new one fails here until someone decides.
        XCTAssertEqual(
            Set(HelperOp.allCases),
            Self.notActing.union(Self.actingRequests.keys),
            "classify the new op: acting (needs the front door) or not"
        )
        for (op, line) in Self.actingRequests {
            guard case let .request(request) = decodeRequest(line) else {
                XCTFail("unparseable \(op)")
                continue
            }
            do {
                _ = try await tentacle_desktop.perform(op, request: request, unisolated: true, control: control)
                XCTFail("\(op) acted on a view token")
            } catch let failure as HelperError {
                XCTAssertEqual(failure.code, FailureCode.notArmed, "\(op): \(failure.message)")
            }
        }
    }

    // Mutation: make `armView` go through `armOutcome` / the acting latch → the
    // agent's arm of another session is `busy` → red.
    func testAViewNeverMakesTheAgentBusyNorHoldsTheActingLatch() async {
        let (control, _) = rig()
        let armed = await control.armView(view("v"))
        XCTAssertEqual(armed, .armed(updated: false))
        XCTAssertFalse(control.latch.isArmed)
        let agent = await armOutcome(token("a", session: "another session"), control: control)
        XCTAssertEqual(agent, .armed(updated: false))
        XCTAssertNotNil(control.viewLatch.lookup("v"))
    }

    // O1. Mutation: require `controls.ready` for a view → no tap = refused → red;
    // drop the hotkey check → a view with a dead kill switch arms → red.
    func testAViewNeedsTheHotkeyButNotTheInputTap() async {
        let (noTap, _) = rig(tap: false)
        let armed = await noTap.armView(view("v"))
        XCTAssertEqual(armed, .armed(updated: false))
        let (noHotkey, _) = rig(hotkey: false)
        let dead = await noHotkey.armView(view("v"))
        XCTAssertEqual(
            dead,
            .refused(code: "not_armed", message: "kill switch unavailable (hotkey)")
        )
        XCTAssertNil(noHotkey.viewLatch.lookup("v"))
        // A lease / once token is never armed through the view door.
        XCTAssertEqual(
            noTap.viewLatch.armView(token("l"), hotkey: true).outcome,
            .refused(code: "bad_request", message: "a view needs kind view and a window")
        )
    }

    // Q3: the Mac ALWAYS shows who watches, so a view the bar cannot show is never
    // armed. Mutation: drop `confirmIcon` from `armView` → it arms → red.
    func testAViewIsRefusedWhenTheIconCannotBeShown() async {
        let (control, events) = rig(confirm: { false })
        let outcome = await control.armView(view("v"))
        XCTAssertEqual(
            outcome, .refused(code: "not_armed", message: "the indicator could not be shown")
        )
        XCTAssertNil(control.viewLatch.lookup("v"))
        XCTAssertTrue(events.all.isEmpty)
    }

    // The person can stop while the arm waits for the icon. Mutation: pass
    // `since + 99` → a stop (or a disarm) during it is lost, the view arms → red.
    func testAStopOrADisarmDuringTheIconWaitRefusesTheView() async {
        for way in ["hotkey", "disarm"] {
            var act: () -> Void = {}
            let (control, _) = rig(confirm: {
                act()
                return true
            })
            act = { [unowned control] in
                if way == "hotkey" {
                    control.stopAll(reason: StopReason.hotkey)
                } else {
                    control.disarm("v")
                }
            }
            let outcome = await control.armView(view("v"))
            XCTAssertEqual(
                outcome, .refused(code: "not_armed", message: "stopped while arming"), way
            )
            XCTAssertNil(control.viewLatch.lookup("v"), way)
        }
    }

    // Mutation: drop the replacement in `armView` → two views held → red.
    func testASecondViewSupersedesTheFirst() async {
        let (control, events) = rig()
        _ = await control.armView(view("v1"))
        let second = await control.armView(view("v2", device: "iPad"))
        XCTAssertEqual(second, .armed(updated: false))
        XCTAssertNil(control.viewLatch.lookup("v1"))
        XCTAssertNotNil(control.viewLatch.lookup("v2"))
        XCTAssertEqual(
            events.all.map { "\($0.token):\($0.reason ?? "")" },
            ["v1:superseded"]
        )
    }

    // Mutation: `stopAll(reason: userInput)` with views → the person's typing
    // ends the view → red.
    func testAPersonsInputStopsTheAgentNotTheView() async throws {
        let (control, events) = rig()
        _ = control.latch.arm(token("a"), controls: ready)
        _ = await control.armView(view("v"))
        guard let key = CGEvent(keyboardEventSource: nil, virtualKey: 0, keyDown: true) else {
            XCTFail("no CGEvent")
            return
        }
        control.tapFired(type: .keyDown, event: key)
        XCTAssertNil(control.latch.lookup("a"))
        XCTAssertNotNil(control.viewLatch.lookup("v"))
        XCTAssertEqual(events.all.map { "\($0.token):\($0.reason ?? "")" }, ["a:user-input"])
    }

    // live-video-encoder (owner 2026-12-18): when the person touches the Mac while the
    // model holds a lease with a live picture, only the MODEL stops: the same stream
    // goes on under a view, no action can go out, and every other end still ends it.
    // Mutation: `streams.stop` for a user-input stop → the stream ends → red.
    func testAPersonsInputKeepsTheLeasesPictureButNotItsControl() async throws {
        let factory = LiveStreamsTests.FakeFactory()
        let (control, events) = rig(factory: factory)
        _ = control.latch.arm(token("a"), controls: ready)
        _ = try await control.streams.start(token: "a", offer: "v=0 offer")
        guard let handle = factory.made.last, let key = CGEvent(
            keyboardEventSource: nil, virtualKey: 0, keyDown: true)
        else {
            XCTFail("no stream or CGEvent")
            return
        }
        // Input at the start, then again in the middle, then repeatedly.
        for _ in 0..<3 {
            control.tapFired(type: .keyDown, event: key)
            XCTAssertEqual(handle.stops, 0, "the picture must go on")
            XCTAssertTrue(control.streams.isActive)
        }
        XCTAssertNil(control.latch.lookup("a"), "no acting token while paused")
        XCTAssertEqual(control.viewLatch.lookup("a")?.kind, "view")
        XCTAssertEqual(factory.made.count, 1, "no second stream")
        XCTAssertTrue(handle.stillLeased(), "the stream's own check still holds")
        // No action can go out: every acting op reads only the acting latch (nil above).
        // Every other end still ends the picture at once.
        control.stopAll(reason: StopReason.hotkey)
        XCTAssertEqual(handle.stops, 1)
        XCTAssertFalse(handle.stillLeased())
        XCTAssertEqual(events.all.map { $0.reason ?? "" }.filter { $0 == "user-input" }.count, 1)
    }

    // Resumed then extended: the kept picture follows the lease's NEW deadline.
    // Mutation: drop `followKeptPicture` → the picture ends at the old deadline → red.
    func testTheKeptPictureFollowsTheLeasesNewDeadline() async throws {
        var now: TimeInterval = 0
        let factory = LiveStreamsTests.FakeFactory()
        let control = DesktopControl(
            latch: ActionLatch(clock: { now }), emit: { _ in }, tapIsLive: { _ in true },
            inputMonitoring: { true }, streamFactory: factory, windowExists: { _ in true }
        )
        control.note(ControlFacts(hotkey: true, inputTap: true))
        _ = control.latch.arm(token("a", expiresIn: 100), controls: ready)
        _ = try await control.streams.start(token: "a", offer: "v=0 offer")
        guard let key = CGEvent(keyboardEventSource: nil, virtualKey: 0, keyDown: true) else { return }
        control.tapFired(type: .keyDown, event: key)
        // Resumed with a new token, then extended: the lease now ends at 300.
        let resumed = token("b", expiresIn: KEPT_PICTURE_SECONDS + 600)
        _ = control.latch.arm(resumed, controls: ready)
        control.followKeptPicture(resumed)
        now = KEPT_PICTURE_SECONDS + 100
        XCTAssertNotNil(control.viewLatch.lookup("a"), "past the 30 minutes the new lease keeps it on")
        XCTAssertTrue(factory.made.last?.stillLeased() ?? false)
        now = KEPT_PICTURE_SECONDS + 601
        XCTAssertNil(control.viewLatch.lookup("a"))
        XCTAssertFalse(factory.made.last?.stillLeased() ?? true)
    }

    // The kept picture has an end of its own: the lease's own deadline.
    func testTheKeptPictureExpiresWithTheLease() async throws {
        var now: TimeInterval = 0
        let factory = LiveStreamsTests.FakeFactory()
        let events = Events()
        let control = DesktopControl(
            latch: ActionLatch(clock: { now }), emit: { events.add($0) }, tapIsLive: { _ in true },
            inputMonitoring: { true }, streamFactory: factory, windowExists: { _ in true }
        )
        control.note(ControlFacts(hotkey: true, inputTap: true))
        _ = control.latch.arm(token("a", expiresIn: 100), controls: ready)
        _ = try await control.streams.start(token: "a", offer: "v=0 offer")
        guard let key = CGEvent(keyboardEventSource: nil, virtualKey: 0, keyDown: true) else { return }
        control.tapFired(type: .keyDown, event: key)
        now = 101
        XCTAssertNotNil(control.viewLatch.lookup("a"), "past the lease's deadline the picture goes on")
        now = KEPT_PICTURE_SECONDS + 1
        XCTAssertNil(control.viewLatch.lookup("a"), "30 minutes after the input it ends")
        XCTAssertFalse(factory.made.last?.stillLeased() ?? true)
    }

    // Mutation: `stopAll` without `viewLatch.clearAll()` → ⌃⌥⎋ / menu leave the
    // view → red. Mutation: the tap-lost path without the view latch → red (O2).
    func testTheKillSwitchTheMenuAndControlsLostEndTheView() async throws {
        for reason in [StopReason.hotkey, StopReason.menu] {
            let (control, events) = rig()
            _ = await control.armView(view("v"))
            if reason == StopReason.menu {
                control.menuActed(.stop, currentEvent: nil)
            } else {
                control.stopAll(reason: reason)
            }
            XCTAssertNil(control.viewLatch.lookup("v"), reason)
            XCTAssertEqual(events.all.map { "\($0.token):\($0.reason ?? "")" }, ["v:\(reason)"])
        }
        let (control, events) = rig()
        _ = await control.armView(view("v"))
        guard let any = CGEvent(keyboardEventSource: nil, virtualKey: 0, keyDown: true) else {
            XCTFail("no CGEvent")
            return
        }
        control.tapFired(type: .tapDisabledByTimeout, event: any)
        XCTAssertNil(control.viewLatch.lookup("v"))
        XCTAssertEqual(events.all.map { "\($0.token):\($0.reason ?? "")" }, ["v:controls-lost"])
    }

    // Mutation: `tick` without `viewLatch.collectExpired()` → no `expired` → red.
    func testAViewExpiresThroughTheBackstopAndDisarmReachesIt() async {
        var now: TimeInterval = 0
        let events = Events()
        let latch = ActionLatch(clock: { now })
        let control = DesktopControl(
            latch: latch, emit: { events.add($0) }, tapIsLive: { _ in true },
            inputMonitoring: { true }, streamFactory: LiveStreamsTests.FakeFactory(),
            windowExists: { _ in true }
        )
        control.note(ready)
        _ = await control.armView(view("v", expiresIn: 10))
        now = 11
        control.tick()
        XCTAssertEqual(events.all.map { "\($0.token):\($0.reason ?? "")" }, ["v:expired"])
        _ = await control.armView(view("w", expiresIn: 100))
        control.disarm("w")
        XCTAssertNil(control.viewLatch.lookup("w"))
    }

    // Mutation: `startStream` reads only `latch` → a view token is refused → red;
    // `stillLeased` reading only `latch` → false while the view is held → red.
    func testAViewTokenStreamsAndItsStreamDiesWithTheView() async throws {
        let factory = LiveStreamsTests.FakeFactory()
        let (control, _) = rig(factory: factory)
        _ = await control.armView(view("v"))
        let answer = try await control.streams.start(token: "v", offer: "v=0 offer")
        XCTAssertEqual(answer, "v=0 answer")
        guard let handle = factory.made.last else { return XCTFail("no stream") }
        XCTAssertTrue(handle.stillLeased())
        control.disarm("v")
        XCTAssertFalse(handle.stillLeased())
        // A `once` token in the acting latch still never streams.
        _ = control.latch.arm(token("o", kind: "once"), controls: ready)
        do {
            _ = try await control.streams.start(token: "o", offer: "v=0 offer")
            XCTFail("a once token streamed")
        } catch let failure as HelperError {
            XCTAssertEqual(failure.code, FailureCode.notArmed)
        }
    }

    // Mutation: drop the watched rows / keep the «not controlling» early return
    // when only a view is held → red.
    func testTheMenuShowsWhoWatchesAndStopWatching() {
        let only = statusView([], views: [view("v")], now: 0)
        XCTAssertEqual(only.watching?.capsule, "◉ iPhone · Mail 30:00")
        XCTAssertEqual(
            statusMenu(only),
            [
                .info("✓ Watched from iPhone"), .info("Mail"), .timeLeft("30:00 left"),
                .separator, .stopWatching,
            ]
        )
        XCTAssertFalse(statusMenu(only).contains(.info("not controlling anything")))
        // Never a window title in the watched rows.
        XCTAssertFalse(statusMenu(only).contains(.info("Inbox")))
        let idle = statusView([], views: [], now: 0)
        XCTAssertEqual(statusMenu(idle), [.info("not controlling anything"), .separator, .stop])
        // No device in the label → a neutral fallback, not the app's name.
        XCTAssertEqual(watchingDevice(token("x", kind: "view", session: "Mail")), "a phone")
    }

    // Mutation: `indicatorShow(armed: armed, …)` without `viewing` → a viewing
    // helper hides its icon while another helper is armed → red.
    func testAViewingHelperAlwaysShowsItsIcon() async throws {
        let hub = LockHub()
        let clock = SharedClock()
        let other = IndicatorGroup(locks: MemoryLocks(hub: hub), clock: { clock.now })
        let me = IndicatorGroup(locks: MemoryLocks(hub: hub), clock: { clock.now })
        _ = try await other.takeArmed()
        XCTAssertFalse(me.evaluate())
        me.setViewing(true)
        XCTAssertTrue(me.evaluate())
        me.setViewing(false)
        XCTAssertFalse(me.evaluate())
    }

    func testTheProbeReportsViewOnlyWhenTrue() {
        var outcome = ProbeOutcome(state: .ok, detail: nil, screenRecording: true, accessibility: true)
        XCTAssertNil(outcome.json["view"])
        outcome.view = true
        XCTAssertEqual(outcome.json["view"] as? Bool, true)
    }
}
