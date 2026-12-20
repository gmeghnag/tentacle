import CoreGraphics
import Foundation

/// Is someone at this Mac (docs/feat/desktop-whole-pc.md D4)? FACTS only: the TS
/// side judges them (`packages/core/src/desktop-presence.ts`).

/// When a person last pressed a key or a button. Fed by the session tap with
/// UNMARKED events alone, so neither this helper's own events nor another tentacle
/// helper's ever count as someone being here.
final class HumanInput: @unchecked Sendable {
    private let lock = NSLock()
    private let clock: () -> TimeInterval
    private var last: TimeInterval?

    /// The default clock keeps counting while the Mac SLEEPS (`systemUptime` does
    /// not: a night asleep would read as a person a minute ago).
    init(clock: @escaping () -> TimeInterval = {
        TimeInterval(clock_gettime_nsec_np(CLOCK_MONOTONIC_RAW)) / 1e9
    }) {
        self.clock = clock
    }

    /// Input seen now, or `ago` seconds back. Only ever moves forward.
    func note(ago: TimeInterval = 0) {
        let time = clock() - ago
        lock.lock()
        defer { lock.unlock() }
        last = max(last ?? time, time)
    }

    /// Seconds since, or nil when nothing is known.
    func idle() -> TimeInterval? {
        let now = clock()
        lock.lock()
        defer { lock.unlock() }
        return last.map { max(0, now - $0) }
    }
}

/// Who must hear that the facts changed (D7): a TS that was told «nobody is here»
/// waits for this instead of asking again and again.
final class PresenceNews: @unchecked Sendable {
    /// A person this recent was no news: the TS side knows when its own limit is due.
    static let recent: TimeInterval = 60
    private let lock = NSLock()
    private var asked = false
    private var awaited = false

    /// BEFORE the facts are read: an input between the read and the reply is told.
    func willAnswer() {
        lock.lock()
        defer { lock.unlock() }
        asked = true
        awaited = true
    }

    func answered(onConsole: Bool, idle: TimeInterval?) {
        guard onConsole, let idle, idle < Self.recent else { return }
        lock.lock()
        defer { lock.unlock() }
        awaited = false
    }

    /// A person's input: news only to one told that nobody was here. Once.
    func personIsHere() -> Bool {
        lock.lock()
        defer { lock.unlock() }
        defer { awaited = false }
        return awaited
    }

    /// Another user's session, a wake, a lost tap: news to whoever ever asked.
    var wanted: Bool {
        lock.lock()
        defer { lock.unlock() }
        return asked
    }
}

/// The `presence` op's reply. An unknown idle time is ABSENT: the TS side reads
/// that as «not present».
func presenceResult(session: SessionFacts, idle: TimeInterval?) -> [String: Any] {
    var result: [String: Any] = [
        "onConsole": session.onConsole,
        "screenLocked": session.screenLocked,
    ]
    if let idle, idle.isFinite { result["hidIdleMs"] = Int(idle * 1000) }
    return result
}
