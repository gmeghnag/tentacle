import Darwin
import Foundation

/// Taking our OWN TCC identity (decision 1, proven by S0).
///
/// macOS attributes a child's permission request to its *responsible process* —
/// by default the terminal that started `tentacle daemon`. Granting Screen
/// Recording + Accessibility to a terminal hands them to every process in it,
/// including every shell command the model runs, which would bypass the D1 asks.
/// So the helper disclaims that inheritance at start-up: it re-spawns itself
/// with `posix_spawnattr_t` + `responsibility_spawnattrs_setdisclaim` (the SPI
/// Chromium and LLDB use) and the child is its own responsible process, which is
/// what the TCC entry (`tentacle-desktop`) then refers to.
///
/// It FAILS CLOSED: without the SPI the helper refuses to serve (it never runs
/// attributed to the terminal).

/// What start-up must do. Pure, so its table is a unit test.
enum DisclaimPlan: Equatable {
    /// We are the outer process: spawn ourselves disclaimed, forward signals,
    /// exit with the child's code.
    case respawn
    /// We are already the disclaimed child (or the caller said so): serve.
    case serve
    /// No SPI: serve, but refuse every op (never terminal-attributed).
    case serveUnisolated
}

/// The variable the outer process sets for its child. Private: nothing outside
/// this helper reads it.
let ISOLATION_ENV = "TENTACLE_DESKTOP_ISOLATED"

func disclaimPlan(symbolFound: Bool, alreadyDisclaimed: Bool) -> DisclaimPlan {
    if alreadyDisclaimed { return .serve }
    return symbolFound ? .respawn : .serveUnisolated
}

typealias SetDisclaimFn = @convention(c) (UnsafeMutablePointer<posix_spawnattr_t?>?, Int32) -> Int32

/// The SPI, or `nil` when this macOS stopped exporting it.
func disclaimFunction() -> SetDisclaimFn? {
    guard
        let symbol = dlsym(
            UnsafeMutableRawPointer(bitPattern: -2), // RTLD_DEFAULT
            "responsibility_spawnattrs_setdisclaim"
        )
    else { return nil }
    return unsafeBitCast(symbol, to: SetDisclaimFn.self)
}

/// The child whose signals we forward (a global: a C signal handler captures
/// nothing).
private nonisolated(unsafe) var forwardedPid: pid_t = 0

/// Re-spawn this executable disclaimed and wait for it. Returns its exit code,
/// or `nil` when the spawn itself failed (the caller then serves unisolated).
func respawnIsolated(executable: String, arguments: [String], environment: [String: String]) -> Int32? {
    guard let setDisclaim = disclaimFunction() else { return nil }
    var attributes: posix_spawnattr_t?
    posix_spawnattr_init(&attributes)
    defer { posix_spawnattr_destroy(&attributes) }
    if setDisclaim(&attributes, 1) != 0 { return nil }

    var childEnvironment = environment
    childEnvironment[ISOLATION_ENV] = "1"

    // argv/envp as the C arrays `posix_spawn` takes. `argv[0]` is the real path,
    // so the TCC identity is this file whatever the caller named it.
    var argv: [UnsafeMutablePointer<CChar>?] = ([executable] + arguments).map { strdup($0) }
    argv.append(nil)
    var envp: [UnsafeMutablePointer<CChar>?] = childEnvironment.map { strdup("\($0.key)=\($0.value)") }
    envp.append(nil)
    defer {
        for pointer in argv where pointer != nil { free(pointer) }
        for pointer in envp where pointer != nil { free(pointer) }
    }

    var pid: pid_t = 0
    let spawned = posix_spawn(&pid, executable, nil, &attributes, &argv, &envp)
    guard spawned == 0 else { return nil }

    // SIGTERM/SIGINT (the daemon's `dispose`) reach the CHILD: the wrapper exists
    // only to hold the disclaim, so it must not swallow them.
    forwardedPid = pid
    signal(SIGTERM) { _ in if forwardedPid > 0 { kill(forwardedPid, SIGTERM) } }
    signal(SIGINT) { _ in if forwardedPid > 0 { kill(forwardedPid, SIGINT) } }
    signal(SIGHUP) { _ in if forwardedPid > 0 { kill(forwardedPid, SIGHUP) } }
    signal(SIGPIPE, SIG_IGN)

    var status: Int32 = 0
    while waitpid(pid, &status, 0) < 0 {
        if errno != EINTR { return nil }
    }
    forwardedPid = 0
    let signalNumber = status & 0x7F
    return signalNumber == 0 ? (status >> 8) & 0xFF : 128 + signalNumber
}

/// Exit when the process that started us dies, so a killed wrapper leaves no
/// orphan holding a screen-capture grant (kqueue `NOTE_EXIT`, off the main
/// thread).
func exitWhenParentDies() {
    let parent = getppid()
    guard parent > 1 else { return }
    Thread.detachNewThread {
        let queue = kqueue()
        if queue < 0 { return }
        defer { close(queue) }
        var registration = kevent(
            ident: UInt(parent),
            filter: Int16(EVFILT_PROC),
            flags: UInt16(EV_ADD | EV_ENABLE),
            fflags: UInt32(NOTE_EXIT),
            data: 0,
            udata: nil
        )
        if kevent(queue, &registration, 1, nil, 0, nil) < 0 { return }
        var event = kevent()
        // Blocks until the watched process exits; a failure means it is gone.
        _ = kevent(queue, nil, 0, &event, 1, nil)
        exit(0)
    }
}

/// Where this executable really is (for the child's `argv[0]`).
func executablePath(_ fallback: String) -> String {
    var buffer = [CChar](repeating: 0, count: Int(PATH_MAX))
    if realpath(fallback, &buffer) != nil {
        return String(cString: buffer)
    }
    return fallback
}
