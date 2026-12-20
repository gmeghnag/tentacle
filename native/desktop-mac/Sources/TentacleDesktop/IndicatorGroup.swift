import Darwin
import Foundation

/// One desktop icon, whatever the number of tentacle processes
/// (docs/fix/desktop-indicator-single.md).
///
/// Every tentacle process starts its own helper. They share three locks, so that
/// at most ONE helper is armed at a time and the armed one always shows the
/// icon itself. There is NO message between helpers: a lock can only REFUSE an
/// arm, never extend a lease, hide an armed icon or lose a stop.
///
/// * `armed`: the right to hold tokens (one helper).
/// * `busy`:  «I just acted» — shared, from an arm until 10 s after the last token.
/// * `idle`:  the right to show the resting icon (one helper).
///
/// Names are PINNED by a test (`testLockNamesAndFolderArePinned`): never rename
/// them, helpers of different builds must agree.

// MARK: - the pure rules

/// Does this helper show its icon now? `armed` ALWAYS does: no lock and no other
/// process can hide an armed icon.
func indicatorShow(
    armed: Bool,
    othersArmed: Bool,
    iAmBusy: Bool,
    iOwnIdle: Bool,
    othersBusy: Bool
) -> Bool {
    armed || (!othersArmed && (iAmBusy || (iOwnIdle && !othersBusy)))
}

/// Should this helper hold `idle`? The icon stays with the last process that
/// acted, so it does not jump at every action.
func indicatorWantsIdle(
    armed: Bool,
    othersArmed: Bool,
    iAmBusy: Bool,
    othersBusy: Bool
) -> Bool {
    armed || (!othersArmed && (iAmBusy || !othersBusy))
}

enum GroupLockNames {
    static let folder = "tentacle-desktop"
    static let armed = "armed.lock"
    static let busy = "busy.lock"
    static let idle = "idle.lock"
    /// Whose picture is being taken (`ShotProgram`).
    static let shot = "shot.lock"
    /// Which helper holds the live pictures' connection to macOS (`LivePictureRight`).
    static let live = "live.lock"
    /// How long `busy` outlives the last token.
    static let busySeconds: TimeInterval = 10
    /// How long an arm waits for `armed` before it is refused `busy`.
    static let armRetrySeconds: TimeInterval = 0.1
}

// MARK: - the lock protocol

struct GroupLockError: Error, Equatable {
    var message: String
}

/// The three locks as one helper sees them. Every call is non-blocking.
protocol GroupLocks: AnyObject {
    /// Take `armed` (true when this helper holds it, also if it already did).
    /// `false` = another helper holds it. Throws when the lock cannot be used.
    func takeArmed() throws -> Bool
    func releaseArmed()
    /// Does ANOTHER helper hold `armed`?
    func othersArmed() -> Bool
    func setBusy(_ on: Bool)
    /// Does ANOTHER helper hold `busy`?
    func othersBusy() -> Bool
    /// Take `idle` (true when held, also if it already was).
    func takeIdle() -> Bool
    func releaseIdle()
    /// The `armed` file I hold is no longer the one on disk (deleted or replaced).
    func armedReplaced() -> Bool
}

// MARK: - one helper's view of the group

enum TakeArmed: Equatable {
    case acquired
    case busy
}

final class IndicatorGroup: @unchecked Sendable {
    let locks: GroupLocks
    private let clock: () -> TimeInterval
    private let lock = NSLock()
    private var holdsArmed = false
    private var viewing = false
    private var busyUntil: TimeInterval = 0
    private var ownsIdle = false

    init(
        locks: GroupLocks,
        clock: @escaping () -> TimeInterval = { ProcessInfo.processInfo.systemUptime }
    ) {
        self.locks = locks
        self.clock = clock
    }

    var isArmedHere: Bool {
        lock.lock()
        defer { lock.unlock() }
        return holdsArmed
    }

    private func tryTakeArmed() throws -> Bool {
        lock.lock()
        defer { lock.unlock() }
        guard try locks.takeArmed() else { return false }
        holdsArmed = true
        return true
    }

    /// Take `armed`, retrying up to 500 ms (a short check by another helper must
    /// not count). NEVER call this while holding the latch's lock: a stop must
    /// not wait on the retry. A lock error throws (fail closed).
    func takeArmed(
        retryFor: TimeInterval = GroupLockNames.armRetrySeconds,
        cancelled: () -> Bool = { false }
    ) async throws -> TakeArmed {
        if isArmedHere { return .acquired }
        // Real time, not the injectable clock: the wait is a wall-clock bound.
        let deadline = ProcessInfo.processInfo.systemUptime + retryFor
        while true {
            // A stop of this helper ends the wait: it must not take the lock the
            // stopped holder just freed.
            if cancelled() { return .busy }
            if try tryTakeArmed() { return .acquired }
            if ProcessInfo.processInfo.systemUptime >= deadline { return .busy }
            try? await Task.sleep(nanoseconds: 25_000_000)
        }
    }

    /// Release `armed` and start the 10 s `busy` tail. Idempotent.
    func releaseArmed() {
        lock.lock()
        defer { lock.unlock() }
        guard holdsArmed else { return }
        holdsArmed = false
        busyUntil = clock() + GroupLockNames.busySeconds
        locks.releaseArmed()
    }

    /// The armed file under me was replaced or deleted: the right to hold tokens
    /// is no longer mine (the caller stops everything).
    func armedReplaced() -> Bool {
        lock.lock()
        defer { lock.unlock() }
        return holdsArmed && locks.armedReplaced()
    }

    /// Apply the rule: should this helper's icon show right now? Called on every
    /// tick and after every change.
    /// feat/desktop-live-view-manual: a person's view is held here. It takes no
    /// `armed` lock (a view never makes the agent busy), but the icon ALWAYS
    /// shows while it is held — the person must always see who watches.
    func setViewing(_ viewing: Bool) {
        lock.lock()
        defer { lock.unlock() }
        self.viewing = viewing
    }

    func evaluate() -> Bool {
        lock.lock()
        defer { lock.unlock() }
        let armed = holdsArmed
        let others = armed ? false : locks.othersArmed()
        // Seeing another helper armed ends my own busy period.
        if others { busyUntil = 0 }
        let busy = armed || clock() < busyUntil
        locks.setBusy(busy)
        let othersBusy = locks.othersBusy()
        if indicatorWantsIdle(
            armed: armed, othersArmed: others, iAmBusy: busy, othersBusy: othersBusy
        ) {
            ownsIdle = locks.takeIdle()
        } else {
            locks.releaseIdle()
            ownsIdle = false
        }
        return indicatorShow(
            armed: armed || viewing,
            othersArmed: others,
            iAmBusy: busy,
            iOwnIdle: ownsIdle,
            othersBusy: othersBusy
        )
    }
}

// MARK: - the flock implementation

/// `flock` on files in `<home>/Library/Application Support/tentacle-desktop/`.
///
/// The home comes from the passwd entry, NOT from `$HOME` or the config dir: two
/// config dirs must still share one icon, and there is no environment override
/// (it would let a helper leave the group). Tests pass the folder.
final class FlockLocks: GroupLocks, @unchecked Sendable {
    let folder: String
    private let mutex = NSLock()
    private var armedFd: Int32 = -1
    private var busyFd: Int32 = -1
    private var idleFd: Int32 = -1

    init(folder: String? = nil) {
        self.folder = folder ?? FlockLocks.defaultFolder()
    }

    deinit {
        for fd in [armedFd, busyFd, idleFd] where fd >= 0 { close(fd) }
    }

    static func defaultFolder() -> String {
        var home = NSHomeDirectory()
        if let entry = getpwuid(getuid()), let dir = entry.pointee.pw_dir {
            home = String(cString: dir)
        }
        return (home as NSString).appendingPathComponent(
            "Library/Application Support/\(GroupLockNames.folder)"
        )
    }

    private func path(_ name: String) -> String {
        (folder as NSString).appendingPathComponent(name)
    }

    /// The folder: 0700, ours, a real directory (never a symlink).
    func ensureFolder() -> Bool {
        var info = stat()
        if lstat(folder, &info) != 0 {
            do {
                try FileManager.default.createDirectory(
                    atPath: folder,
                    withIntermediateDirectories: true,
                    attributes: [.posixPermissions: 0o700]
                )
            } catch { return false }
            if lstat(folder, &info) != 0 { return false }
        }
        guard (info.st_mode & S_IFMT) == S_IFDIR, info.st_uid == getuid() else { return false }
        if info.st_mode & 0o077 != 0 { _ = chmod(folder, 0o700) }
        return true
    }

    /// Open one lock file: 0600, no symlink, not inherited by a launched app.
    func openLock(_ name: String) -> Int32? {
        guard ensureFolder() else { return nil }
        let fd = open(path(name), O_RDWR | O_CREAT | O_NOFOLLOW | O_CLOEXEC, 0o600)
        guard fd >= 0 else { return nil }
        var info = stat()
        guard fstat(fd, &info) == 0, (info.st_mode & S_IFMT) == S_IFREG, info.st_uid == getuid()
        else {
            close(fd)
            return nil
        }
        return fd
    }

    /// Is `name` held (exclusively or shared) by an fd other than mine?
    /// `armed` / `idle` are held exclusively, so a SHARED look never collides with
    /// another helper's own look. `busy` is held shared, so it needs an exclusive
    /// look, which collides with another look: a refusal is believed only after
    /// `confirm` more tries (a look lasts microseconds).
    private func probe(_ name: String, shared: Bool = true, confirm: Int = 0) -> Bool {
        guard let fd = openLock(name) else { return false }
        defer { close(fd) }
        for attempt in 0...confirm {
            if flock(fd, (shared ? LOCK_SH : LOCK_EX) | LOCK_NB) == 0 {
                flock(fd, LOCK_UN)
                return false
            }
            if attempt < confirm { usleep(2000) }
        }
        return true
    }

    func takeArmed() throws -> Bool {
        mutex.lock()
        defer { mutex.unlock() }
        if armedFd >= 0 { return true }
        guard let fd = openLock(GroupLockNames.armed) else {
            throw GroupLockError(message: "the desktop lock is unavailable")
        }
        if flock(fd, LOCK_EX | LOCK_NB) == 0 {
            armedFd = fd
            return true
        }
        let busy = errno == EWOULDBLOCK
        close(fd)
        if busy { return false }
        throw GroupLockError(message: "the desktop lock failed (errno \(errno))")
    }

    func releaseArmed() {
        mutex.lock()
        defer { mutex.unlock() }
        guard armedFd >= 0 else { return }
        flock(armedFd, LOCK_UN)
        close(armedFd)
        armedFd = -1
    }

    func othersArmed() -> Bool {
        mutex.lock()
        defer { mutex.unlock() }
        if armedFd >= 0 { return false }
        return probe(GroupLockNames.armed)
    }

    func setBusy(_ on: Bool) {
        mutex.lock()
        defer { mutex.unlock() }
        if on {
            if busyFd >= 0 { return }
            guard let fd = openLock(GroupLockNames.busy) else { return }
            if flock(fd, LOCK_SH | LOCK_NB) == 0 { busyFd = fd } else { close(fd) }
        } else if busyFd >= 0 {
            flock(busyFd, LOCK_UN)
            close(busyFd)
            busyFd = -1
        }
    }

    func othersBusy() -> Bool {
        mutex.lock()
        defer { mutex.unlock() }
        guard busyFd >= 0 else { return probe(GroupLockNames.busy, shared: false, confirm: 3) }
        // `busy` is shared, so my own shared hold would hide the others: drop it,
        // look (believing a refusal only after retries: another look collides),
        // and take it back (the next evaluation retakes it if that failed).
        flock(busyFd, LOCK_UN)
        var others = true
        for attempt in 0...3 {
            if flock(busyFd, LOCK_EX | LOCK_NB) == 0 {
                others = false
                break
            }
            if attempt < 3 { usleep(2000) }
        }
        flock(busyFd, LOCK_UN)
        if flock(busyFd, LOCK_SH | LOCK_NB) != 0 {
            close(busyFd)
            busyFd = -1
        }
        return others
    }

    func takeIdle() -> Bool {
        mutex.lock()
        defer { mutex.unlock() }
        if idleFd >= 0 { return true }
        guard let fd = openLock(GroupLockNames.idle) else { return false }
        if flock(fd, LOCK_EX | LOCK_NB) == 0 {
            idleFd = fd
            return true
        }
        close(fd)
        return false
    }

    func releaseIdle() {
        mutex.lock()
        defer { mutex.unlock() }
        guard idleFd >= 0 else { return }
        flock(idleFd, LOCK_UN)
        close(idleFd)
        idleFd = -1
    }

    func armedReplaced() -> Bool {
        mutex.lock()
        defer { mutex.unlock() }
        guard armedFd >= 0 else { return false }
        var mine = stat()
        var disk = stat()
        guard fstat(armedFd, &mine) == 0, stat(path(GroupLockNames.armed), &disk) == 0 else {
            return true
        }
        return mine.st_ino != disk.st_ino || mine.st_dev != disk.st_dev
    }

    /// Test hook: the close-on-exec flag of the armed fd (nil when not held).
    var armedFdFlags: Int32? {
        mutex.lock()
        defer { mutex.unlock() }
        return armedFd >= 0 ? fcntl(armedFd, F_GETFD) : nil
    }
}
