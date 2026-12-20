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
        .probe, .windows, .shot, .tree, .presence, .page, .resolve, .arm, .disarm,
        .streamStart, .streamStop,
        // feat/desktop-whole-pc P1: they post nothing; `asking` only makes an input
        // count less while nothing acts, and the pause's pair only shows a menu.
        .asking, .pauseShow, .pauseClear,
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

    // MARK: - the kept picture (docs/fix/live-video-encoder.md, owner 2026-12-18/19)

    /// A helper streaming lease `a`, its clock and its lock in the test's hands.
    private final class Kept {
        var now: TimeInterval = 0
        var locked = false
        let lockCenter = NotificationCenter()
        let events = Events()
        let factory = LiveStreamsTests.FakeFactory()
        private(set) var control: DesktopControl! = nil

        init() {
            control = DesktopControl(
                latch: ActionLatch(clock: { [unowned self] in now }),
                emit: { [events] in events.add($0) }, tapIsLive: { _ in true },
                inputMonitoring: { true }, streamFactory: factory, windowExists: { _ in true },
                isScreenLocked: { [unowned self] in locked }, lockCenter: lockCenter
            )
            control.note(ControlFacts(hotkey: true, inputTap: true))
        }

        func touch() throws {
            let key = try XCTUnwrap(CGEvent(keyboardEventSource: nil, virtualKey: 0, keyDown: true))
            control.tapFired(type: .keyDown, event: key)
        }

        var ended: [String] { events.all.filter { $0.event == DesktopEvent.stopped }.map { "\($0.token):\($0.reason ?? "")" } }
        var stops: Int { factory.made.last?.stops ?? -1 }
    }

    private func kept(leaseEnds: TimeInterval = 600) async throws -> Kept {
        let rig = Kept()
        _ = rig.control.latch.arm(token("a", expiresIn: leaseEnds), controls: ready)
        _ = try await rig.control.streams.start(token: "a", offer: "v=0 offer")
        return rig
    }

    // 30 minutes from the INPUT, in literal seconds (the owner's number, not the
    // constant). Mutation: count from the lease's end or from 0, ×10 → red.
    func testTheKeptPictureLastsThirtyMinutesFromTheInput() async throws {
        // A lease that ends long after the 30 minutes does not stretch them.
        for leaseEnds in [100.0, 7200.0] {
            let rig = try await kept(leaseEnds: leaseEnds)
            rig.now = 50
            try rig.touch()
            rig.now = 50 + 1799
            rig.control.tick()
            XCTAssertNotNil(rig.control.viewLatch.lookup("a"), "29:59 on")
            XCTAssertTrue(rig.factory.made.last?.stillLeased() ?? false)
            XCTAssertEqual(rig.stops, 0)
            rig.now = 50 + 1800
            rig.control.tick()
            XCTAssertNil(rig.control.viewLatch.lookup("a"), "30:00 off")
            XCTAssertFalse(rig.factory.made.last?.stillLeased() ?? true)
            XCTAssertGreaterThan(rig.stops, 0)
            XCTAssertEqual(rig.ended, ["a:user-input", "a:expired"])
        }
    }

    // Resumed under a new token, then paused again: the SECOND input counts its own 30
    // minutes. Mutation: keep the first hold's deadline → dark at 30:00 → red.
    func testASecondPauseRenewsTheThirtyMinutes() async throws {
        let rig = try await kept()
        try rig.touch()
        rig.now = 60
        let resumed = token("b", expiresIn: 660)
        _ = rig.control.latch.arm(resumed, controls: ready)
        rig.control.followKeptPicture(resumed)
        rig.now = 600
        try rig.touch()
        XCTAssertNil(rig.control.latch.lookup("b"))
        rig.now = 600 + 1799
        XCTAssertNotNil(rig.control.viewLatch.lookup("a"))
        XCTAssertEqual(rig.factory.made.count, 1, "one stream, from the first lease to here")
        XCTAssertEqual(rig.stops, 0)
        rig.now = 600 + 1800
        XCTAssertNil(rig.control.viewLatch.lookup("a"))
    }

    // Resumed then extended past the 30 minutes: the picture follows the working lease.
    // Mutation: drop `followKeptPicture` → it ends at the old deadline → red.
    func testTheKeptPictureFollowsTheLeasesNewDeadline() async throws {
        let rig = try await kept()
        try rig.touch()
        let resumed = token("b", expiresIn: 2400)
        _ = rig.control.latch.arm(resumed, controls: ready)
        rig.control.followKeptPicture(resumed)
        rig.now = 2399
        XCTAssertNotNil(rig.control.viewLatch.lookup("a"))
        rig.now = 2400
        XCTAssertNil(rig.control.viewLatch.lookup("a"))
        // Another session's lease on that window moves nothing.
        let other = try await kept()
        try other.touch()
        other.control.followKeptPicture(token("c", session: "another", expiresIn: 2400))
        other.now = 1800
        XCTAssertNil(other.control.viewLatch.lookup("a"))
    }

    // What TS counts on: one `disarm` leaves nothing. (The old fake helper forgot this.)
    func testADisarmEndsTheKeptPictureAndItsStream() async throws {
        let rig = try await kept()
        try rig.touch()
        XCTAssertTrue(rig.control.streams.isActive)
        rig.control.disarm("a")
        XCTAssertFalse(rig.control.viewLatch.isArmed)
        XCTAssertFalse(rig.control.streams.isActive)
        XCTAssertEqual(rig.stops, 1)
    }

    // The pipeline asks `stillLeased` before every frame, also between the two latches.
    // Mutation: empty the acting latch before the hold exists → no holder there → red.
    func testNoFrameFindsThePictureWithoutAHolder() async throws {
        let rig = try await kept()
        var held: [Bool] = []
        // Called under the acting latch's lock, the instant it empties.
        rig.control.latch.onIdle = { [unowned rig] in
            held.append(rig.control.viewLatch.lookup("a") != nil)
        }
        try rig.touch()
        XCTAssertEqual(held, [true])
    }

    // A keystroke on the Mac ends nobody's view. Mutation: let `armView` replace any
    // other view → the manual one is `superseded` → red.
    func testAKeptPictureAndAPersonsViewNeverReplaceEachOther() async throws {
        let rig = try await kept()
        _ = await rig.control.armView(view("v"))
        for _ in 0..<3 { try rig.touch() }
        XCTAssertNotNil(rig.control.viewLatch.lookup("v"))
        XCTAssertNotNil(rig.control.viewLatch.lookup("a"))
        // A newer manual view replaces the manual one only.
        _ = await rig.control.armView(view("w"))
        XCTAssertNil(rig.control.viewLatch.lookup("v"))
        XCTAssertNotNil(rig.control.viewLatch.lookup("a"))
        XCTAssertEqual(rig.stops, 0)
        XCTAssertEqual(rig.ended, ["a:user-input", "v:superseded"])
    }

    // The lock ENDS a picture kept with the model stopped, and only that one: a manual
    // view hides and comes back (feat/desktop-live-view-phone 5C), a resumed lease's
    // picture is the lease's. Mutation: drop `endKeptPicturesIfLocked` → red.
    func testALockedScreenEndsOnlyTheKeptPicture() async throws {
        let rig = try await kept()
        _ = await rig.control.armView(view("v"))
        try rig.touch()
        rig.control.tick()
        XCTAssertEqual(rig.stops, 0)
        rig.locked = true
        rig.control.tick()
        XCTAssertNil(rig.control.viewLatch.lookup("a"))
        XCTAssertEqual(rig.stops, 1)
        XCTAssertNotNil(rig.control.viewLatch.lookup("v"))
        XCTAssertEqual(rig.ended, ["a:user-input", "a:screen-locked"])

        let working = try await kept()
        try working.touch()
        let resumed = token("b")
        _ = working.control.latch.arm(resumed, controls: ready)
        working.control.followKeptPicture(resumed)
        working.locked = true
        working.control.tick()
        XCTAssertNotNil(working.control.viewLatch.lookup("a"))
        XCTAssertEqual(working.stops, 0)
    }

    // feat/desktop-whole-pc D5: the kill switch and the lock end the kept picture AND every
    // consent. Mutation: drop `endConsents` from either, or the kept end → red.
    func testTheKillSwitchAndTheLockEndTheKeptPictureAndTheConsents() async throws {
        let killed = try await kept()
        try killed.touch()
        killed.control.hotKeyPressed()
        XCTAssertFalse(killed.control.streams.isActive)
        XCTAssertNil(killed.control.viewLatch.lookup("a"))
        XCTAssertEqual(killed.ended, ["a:user-input", "a:hotkey", "*:hotkey"])

        let locked = try await kept()
        try locked.touch()
        locked.locked = true
        locked.lockCenter.post(name: SCREEN_IS_LOCKED, object: nil)
        locked.control.tick()
        XCTAssertFalse(locked.control.streams.isActive)
        XCTAssertEqual(locked.ended, ["a:user-input", "*:locked", "a:screen-locked"])
    }

    // LOAD-BEARING: the picture goes on, the control does not. Mutation: keep the token
    // in the acting latch on a person's input → every op below passes the door → red.
    func testAKeptTokenActsWithNoOp() async throws {
        let rig = try await kept()
        try rig.touch()
        XCTAssertTrue(rig.control.streams.isActive)
        for (op, line) in Self.actingRequests {
            let own = line.replacingOccurrences(of: #""token":"v""#, with: #""token":"a""#)
            guard case let .request(request) = decodeRequest(own) else {
                XCTFail("unparseable \(op)")
                continue
            }
            do {
                _ = try await tentacle_desktop.perform(
                    op, request: request, unisolated: true, control: rig.control)
                XCTFail("\(op) acted on a kept token")
            } catch let failure as HelperError {
                XCTAssertEqual(failure.code, FailureCode.notArmed, "\(op): \(failure.message)")
            }
        }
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
            XCTAssertEqual(
                events.all.map { "\($0.token):\($0.reason ?? "")" },
                reason == StopReason.menu ? ["v:menu", "*:menu"] : ["v:hotkey"], reason)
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
