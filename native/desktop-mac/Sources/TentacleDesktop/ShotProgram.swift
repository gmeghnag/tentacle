import CoreGraphics
import Darwin
import Foundation
import MachO
import Security

/// The helper's pictures (docs/feat/desktop-whole-pc.md, P2): a small program takes
/// one and ends. ONE runs at a time on this Mac, whatever the number of helpers.
///
/// **The turn is the program's life.** It is a `flock` on a file every helper shares,
/// and the program inherits it: the turn ends when the program does, even if the helper
/// that started it died first, also before it let the program run (`spawn`).
///
/// The worst wait for a helper is `running × limit`, never more than `wait`; a live
/// picture holds no turn, so it delays nobody.

/// How long one program may run.
let SHOT_PROGRAM_SECONDS: TimeInterval = 2
/// How long a helper waits for its turn. With the program's own time it stays under the
/// 10 s the daemon gives a shot.
let SHOT_TURN_SECONDS: TimeInterval = 6
private let SHOT_POLL_NANOS: UInt64 = 10_000_000

struct ShotProgram: Sendable {
    /// The program's path. Asked while the turn is held; `again`: the one it named last
    /// time was not ours, write it anew.
    var executable: @Sendable (_ again: Bool) throws -> String
    /// Is the process that was started (and runs nothing yet) our program?
    var isOurs: @Sendable (pid_t) -> Bool
    /// The file the turn is taken on, open.
    var openTurn: @Sendable () -> Int32?
    var limit = SHOT_PROGRAM_SECONDS
    var wait = SHOT_TURN_SECONDS

    /// The window's picture as PNG, `width`×`height` pixels.
    func picture(window: CGWindowID, width: Int, height: Int) async throws -> Data {
        let turn = try await takeTurn()
        let words = [String(window), String(width), String(height), String(Int(limit.rounded(.up)))]
        let started: Running
        do {
            // Ours only covers the start: from then on the program alone holds the turn.
            defer { close(turn) }
            started = try start(words, turn: turn)
        }
        let (data, status) = await finish(started)
        switch status {
        case 0 where !data.isEmpty: return data
        case 3 << 8: throw HelperError(code: FailureCode.noSuchWindow, message: "window \(window) is gone")
        case SIGKILL, SIGALRM: throw shotFailure("macOS did not give the picture in time")
        default: throw shotFailure("macOS gave no picture of that window")
        }
    }

    private func takeTurn() async throws -> Int32 {
        guard let fd = openTurn() else { throw shotFailure("the picture lock is unavailable") }
        let deadline = ProcessInfo.processInfo.systemUptime + wait
        while flock(fd, LOCK_EX | LOCK_NB) != 0 {
            guard ProcessInfo.processInfo.systemUptime < deadline else {
                close(fd)
                throw shotFailure("other tentacles on this computer are taking pictures, try again")
            }
            try? await Task.sleep(nanoseconds: SHOT_POLL_NANOS)
        }
        return fd
    }

    private struct Running {
        var pid: pid_t
        var output: Int32
    }

    /// Start the program, stopped, and let it go only when it is the one we know: it works
    /// under this helper's Screen Recording grant, and any program of this user could have
    /// replaced the file. A known limit: a program of this user can send SIGCONT before the
    /// check ends, so a replaced one can run for that moment. It gains nothing: this helper
    /// gives a picture to whoever starts it, and what a refused program wrote is thrown away.
    private func start(_ words: [String], turn: Int32) throws -> Running {
        for again in [false, true] {
            let path = try executable(again)
            guard let started = spawn(path, words, turn: turn) else { continue }
            if isOurs(started.pid) {
                kill(started.pid, SIGCONT)
                return started
            }
            kill(started.pid, SIGKILL)
            reap(started.pid)
            close(started.output)
        }
        throw shotFailure("the picture program could not be started")
    }

    private func spawn(_ path: String, _ words: [String], turn: Int32) -> Running? {
        var ends: [Int32] = [-1, -1]
        guard pipe(&ends) == 0 else { return nil }
        for end in ends { _ = fcntl(end, F_SETFD, FD_CLOEXEC) }
        defer { close(ends[1]) }
        var actions: posix_spawn_file_actions_t?
        posix_spawn_file_actions_init(&actions)
        defer { posix_spawn_file_actions_destroy(&actions) }
        // Our own stdin and stdout are the protocol wire.
        posix_spawn_file_actions_addopen(&actions, 0, "/dev/null", O_RDONLY, 0)
        posix_spawn_file_actions_adddup2(&actions, ends[1], 1)
        posix_spawn_file_actions_addopen(&actions, 2, "/dev/null", O_WRONLY, 0)
        // The turn: the same open file, so the same lock.
        posix_spawn_file_actions_addinherit_np(&actions, turn)
        var attributes: posix_spawnattr_t?
        posix_spawnattr_init(&attributes)
        defer { posix_spawnattr_destroy(&attributes) }
        // A process group of its own, and the signals as macOS has them (a child takes the
        // mask of the thread that starts it, and ours blocks them): if this helper dies while
        // the program is still stopped, the kernel ends the program (a stopped group left
        // without its parent gets SIGHUP), and the turn with it. Its own time limit runs
        // only from its first instruction.
        posix_spawnattr_setpgroup(&attributes, 0)
        var hangup = sigset_t()
        sigemptyset(&hangup)
        sigaddset(&hangup, SIGHUP)
        posix_spawnattr_setsigdefault(&attributes, &hangup)
        var nothing = sigset_t()
        sigemptyset(&nothing)
        posix_spawnattr_setsigmask(&attributes, &nothing)
        posix_spawnattr_setflags(
            &attributes,
            Int16(
                POSIX_SPAWN_CLOEXEC_DEFAULT | POSIX_SPAWN_START_SUSPENDED
                    | POSIX_SPAWN_SETPGROUP | POSIX_SPAWN_SETSIGDEF | POSIX_SPAWN_SETSIGMASK
            )
        )
        var argv: [UnsafeMutablePointer<CChar>?] = ([path] + words).map { strdup($0) } + [nil]
        var envp: [UnsafeMutablePointer<CChar>?] = [nil]
        defer { for word in argv { free(word) } }
        var pid: pid_t = 0
        guard posix_spawn(&pid, path, &actions, &attributes, &argv, &envp) == 0 else {
            close(ends[0])
            return nil
        }
        return Running(pid: pid, output: ends[0])
    }

    /// What it wrote and how it ended, at most `limit` seconds from now. Off the
    /// cooperative pool: both reads block.
    private func finish(_ running: Running) async -> (Data, Int32) {
        await withCheckedContinuation { done in
            DispatchQueue.global(qos: .userInitiated).async {
                // Cancelled before the reap, on the same queue: it never hits another process.
                let clock = DispatchQueue(label: "tentacle.shot.limit")
                let timer = DispatchSource.makeTimerSource(queue: clock)
                timer.schedule(deadline: .now() + limit)
                timer.setEventHandler { kill(running.pid, SIGKILL) }
                timer.resume()
                let output = FileHandle(fileDescriptor: running.output, closeOnDealloc: true)
                let data = (try? output.readToEnd()) ?? Data()
                var info = siginfo_t()
                while waitid(P_PID, id_t(running.pid), &info, WEXITED | WNOWAIT) != 0, errno == EINTR {}
                clock.sync { timer.cancel() }
                done.resume(returning: (data, reap(running.pid)))
            }
        }
    }

    @discardableResult
    private func reap(_ pid: pid_t) -> Int32 {
        var status: Int32 = -1
        while waitpid(pid, &status, 0) < 0, errno == EINTR {}
        return status
    }
}

private func shotFailure(_ message: String) -> HelperError {
    if !CGPreflightScreenCaptureAccess() {
        return HelperError(code: FailureCode.noPermission, message: "Screen Recording")
    }
    return HelperError(code: FailureCode.internalError, message: message)
}

// MARK: - the real program

/// The program travels inside this executable (`scripts/desktop-build.ts` puts it there),
/// so an install stays one file. It runs from the folder the helpers share.
private struct EmbeddedShot {
    var program: Data
    /// The code hash of each architecture's half, as `codesign` printed them.
    var hashes: [String]

    static let mine: EmbeddedShot? = {
        guard let program = section("__shot"), let list = section("__shothash") else { return nil }
        let hashes = String(decoding: list, as: UTF8.self).split(whereSeparator: \.isWhitespace).map(String.init)
        return hashes.isEmpty ? nil : EmbeddedShot(program: program, hashes: hashes)
    }()

    private static func section(_ name: String) -> Data? {
        guard let header = _dyld_get_image_header(0) else { return nil }
        var size: UInt = 0
        let bytes = header.withMemoryRebound(to: mach_header_64.self, capacity: 1) {
            getsectiondata($0, "__TEXT", name, &size)
        }
        return bytes.map { Data(bytes: $0, count: Int(size)) }
    }
}

func shotProgramHashes() -> [String] { EmbeddedShot.mine?.hashes ?? [] }

extension ShotProgram {
    static let live: ShotProgram = {
        let locks = FlockLocks()
        return ShotProgram(
            executable: { again in
                guard let mine = EmbeddedShot.mine else {
                    throw shotFailure("this build has no picture program: use `bun run desktop:build`")
                }
                return try writtenShot(mine.program, name: "shot-\(mine.hashes[0])", in: locks, again: again)
            },
            isOurs: { pid in runsCode(pid, hashes: EmbeddedShot.mine?.hashes ?? []) },
            openTurn: { locks.openLock(GroupLockNames.shot) }
        )
    }()
}

/// The program's file. Written once per build; those of other builds are removed.
func writtenShot(_ program: Data, name: String, in locks: FlockLocks, again: Bool) throws -> String {
    guard locks.ensureFolder() else { throw shotFailure("the tentacle folder is unavailable") }
    let files = FileManager.default
    let path = (locks.folder as NSString).appendingPathComponent(name)
    if !again, access(path, X_OK) == 0 { return path }
    for old in (try? files.contentsOfDirectory(atPath: locks.folder)) ?? [] where old.hasPrefix("shot-") {
        try? files.removeItem(atPath: (locks.folder as NSString).appendingPathComponent(old))
    }
    // A new file each time: macOS remembers the signature of the one it ran.
    guard files.createFile(atPath: path, contents: program, attributes: [.posixPermissions: 0o700]) else {
        throw shotFailure("the picture program could not be written")
    }
    return path
}

/// Does this process run code with one of these hashes? Asked of the kernel, so what the
/// file says by now does not count.
func runsCode(_ pid: pid_t, hashes: [String]) -> Bool {
    let text = hashes.map { "cdhash H\"\($0)\"" }.joined(separator: " or ")
    var code: SecCode?
    var requirement: SecRequirement?
    guard
        !hashes.isEmpty,
        SecCodeCopyGuestWithAttributes(nil, [kSecGuestAttributePid: pid] as CFDictionary, [], &code) == errSecSuccess,
        SecRequirementCreateWithString(text as CFString, [], &requirement) == errSecSuccess,
        let code, let requirement
    else { return false }
    return SecCodeCheckValidity(code, [], requirement) == errSecSuccess
}
