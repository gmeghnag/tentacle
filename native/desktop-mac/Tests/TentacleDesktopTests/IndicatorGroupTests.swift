import CoreGraphics
import Foundation
import XCTest

@testable import tentacle_desktop

/// One desktop icon, whatever the number of tentacle processes
/// (docs/fix/desktop-indicator-single.md). No TCC grant and no UI: the rules are
/// pure, the locks are real `flock`s on a temp folder or an in-memory fake.

// MARK: - fakes

final class SharedClock: @unchecked Sendable {
    var now: TimeInterval = 100
}

/// The three locks in memory, shared by several members (the simulation).
final class LockHub {
    var armed: ObjectIdentifier?
    var busy: Set<ObjectIdentifier> = []
    var idle: ObjectIdentifier?
}

final class MemoryLocks: GroupLocks {
    let hub: LockHub
    private var me: ObjectIdentifier { ObjectIdentifier(self) }
    init(hub: LockHub) { self.hub = hub }

    func takeArmed() throws -> Bool {
        if hub.armed == nil || hub.armed == me {
            hub.armed = me
            return true
        }
        return false
    }
    func releaseArmed() { if hub.armed == me { hub.armed = nil } }
    func othersArmed() -> Bool { hub.armed != nil && hub.armed != me }
    func setBusy(_ on: Bool) {
        if on { hub.busy.insert(me) } else { hub.busy.remove(me) }
    }
    func othersBusy() -> Bool { !hub.busy.subtracting([me]).isEmpty }
    func takeIdle() -> Bool {
        if hub.idle == nil || hub.idle == me {
            hub.idle = me
            return true
        }
        return false
    }
    func releaseIdle() { if hub.idle == me { hub.idle = nil } }
    func armedReplaced() -> Bool { false }
    /// The process died: the OS frees everything it held.
    func crash() {
        releaseArmed()
        releaseIdle()
        hub.busy.remove(me)
    }
}

/// A small deterministic generator (no Foundation random: fixed seed).
struct Lcg {
    var state: UInt64
    mutating func next(_ bound: Int) -> Int {
        state = state &* 6_364_136_223_846_793_005 &+ 1_442_695_040_888_963_407
        return Int((state >> 33) % UInt64(bound))
    }
}

// MARK: - the rules

final class IndicatorRulesTests: XCTestCase {
    // Mutation: drop `armed ||` from `indicatorShow` → an armed helper can be hidden
    // by another one's lock → red.
    func testShowAndIdleTruthTable() {
        let bools = [false, true]
        for armed in bools { for others in bools { for busy in bools { for idle in bools {
            for othersBusy in bools {
                let show = indicatorShow(
                    armed: armed, othersArmed: others, iAmBusy: busy, iOwnIdle: idle,
                    othersBusy: othersBusy
                )
                let expected: Bool
                if armed {
                    expected = true
                } else if others {
                    expected = false
                } else if busy {
                    expected = true
                } else {
                    expected = idle && !othersBusy
                }
                XCTAssertEqual(show, expected, "\(armed) \(others) \(busy) \(idle) \(othersBusy)")
                if armed { XCTAssertTrue(show) }
                let wants = indicatorWantsIdle(
                    armed: armed, othersArmed: others, iAmBusy: busy, othersBusy: othersBusy
                )
                let wantsExpected = armed || (!others && (busy || !othersBusy))
                XCTAssertEqual(wants, wantsExpected)
            }
        }}}}
    }

    // Not caught here by «never release `idle`» (it still shows one icon); that one
    // is caught by `testTheIconStaysWithTheLastHelperThatActed`.
    func testSimulationOfFiveHelpersKeepsOneArmedAndOneIcon() async throws {
        for seed in [1, 7, 42] {
            let hub = LockHub()
            let clock = SharedClock()
            var rng = Lcg(state: UInt64(seed))
            var locks: [MemoryLocks] = []
            var groups: [IndicatorGroup] = []
            var alive: [Bool] = []
            for _ in 0..<5 {
                let memory = MemoryLocks(hub: hub)
                locks.append(memory)
                groups.append(IndicatorGroup(locks: memory, clock: { clock.now }))
                alive.append(true)
            }
            func check(_ step: String) {
                var armedCount = 0
                for index in 0..<5 where alive[index] {
                    let shown = groups[index].evaluate()
                    if groups[index].isArmedHere {
                        armedCount += 1
                        XCTAssertTrue(shown, "armed helper hidden after \(step), seed \(seed)")
                    }
                }
                XCTAssertLessThanOrEqual(armedCount, 1, "two armed after \(step), seed \(seed)")
            }
            for _ in 0..<300 {
                let who = rng.next(5)
                let step = rng.next(5)
                clock.now += Double(rng.next(4))
                guard alive[who] else { alive[who] = true; locks[who] = MemoryLocks(hub: hub)
                    groups[who] = IndicatorGroup(locks: locks[who], clock: { clock.now })
                    continue
                }
                switch step {
                case 0: _ = try await groups[who].takeArmed(retryFor: 0)
                case 1: groups[who].releaseArmed()
                case 2:
                    locks[who].crash()
                    alive[who] = false
                default: break // a tick
                }
                check("step \(step) of \(who)")
            }
            // After 12 s of quiet ticks: exactly one icon.
            for index in 0..<5 where alive[index] { groups[index].releaseArmed() }
            clock.now += 12
            for _ in 0..<3 { for index in 0..<5 where alive[index] { _ = groups[index].evaluate() } }
            let shown = (0..<5).filter { alive[$0] && groups[$0].evaluate() }
            XCTAssertEqual(shown.count, alive.contains(true) ? 1 : 0, "seed \(seed): \(shown)")
        }
    }
}

// MARK: - the real locks + the control

final class IndicatorGroupTests: XCTestCase {
    private var folders: [String] = []
    private let ready = ControlFacts(hotkey: true, inputTap: true)

    override func tearDown() {
        for folder in folders { try? FileManager.default.removeItem(atPath: folder) }
        folders = []
        super.tearDown()
    }

    private func newFolder() -> String {
        let folder = (NSTemporaryDirectory() as NSString)
            .appendingPathComponent("tentacle-group-\(UUID().uuidString)")
        folders.append(folder)
        return folder
    }

    private final class Rig {
        let control: DesktopControl
        let locks: FlockLocks
        let group: IndicatorGroup
        let latch: ActionLatch
        let clock: SharedClock
        var events: [DesktopEvent] = []
        init(folder: String, clock: SharedClock = SharedClock(), confirm: @escaping () async -> Bool = { true }) {
            self.clock = clock
            locks = FlockLocks(folder: folder)
            group = IndicatorGroup(locks: locks, clock: { clock.now })
            latch = ActionLatch(clock: { clock.now })
            var sink: ((DesktopEvent) -> Void)?
            control = DesktopControl(
                latch: latch, group: group, iconConfirm: confirm,
                emit: { event in sink?(event) },
                tapIsLive: { _ in true }
            )
            control.note(ControlFacts(hotkey: true, inputTap: true))
            sink = { [unowned self] event in self.events.append(event) }
        }
    }

    private func token(_ name: String, session: String = "s", expiresIn: TimeInterval = 600) -> ArmedToken {
        ArmedToken(token: name, window: "1", app: "A", title: "t", session: session,
                   kind: "lease", expiresAt: 100 + expiresIn)
    }

    private func isBusy(_ outcome: ArmOutcome) -> Bool {
        if case let .refused(code, _) = outcome { return code == "busy" }
        return false
    }

    // M1 (the bug). Mutation: `takeArmed` always true → both arm → red.
    func testASecondHelperCannotArmWhileTheFirstIs() async {
        let folder = newFolder()
        let first = Rig(folder: folder)
        let second = Rig(folder: folder)
        let a = await armOutcome(token("a"), control: first.control)
        XCTAssertEqual(a, .armed(updated: false))
        let b = await armOutcome(token("b", session: "other"), control: second.control)
        XCTAssertTrue(isBusy(b), "\(b)")
        XCTAssertTrue(second.latch.live().isEmpty)
    }

    // M2. Mutation: remove one of the releases (`onIdle`) → red on that row.
    func testEveryWayToEndTheLastTokenFreesTheNextArm() async throws {
        let ways: [(String, (Rig) -> Void)] = [
            ("disarm", { rig in _ = rig.latch.disarm("a") }),
            ("stopAll", { rig in rig.control.stopAll(reason: StopReason.menu) }),
            ("expiry by lookup", { rig in
                rig.clock.now += 1000
                _ = rig.latch.lookup("a")
            }),
            ("expiry by live", { rig in
                rig.clock.now += 1000
                _ = rig.latch.live()
            }),
            ("expiry by isArmed", { rig in
                rig.clock.now += 1000
                _ = rig.latch.isArmed
            }),
            ("expiry by tick", { rig in
                rig.clock.now += 1000
                rig.control.tick()
            }),
            ("tap loss", { rig in
                if let event = CGEvent(keyboardEventSource: nil, virtualKey: 0, keyDown: true) {
                    rig.control.tapFired(type: .tapDisabledByTimeout, event: event)
                }
            }),
        ]
        for (name, end) in ways {
            let folder = newFolder()
            let first = Rig(folder: folder)
            let second = Rig(folder: folder)
            let a = await armOutcome(token("a"), control: first.control)
            XCTAssertEqual(a, .armed(updated: false), name)
            end(first)
            let b = await armOutcome(token("b", session: "other"), control: second.control)
            XCTAssertEqual(b, .armed(updated: false), "\(name): \(b)")
        }
    }

    // M3
    func testASecondTokenOrAReArmInTheSameHelperIsAllowed() async {
        let folder = newFolder()
        let first = Rig(folder: folder)
        let second = Rig(folder: folder)
        let one = await armOutcome(token("a"), control: first.control)
        XCTAssertEqual(one, .armed(updated: false))
        let two = await armOutcome(token("b"), control: first.control)
        XCTAssertEqual(two, .armed(updated: false))
        let again = await armOutcome(token("a"), control: first.control)
        XCTAssertEqual(again, .armed(updated: true))
        _ = first.latch.disarm("a")
        let stillBusy = await armOutcome(token("c", session: "other"), control: second.control)
        XCTAssertTrue(isBusy(stillBusy), "one of two tokens ended: still armed")
        _ = first.latch.disarm("b")
        let free = await armOutcome(token("c", session: "other"), control: second.control)
        XCTAssertEqual(free, .armed(updated: false))
    }

    // M4
    func testAnIconNotConfirmedRefusesAndLeavesNothingBehind() async {
        let folder = newFolder()
        let first = Rig(folder: folder, confirm: { false })
        let second = Rig(folder: folder)
        let a = await armOutcome(token("a"), control: first.control)
        XCTAssertEqual(
            a, .refused(code: "not_armed", message: "the indicator could not be shown"))
        XCTAssertTrue(first.latch.live().isEmpty)
        XCTAssertFalse(first.group.isArmedHere)
        let b = await armOutcome(token("b", session: "other"), control: second.control)
        XCTAssertEqual(b, .armed(updated: false), "the lock is free again")
    }

    func testALockErrorRefusesTheArm() async {
        // The "folder" sits under a regular file: it can never be created.
        let parent = newFolder()
        FileManager.default.createFile(atPath: parent, contents: Data())
        let rig = Rig(folder: (parent as NSString).appendingPathComponent("sub"))
        let outcome = await armOutcome(token("a"), control: rig.control)
        XCTAssertEqual(
            outcome, .refused(code: "not_armed", message: "the desktop lock is unavailable"))
        XCTAssertTrue(rig.latch.live().isEmpty)
    }

    // M5. Mutation: hold the latch's lock for the whole arm (take it in `beginArm`,
    // free it in `endArm`) → `stopAll` waits for the retry → red.
    func testStopAllDoesNotWaitForAnArmInItsRetry() async throws {
        let folder = newFolder()
        let holder = Rig(folder: folder)
        let waiter = Rig(folder: folder)
        let a = await armOutcome(token("a"), control: holder.control)
        XCTAssertEqual(a, .armed(updated: false))
        let pending = Task { await armOutcome(token("b", session: "other"), control: waiter.control) }
        try await Task.sleep(nanoseconds: 30_000_000)
        let started = ProcessInfo.processInfo.systemUptime
        waiter.control.stopAll(reason: StopReason.menu)
        XCTAssertLessThan(ProcessInfo.processInfo.systemUptime - started, 0.15)
        let outcome = await pending.value
        XCTAssertTrue(isBusy(outcome))
    }

    // M6
    func testAnotherProcessHoldingTheLockBlocksUntilItDies() async throws {
        let folder = newFolder()
        try FileManager.default.createDirectory(
            atPath: folder, withIntermediateDirectories: true,
            attributes: [.posixPermissions: 0o700])
        let child = Process()
        child.executableURL = URL(fileURLWithPath: "/usr/bin/perl")
        child.arguments = [
            "-e",
            "use Fcntl qw(:flock); $|=1; open(F,'>>',$ARGV[0]) or die; flock(F,LOCK_EX) or die; print qq(held\\n); sleep 60;",
            (folder as NSString).appendingPathComponent(GroupLockNames.armed),
        ]
        let pipe = Pipe()
        child.standardOutput = pipe
        try child.run()
        defer { if child.isRunning { child.terminate() } }
        XCTAssertEqual(String(decoding: pipe.fileHandleForReading.availableData, as: UTF8.self), "held\n")
        let rig = Rig(folder: folder)
        let blocked = await armOutcome(token("a"), control: rig.control)
        XCTAssertTrue(isBusy(blocked), "\(blocked)")
        child.terminate()
        child.waitUntilExit()
        let free = await armOutcome(token("a"), control: rig.control)
        XCTAssertEqual(free, .armed(updated: false))
        // A launched app must not inherit the lock.
        let flags = rig.locks.armedFdFlags ?? 0
        XCTAssertNotEqual(flags & FD_CLOEXEC, 0)
    }

    // M7
    func testTheLockFileReplacedWhileArmedStopsEveryToken() async throws {
        let folder = newFolder()
        let rig = Rig(folder: folder)
        let a = await armOutcome(token("a"), control: rig.control)
        XCTAssertEqual(a, .armed(updated: false))
        let path = (folder as NSString).appendingPathComponent(GroupLockNames.armed)
        try FileManager.default.removeItem(atPath: path)
        FileManager.default.createFile(atPath: path, contents: Data())
        rig.control.tick()
        XCTAssertTrue(rig.latch.live().isEmpty)
        XCTAssertEqual(rig.events.map(\.reason), [StopReason.controlsLost])
        XCTAssertFalse(rig.group.isArmedHere)
    }

    // M8
    func testLockNamesAndFolderArePinned() async throws {
        XCTAssertEqual(GroupLockNames.folder, "tentacle-desktop")
        XCTAssertEqual(GroupLockNames.armed, "armed.lock")
        XCTAssertEqual(GroupLockNames.busy, "busy.lock")
        XCTAssertEqual(GroupLockNames.idle, "idle.lock")
        XCTAssertEqual(GroupLockNames.shot, "shot.lock")
        XCTAssertEqual(GroupLockNames.live, "live.lock")
        XCTAssertTrue(
            FlockLocks().folder.hasSuffix("/Library/Application Support/tentacle-desktop"))
        // 0700 folder, 0600 files.
        let folder = newFolder()
        let rig = Rig(folder: folder)
        let a = await armOutcome(token("a"), control: rig.control)
        XCTAssertEqual(a, .armed(updated: false))
        _ = rig.group.evaluate()
        let dir = try FileManager.default.attributesOfItem(atPath: folder)
        XCTAssertEqual((dir[.posixPermissions] as? Int) ?? 0, 0o700)
        for name in [GroupLockNames.armed, GroupLockNames.busy, GroupLockNames.idle] {
            let file = try FileManager.default.attributesOfItem(
                atPath: (folder as NSString).appendingPathComponent(name))
            XCTAssertEqual((file[.posixPermissions] as? Int) ?? 0, 0o600, name)
        }
    }

    // Review 1, HIGH 1. A Stop of B ends B's wait: when A then frees the lock, B
    // must not take it. Mutation: ignore `cancelled` in `takeArmed` → B is armed.
    func testAStopOfTheWaiterEndsItsWaitSoItNeverTakesTheFreedLock() async throws {
        let folder = newFolder()
        let holder = Rig(folder: folder)
        let waiter = Rig(folder: folder)
        let a = await armOutcome(token("a"), control: holder.control)
        XCTAssertEqual(a, .armed(updated: false))
        let pending = Task { await armOutcome(token("b", session: "other"), control: waiter.control) }
        try await Task.sleep(nanoseconds: 20_000_000)
        waiter.control.stopAll(reason: StopReason.hotkey)
        holder.control.stopAll(reason: StopReason.hotkey)
        let outcome = await pending.value
        XCTAssertFalse(outcome == .armed(updated: false), "\(outcome)")
        XCTAssertTrue(waiter.latch.live().isEmpty)
        XCTAssertFalse(waiter.group.isArmedHere)
    }

    // The wait itself: a cancelled wait never takes a FREE lock (the second layer,
    // `since:` in the latch, would hide this at the arm level).
    func testACancelledWaitDoesNotTakeAFreeLock() async throws {
        let group = IndicatorGroup(locks: FlockLocks(folder: newFolder()))
        let result = try await group.takeArmed(cancelled: { true })
        XCTAssertEqual(result, .busy)
        XCTAssertFalse(group.isArmedHere)
    }

    // Review 1, HIGH 2. A disarm or a stop that lands while the arm waits for the
    // icon must not be undone by the arm. Mutation: drop `since:` from the final
    // `latch.arm` → the token is live again.
    func testADisarmOrAStopDuringTheIconWaitIsNotUndone() async throws {
        for (name, act) in [
            ("disarm", { (rig: Rig) in _ = rig.latch.disarm("a") }),
            ("stop", { (rig: Rig) in rig.control.stopAll(reason: StopReason.hotkey) }),
        ] as [(String, (Rig) -> Void)] {
            let rig = Rig(folder: newFolder(), confirm: {
                try? await Task.sleep(nanoseconds: 150_000_000)
                return true
            })
            let pending = Task { await armOutcome(self.token("a"), control: rig.control) }
            try await Task.sleep(nanoseconds: 40_000_000)
            act(rig)
            let outcome = await pending.value
            XCTAssertFalse(outcome == .armed(updated: false), "\(name): \(outcome)")
            XCTAssertTrue(rig.latch.live().isEmpty, name)
            XCTAssertFalse(rig.group.isArmedHere, "\(name): the lock is freed")
        }
    }

    // Review 1, MEDIUM 3. Helpers looking at the locks at once must not read each
    // other's look as a holder. Mutation: probe `armed`/`idle` with LOCK_EX, or
    // believe a `busy` refusal at the first try → false positives.
    func testLooksOfOtherHelpersAreNotMistakenForHolders() {
        let folder = newFolder()
        let sets = (0..<4).map { _ in FlockLocks(folder: folder) }
        let falsePositives = NSLock()
        var count = 0
        DispatchQueue.concurrentPerform(iterations: sets.count) { index in
            for _ in 0..<400 {
                let seen = sets[index].othersBusy() || sets[index].othersArmed()
                if seen {
                    falsePositives.lock()
                    count += 1
                    falsePositives.unlock()
                }
            }
        }
        XCTAssertEqual(count, 0, "nobody holds anything")
        // And a real holder is still seen.
        sets[0].setBusy(true)
        XCTAssertTrue(sets[1].othersBusy())
        XCTAssertFalse(sets[0].othersBusy())
        XCTAssertTrue(try sets[2].takeArmed())
        XCTAssertTrue(sets[3].othersArmed())
    }

    // The icon follows the last helper that acted, and only one is shown.
    func testTheIconStaysWithTheLastHelperThatActed() async {
        let folder = newFolder()
        let clock = SharedClock()
        let first = Rig(folder: folder, clock: clock)
        let second = Rig(folder: folder, clock: clock)
        XCTAssertTrue(first.group.evaluate())
        XCTAssertFalse(second.group.evaluate(), "one resting icon")
        let a = await armOutcome(token("a"), control: second.control)
        XCTAssertEqual(a, .armed(updated: false))
        XCTAssertTrue(second.group.evaluate())
        XCTAssertFalse(first.group.evaluate())
        _ = second.latch.disarm("a")
        XCTAssertTrue(second.group.evaluate(), "the struck/calm icon stays for 10 s")
        XCTAssertFalse(first.group.evaluate())
        clock.now += 11
        _ = second.group.evaluate()
        _ = first.group.evaluate()
        XCTAssertEqual([first, second].filter { $0.group.evaluate() }.count, 1)
        // Mutation: never release `idle` → the icon jumps back to the old holder.
        XCTAssertTrue(second.group.evaluate(), "the icon stays where the last action was")
        XCTAssertFalse(first.group.evaluate())
    }
}
