import CoreMedia
import Darwin
import Foundation

/// The helper's half of the media sidecar (docs/feat/live-lv1b.md B): the frame
/// codec, the bounded backlog, and the process that is fed and reaped. The
/// sidecar can only send what is written here, so ending the writes and the
/// process ends the stream — the lease stays enforced in the helper.
///
/// Framing, shared with `native/media-sidecar/framing.go`
/// (`testdata/frames.hex`): `[u8 type][u32 BE length][payload]`.

let SIDECAR_AU_CAP = 4 << 20
let SIDECAR_CTRL_CAP = 64 << 10
let SIDECAR_BACKLOG_LIMIT = 2 << 20
let SIDECAR_BINARY_NAME = "tentacle-media-sidecar"

private let SIDECAR_HEADER_SIZE = 5
private let SIDECAR_AU_HEADER_SIZE = 9
private let SIDECAR_PROTOCOL_VERSION = 1

struct SidecarViolation: Error {}

enum SidecarFrameKind: UInt8 {
    case au = 1
    case ctrl = 2

    var cap: Int { self == .au ? SIDECAR_AU_CAP : SIDECAR_CTRL_CAP }
}

struct SidecarFrame: Equatable {
    var kind: SidecarFrameKind
    var payload: Data
}

private func appendBigEndian<Value: FixedWidthInteger>(_ value: Value, to data: inout Data) {
    withUnsafeBytes(of: value.bigEndian) { data.append(contentsOf: $0) }
}

func sidecarFrame(_ kind: SidecarFrameKind, _ payload: Data) throws -> Data {
    guard payload.count <= kind.cap else { throw SidecarViolation() }
    var out = Data(capacity: SIDECAR_HEADER_SIZE + payload.count)
    out.append(kind.rawValue)
    appendBigEndian(UInt32(payload.count), to: &out)
    out.append(payload)
    return out
}

func sidecarAUFrame(ptsMicros: UInt64, keyframe: Bool, data: Data) throws -> Data {
    guard data.count <= SIDECAR_AU_CAP - SIDECAR_AU_HEADER_SIZE else { throw SidecarViolation() }
    var payload = Data(capacity: SIDECAR_AU_HEADER_SIZE + data.count)
    appendBigEndian(ptsMicros, to: &payload)
    payload.append(keyframe ? 1 : 0)
    payload.append(data)
    return try sidecarFrame(.au, payload)
}

/// The ctrl `offer` message (docs/feat/live-lv4.md): `ice` only when non-empty,
/// so a stream without TURN sends exactly LV1's `{"sdp","t"}`.
func offerCtrlMessage(offer: String, ice: [IceServer], maxBps: Int? = nil) -> [String: Any] {
    var message: [String: Any] = ["t": "offer", "sdp": offer]
    if !ice.isEmpty { message["ice"] = ice.map(\.frameValue) }
    // live-video-hd: only an HD stream names its estimator ceiling, so an auto
    // stream's frame stays exactly today's.
    if let maxBps { message["maxBps"] = maxBps }
    return message
}

func sidecarCtrlFrame(_ message: [String: Any]) throws -> Data {
    let json = try JSONSerialization.data(
        withJSONObject: message, options: [.sortedKeys, .withoutEscapingSlashes]
    )
    return try sidecarFrame(.ctrl, json)
}

/// Incremental: bytes arrive in any split. A length over the kind's cap is
/// refused from the header alone; nothing is ever reserved from a claimed length.
struct SidecarFrameDecoder {
    private var buffer = Data()

    mutating func append(_ data: Data) throws -> [SidecarFrame] {
        buffer.append(data)
        var frames: [SidecarFrame] = []
        while buffer.count >= SIDECAR_HEADER_SIZE {
            let header = [UInt8](buffer.prefix(SIDECAR_HEADER_SIZE))
            guard let kind = SidecarFrameKind(rawValue: header[0]) else { throw SidecarViolation() }
            let length = header[1...].reduce(0) { ($0 << 8) | Int($1) }
            guard length <= kind.cap else { throw SidecarViolation() }
            let total = SIDECAR_HEADER_SIZE + length
            guard buffer.count >= total else { break }
            let payload = Data(buffer.dropFirst(SIDECAR_HEADER_SIZE).prefix(length))
            frames.append(SidecarFrame(kind: kind, payload: payload))
            buffer = Data(buffer.dropFirst(total))
        }
        return frames
    }
}

/// What the sidecar says. An unknown `t` is ignored; unknown members are too.
enum SidecarMessage: Equatable {
    case hello(version: Int)
    case answer(sdp: String, fec: Bool, playoutDelay: Bool)
    case keyframe
    case bitrate(Int)
    case state(String, reason: String?)
    case unknown
}

func sidecarMessage(_ payload: Data) throws -> SidecarMessage {
    guard
        let object = try JSONSerialization.jsonObject(with: payload) as? [String: Any],
        let type = object["t"] as? String
    else { throw SidecarViolation() }
    switch type {
    case "hello":
        guard let version = object["v"] as? Int else { throw SidecarViolation() }
        return .hello(version: version)
    case "answer":
        guard let sdp = object["sdp"] as? String, let fec = object["fec"] as? Bool,
            let playoutDelay = object["playoutDelay"] as? Bool
        else { throw SidecarViolation() }
        return .answer(sdp: sdp, fec: fec, playoutDelay: playoutDelay)
    case "keyframe":
        return .keyframe
    case "bitrate":
        guard let bps = object["bps"] as? Int else { throw SidecarViolation() }
        return .bitrate(bps)
    case "state":
        guard let state = object["state"] as? String else { throw SidecarViolation() }
        return .state(state, reason: object["reason"] as? String)
    default:
        return .unknown
    }
}

/// Access-unit frames not yet taken by the writer. Overflow drops the whole GOP
/// tail, so an orphan P-frame is never sent. One unit alone is not a backlog: it
/// is taken whatever its size (up to the frame cap), or a large IDR could never
/// leave.
struct SidecarBacklog {
    let limit: Int
    private var pending: [Data] = []
    private(set) var bytes = 0
    private var awaitingKeyframe = false

    init(limit: Int = SIDECAR_BACKLOG_LIMIT) { self.limit = limit }

    var isEmpty: Bool { pending.isEmpty }

    /// `true` = ask the encoder for a keyframe. Asked again on every unit dropped
    /// while waiting: the encoder coalesces requests, so a single one made right
    /// after an IDR (which may be what was just dropped) can be ignored.
    mutating func push(_ frame: Data, keyframe: Bool) -> Bool {
        if awaitingKeyframe, !keyframe { return true }
        if !pending.isEmpty, bytes + frame.count > limit {
            discard()
            if !keyframe {
                awaitingKeyframe = true
                return true
            }
        }
        if keyframe { awaitingKeyframe = false }
        pending.append(frame)
        bytes += frame.count
        return false
    }

    mutating func pop() -> Data? {
        guard !pending.isEmpty else { return nil }
        let first = pending.removeFirst()
        bytes -= first.count
        return first
    }

    mutating func discard() {
        pending.removeAll()
        bytes = 0
    }
}

// MARK: - the process

struct SidecarProcess {
    var pid: pid_t
    /// The helper's end: non-blocking, close-on-exec, never raises SIGPIPE.
    var fd: Int32
}

/// Spawn with one socket on fd 3, `/dev/null` on 0/1/2 (our stdin/stdout are the
/// protocol wire), no other descriptor and an empty environment.
func spawnSidecar(executable: String, arguments: [String], stderr: Int32? = nil) -> SidecarProcess? {
    var ends: [Int32] = [-1, -1]
    guard socketpair(AF_UNIX, SOCK_STREAM, 0, &ends) == 0 else { return nil }
    let ours = ends[0]
    var theirs = ends[1]
    var spawned = false
    defer {
        if theirs >= 0 { close(theirs) }
        if !spawned { close(ours) }
    }
    _ = fcntl(ours, F_SETFD, FD_CLOEXEC)
    _ = fcntl(theirs, F_SETFD, FD_CLOEXEC)
    // Out of the way of the descriptors the file actions below write.
    if theirs < 4 {
        let moved = fcntl(theirs, F_DUPFD_CLOEXEC, 4)
        close(theirs)
        theirs = moved
        if moved < 0 { return nil }
    }
    var one: Int32 = 1
    guard
        setsockopt(ours, SOL_SOCKET, SO_NOSIGPIPE, &one, socklen_t(MemoryLayout<Int32>.size)) == 0,
        fcntl(ours, F_SETFL, fcntl(ours, F_GETFL) | O_NONBLOCK) == 0
    else { return nil }

    var actions: posix_spawn_file_actions_t?
    posix_spawn_file_actions_init(&actions)
    defer { posix_spawn_file_actions_destroy(&actions) }
    posix_spawn_file_actions_addopen(&actions, 0, "/dev/null", O_RDONLY, 0)
    posix_spawn_file_actions_addopen(&actions, 1, "/dev/null", O_WRONLY, 0)
    // fd 2 is `stderr` when the caller has one open (the helper's log), else null.
    if let log = stderr, fcntl(log, F_GETFD) != -1 {
        if log == STDERR_FILENO {
            // Without this `POSIX_SPAWN_CLOEXEC_DEFAULT` closes it.
            posix_spawn_file_actions_addinherit_np(&actions, STDERR_FILENO)
        } else {
            posix_spawn_file_actions_adddup2(&actions, log, 2)
        }
    } else {
        posix_spawn_file_actions_addopen(&actions, 2, "/dev/null", O_WRONLY, 0)
    }
    posix_spawn_file_actions_adddup2(&actions, theirs, 3)
    var attributes: posix_spawnattr_t?
    posix_spawnattr_init(&attributes)
    defer { posix_spawnattr_destroy(&attributes) }
    posix_spawnattr_setflags(&attributes, Int16(POSIX_SPAWN_CLOEXEC_DEFAULT))

    var argv: [UnsafeMutablePointer<CChar>?] = ([executable] + arguments).map { strdup($0) }
    argv.append(nil)
    var envp: [UnsafeMutablePointer<CChar>?] = [nil]
    defer {
        for pointer in argv where pointer != nil { free(pointer) }
    }
    var pid: pid_t = 0
    guard posix_spawn(&pid, executable, &actions, &attributes, &argv, &envp) == 0 else {
        return nil
    }
    spawned = true
    return SidecarProcess(pid: pid, fd: ours)
}

/// The sidecar is the file beside the helper. No PATH or environment lookup: the
/// helper holds the Screen Recording grant and spawns nothing else.
func sidecarPath(besideExecutable executable: String) -> String {
    ((executable as NSString).deletingLastPathComponent as NSString)
        .appendingPathComponent(SIDECAR_BINARY_NAME)
}

/// `sidecarPath` for this process, from the kernel's path and not from `argv[0]`.
func ownSidecarPath() -> String? {
    var size = UInt32(PATH_MAX)
    var buffer = [CChar](repeating: 0, count: Int(size))
    guard _NSGetExecutablePath(&buffer, &size) == 0 else { return nil }
    return sidecarPath(besideExecutable: executablePath(String(cString: buffer)))
}

enum SidecarEnd: Equatable {
    /// We asked.
    case stopped
    /// Violation, EOF, unexpected exit, `state failed/closed`, spawn failure.
    /// `detail` is a fixed token saying which, for the logs only.
    case failed(detail: String)
}

/// The reasons a sidecar's `state failed` may name (`framing.go`); anything else
/// is `internal`, so no free text travels on.
private let SIDECAR_FAILURE_REASONS: Set<String> = ["ice", "bad-offer", "no-h264", "internal"]

/// All called on one serial queue, in order; `onEnd` is last and fires once.
struct SidecarEvents {
    var onAnswer: (_ sdp: String, _ fec: Bool, _ playoutDelay: Bool) -> Void = { _, _, _ in }
    var onConnected: () -> Void = {}
    var onKeyframe: () -> Void = {}
    var onBitrate: (Int) -> Void = { _ in }
    var onEnd: (SidecarEnd) -> Void = { _ in }
}

struct SidecarTiming {
    var hello: TimeInterval = 3
    var writeStall: TimeInterval = 2
    var killGrace: TimeInterval = 0.5
}

private let SIDECAR_READ_POLL_MS: Int32 = 50
private let SIDECAR_WRITE_POLL_MS: Int32 = 20
/// How long the reader may still drain what an exited child sent.
private let SIDECAR_EXIT_DRAIN: TimeInterval = 0.1

/// One sidecar process, used once. `send` and `stop` never block: writes live on
/// their own queue, so a stalled sidecar cannot hold up the pipeline queue where
/// `stillLeased` runs.
final class Sidecar: @unchecked Sendable {
    private let executable: String
    private let arguments: [String]
    private let timing: SidecarTiming
    /// Where the child's fd 2 goes; nil = `/dev/null`.
    private let stderrFd: Int32?
    private let afterSpawn: (pid_t) -> Void
    private let writeQueue = DispatchQueue(label: "tentacle.sidecar.write")
    private let eventQueue = DispatchQueue(label: "tentacle.sidecar.events")
    /// Touched only on `eventQueue`; emptied after `onEnd`.
    private var events: SidecarEvents

    private let lock = NSLock()
    private var started = false
    private var end: SidecarEnd?
    private var child: pid_t = 0
    private var reaped = false
    private var fd: Int32 = -1
    /// The reader and an active writer: the last one out closes `fd`.
    private var users = 0
    private var control: [Data] = []
    private var backlog = SidecarBacklog()
    /// The frame being written, and how much of it already left.
    private var current: Data?
    private var offset = 0
    private var pumping = false

    init(
        executable: String,
        arguments: [String] = [],
        timing: SidecarTiming = SidecarTiming(),
        events: SidecarEvents = SidecarEvents(),
        stderr: Int32? = nil,
        afterSpawn: @escaping (pid_t) -> Void = { _ in }
    ) {
        self.executable = executable
        self.arguments = arguments
        self.timing = timing
        self.stderrFd = stderr
        self.events = events
        self.afterSpawn = afterSpawn
    }

    private func locked<Value>(_ body: () -> Value) -> Value {
        lock.lock()
        defer { lock.unlock() }
        return body()
    }

    var pid: pid_t { locked { child } }
    var isReaped: Bool { locked { reaped } }
    var pendingBytes: Int { locked { backlog.bytes } }

    /// Spawn and hand over the offer. Once; ignored after a `stop()`.
    func start(offer: String, ice: [IceServer] = [], maxBps: Int? = nil) {
        let first = locked { () -> Bool in
            guard !started, end == nil else { return false }
            started = true
            return true
        }
        guard first else { return }
        // `ice` only when non-empty: without TURN the frame is LV1's, byte for byte.
        guard let frame = try? sidecarCtrlFrame(offerCtrlMessage(offer: offer, ice: ice, maxBps: maxBps)),
            let process = spawnSidecar(executable: executable, arguments: arguments, stderr: stderrFd)
        else { return finish(.failed(detail: "spawn")) }
        afterSpawn(process.pid)
        let adopted = locked { () -> Bool in
            child = process.pid
            // A `stop()` landed during the spawn: nothing is adopted.
            guard end == nil else {
                kill(process.pid, SIGKILL)
                close(process.fd)
                return false
            }
            fd = process.fd
            users = 1
            control.append(frame)
            startWriterLocked()
            return true
        }
        Thread.detachNewThread { self.reap(process.pid) }
        if adopted { Thread.detachNewThread { self.read(process.fd) } }
    }

    func send(_ unit: StreamAccessUnit) {
        let time = CMTimeConvertScale(unit.pts, timescale: 1_000_000, method: .default)
        let micros = time.isNumeric ? UInt64(max(0, time.value)) : 0
        guard let frame = try? sidecarAUFrame(
            ptsMicros: micros, keyframe: unit.isKeyframe, data: unit.data
        ) else { return finish(.failed(detail: "violation")) }
        let wantsKeyframe = locked { () -> Bool in
            guard end == nil else { return false }
            let wants = backlog.push(frame, keyframe: unit.isKeyframe)
            startWriterLocked()
            return wants
        }
        if wantsKeyframe { emit { $0.onKeyframe() } }
    }

    /// Idempotent, any thread, never blocks.
    func stop() {
        finish(.stopped)
    }

    /// The detail of a failed end; nil while running or after a `stop()`. Set
    /// before `onEnd` is delivered, so whatever that end stops can read it.
    var failureDetail: String? {
        locked {
            if case let .failed(detail) = end { return detail }
            return nil
        }
    }

    private func emit(_ call: @escaping (SidecarEvents) -> Void) {
        eventQueue.async { call(self.events) }
    }

    /// The one ending: nothing queued survives it, the socket is shut down and
    /// the process killed — after `killGrace` when we asked, at once otherwise.
    private func finish(_ reason: SidecarEnd) {
        let first = locked { () -> Bool in
            guard end == nil else { return false }
            end = reason
            backlog.discard()
            control.removeAll()
            if fd >= 0 {
                // Best effort, and never inside a half-written frame.
                if reason == .stopped, offset == 0, let stop = try? sidecarCtrlFrame(["t": "stop"]) {
                    _ = stop.withUnsafeBytes { Darwin.send(fd, $0.baseAddress, $0.count, MSG_DONTWAIT) }
                }
                shutdown(fd, SHUT_RDWR)
            }
            current = nil
            offset = 0
            return true
        }
        guard first else { return }
        if reason == .stopped {
            DispatchQueue.global().asyncAfter(deadline: .now() + timing.killGrace) {
                self.killIfAlive()
            }
        } else {
            killIfAlive()
        }
        eventQueue.async {
            self.events.onEnd(reason)
            self.events = SidecarEvents()
        }
    }

    /// Under the lock `reap` takes to reap: an unreaped pid cannot be reused.
    private func killIfAlive() {
        locked {
            if child > 0, !reaped { kill(child, SIGKILL) }
        }
    }

    /// The one `waitpid` caller.
    private func reap(_ pid: pid_t) {
        var info = siginfo_t()
        // Wait for the exit WITHOUT reaping, so the reap happens under the lock.
        while waitid(P_PID, id_t(pid), &info, WEXITED | WNOWAIT) != 0 {
            if errno != EINTR { break }
        }
        locked {
            var status: Int32 = 0
            while waitpid(pid, &status, 0) < 0 {
                if errno != EINTR { break }
            }
            reaped = true
        }
        // The reader normally sees EOF first; this covers a held-open socket.
        DispatchQueue.global().asyncAfter(deadline: .now() + SIDECAR_EXIT_DRAIN) {
            self.finish(.failed(detail: "sidecar-exit"))
        }
    }

    private func releaseLocked() {
        users -= 1
        if users == 0, end != nil, fd >= 0 {
            close(fd)
            fd = -1
        }
    }

    // MARK: reading

    private func read(_ descriptor: Int32) {
        var decoder = SidecarFrameDecoder()
        var buffer = [UInt8](repeating: 0, count: 64 << 10)
        var greeted = false
        let helloDeadline = ProcessInfo.processInfo.systemUptime + timing.hello
        while locked({ end == nil }) {
            if !greeted, ProcessInfo.processInfo.systemUptime > helloDeadline {
                finish(.failed(detail: "hello-timeout"))
                break
            }
            var poller = pollfd(fd: descriptor, events: Int16(POLLIN), revents: 0)
            if poll(&poller, 1, SIDECAR_READ_POLL_MS) <= 0 { continue }
            let count = Darwin.read(descriptor, &buffer, buffer.count)
            if count < 0, errno == EAGAIN || errno == EINTR { continue }
            guard count > 0 else {
                finish(.failed(detail: "sidecar-exit"))
                break
            }
            do {
                for frame in try decoder.append(Data(buffer[0..<count])) {
                    // The sidecar never sends access units.
                    guard frame.kind == .ctrl else { throw SidecarViolation() }
                    try handle(sidecarMessage(frame.payload), greeted: &greeted)
                }
            } catch {
                finish(.failed(detail: "violation"))
            }
        }
        locked { releaseLocked() }
    }

    private func handle(_ message: SidecarMessage, greeted: inout Bool) throws {
        guard greeted else {
            guard message == .hello(version: SIDECAR_PROTOCOL_VERSION) else {
                throw SidecarViolation()
            }
            greeted = true
            return
        }
        switch message {
        case let .answer(sdp, fec, playoutDelay):
            emit { $0.onAnswer(sdp, fec, playoutDelay) }
        case .keyframe:
            emit { $0.onKeyframe() }
        case let .bitrate(bps):
            emit { $0.onBitrate(bps) }
        case let .state(state, reason):
            if state == "connected" {
                emit { $0.onConnected() }
            } else if state == "failed" {
                let known = reason.flatMap { SIDECAR_FAILURE_REASONS.contains($0) ? $0 : nil }
                finish(.failed(detail: known ?? "internal"))
            } else if state == "closed" {
                finish(.failed(detail: "peer-closed"))
            }
        case .hello, .unknown:
            break
        }
    }

    // MARK: writing

    private func startWriterLocked() {
        guard !pumping, end == nil, fd >= 0, !control.isEmpty || !backlog.isEmpty else { return }
        pumping = true
        users += 1
        writeQueue.async { self.pump() }
    }

    private enum WriteStep {
        case done
        case wrote
        case blocked(Int32)
        case broken
    }

    /// One non-blocking write under the lock, so `finish` never interleaves.
    private func writeStep(fresh: inout Bool) -> WriteStep {
        locked {
            if end == nil, current == nil {
                current = control.isEmpty ? backlog.pop() : control.removeFirst()
                offset = 0
                fresh = true
            }
            guard end == nil, let frame = current else {
                pumping = false
                releaseLocked()
                return .done
            }
            let sent = frame.withUnsafeBytes { raw -> Int in
                guard let base = raw.baseAddress else { return 0 }
                return Darwin.send(fd, base + offset, raw.count - offset, 0)
            }
            let code = errno
            guard sent > 0 else {
                return sent < 0 && code != EAGAIN && code != EINTR ? .broken : .blocked(fd)
            }
            offset += sent
            if offset == frame.count {
                current = nil
                offset = 0
            }
            return .wrote
        }
    }

    private func pump() {
        var lastProgress = ProcessInfo.processInfo.systemUptime
        while true {
            var fresh = false
            let step = writeStep(fresh: &fresh)
            let now = ProcessInfo.processInfo.systemUptime
            if fresh { lastProgress = now }
            switch step {
            case .done:
                return
            case .wrote:
                lastProgress = now
            case .broken:
                finish(.failed(detail: "sidecar-exit"))
            case let .blocked(descriptor):
                if now - lastProgress > timing.writeStall {
                    finish(.failed(detail: "write-stall"))
                } else {
                    // Safe outside the lock: this writer holds a use of `fd`.
                    var poller = pollfd(fd: descriptor, events: Int16(POLLOUT), revents: 0)
                    _ = poll(&poller, 1, SIDECAR_WRITE_POLL_MS)
                }
            }
        }
    }
}

// MARK: - the bridge

/// What a sidecar drives. `StreamPipeline` is one.
protocol LiveEncoder: AnyObject {
    func requestKeyframe()
    func setTargetBitrate(_ bps: Int)
    func stop()
}

extension StreamPipeline: LiveEncoder {}

/// One sidecar bound to one encoder. Construct it, build the pipeline with
/// `sink: bridge.send` and `onStop: bridge.encoderStopped`, then `bind` it.
/// Either side ending ends the other.
final class SidecarBridge: @unchecked Sendable {
    private let lock = NSLock()
    private var encoder: LiveEncoder?
    private var ended = false
    private var sidecar: Sidecar?

    init(
        executable: String,
        arguments: [String] = [],
        timing: SidecarTiming = SidecarTiming(),
        events: SidecarEvents = SidecarEvents(),
        stderr: Int32? = nil
    ) {
        // Strong captures on purpose: the encoder must be stopped even if the
        // owner dropped the bridge. `Sidecar` lets go of them after `onEnd`.
        var wired = events
        wired.onKeyframe = {
            self.current()?.requestKeyframe()
            events.onKeyframe()
        }
        wired.onBitrate = { bps in
            self.current()?.setTargetBitrate(bps)
            events.onBitrate(bps)
        }
        wired.onEnd = { reason in
            self.takeEncoder(ending: true)?.stop()
            events.onEnd(reason)
        }
        sidecar = Sidecar(
            executable: executable, arguments: arguments, timing: timing, events: wired, stderr: stderr
        )
    }

    var failureDetail: String? { sidecar?.failureDetail }

    private func current() -> LiveEncoder? {
        lock.lock()
        defer { lock.unlock() }
        return encoder
    }

    private func takeEncoder(ending: Bool) -> LiveEncoder? {
        lock.lock()
        defer { lock.unlock() }
        if ending { ended = true }
        let taken = encoder
        encoder = nil
        return taken
    }

    func bind(_ encoder: LiveEncoder) {
        lock.lock()
        let alreadyEnded = ended
        if !alreadyEnded { self.encoder = encoder }
        lock.unlock()
        if alreadyEnded { encoder.stop() }
    }

    func start(offer: String) { sidecar?.start(offer: offer) }
    func start(offer: String, ice: [IceServer]) { sidecar?.start(offer: offer, ice: ice) }
    func start(offer: String, ice: [IceServer], maxBps: Int?) {
        sidecar?.start(offer: offer, ice: ice, maxBps: maxBps)
    }

    func send(_ unit: StreamAccessUnit) { sidecar?.send(unit) }

    /// The pipeline's `onStop`.
    func encoderStopped() {
        _ = takeEncoder(ending: false)
        sidecar?.stop()
    }
}
