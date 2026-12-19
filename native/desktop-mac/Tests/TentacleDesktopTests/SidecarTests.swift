import CoreMedia
import Darwin
import XCTest

@testable import tentacle_desktop

/// The helper's half of the media sidecar (docs/feat/live-lv1b.md B). The
/// «sidecar» here is `/bin/sh -c` talking on fd 3, so no Go binary, capture or
/// TCC grant is needed.

private final class Box<Value>: @unchecked Sendable {
    private let lock = NSLock()
    private var stored: Value
    init(_ value: Value) { stored = value }
    var value: Value {
        lock.lock()
        defer { lock.unlock() }
        return stored
    }
    func update(_ change: (inout Value) -> Void) {
        lock.lock()
        defer { lock.unlock() }
        change(&stored)
    }
}

private struct Timeout: Error {}

/// Polls the condition the next assertion reads; throws when it never holds.
private func until(_ what: String, seconds: TimeInterval = 5, _ condition: () -> Bool) throws {
    let deadline = Date().addingTimeInterval(seconds)
    while !condition() {
        if Date() > deadline {
            XCTFail("timed out waiting for \(what)")
            throw Timeout()
        }
        usleep(2000)
    }
}

/// `{"t":"hello","v":1}` as one CTRL frame, written by the shell fixture.
private let HELLO = #"printf '\002\000\000\000\023{"t":"hello","v":1}' >&3"#
private let FOREVER = "while :; do sleep 1; done"

private final class Recorder: @unchecked Sendable {
    let ends = Box<[SidecarEnd]>([])
    let keyframes = Box(0)
    let bitrates = Box<[Int]>([])
    let connected = Box(0)
    var events: SidecarEvents {
        var events = SidecarEvents()
        events.onEnd = { end in self.ends.update { $0.append(end) } }
        events.onKeyframe = { self.keyframes.update { $0 += 1 } }
        events.onBitrate = { bps in self.bitrates.update { $0.append(bps) } }
        events.onConnected = { self.connected.update { $0 += 1 } }
        return events
    }
}

private func shell(
    _ script: String, _ recorder: Recorder, timing: SidecarTiming = SidecarTiming()
) -> Sidecar {
    Sidecar(
        executable: "/bin/sh", arguments: ["-c", script], timing: timing, events: recorder.events
    )
}

private func unit(_ bytes: Int, keyframe: Bool = false) -> StreamAccessUnit {
    StreamAccessUnit(
        token: "t", data: Data(repeating: 0xAB, count: bytes), isKeyframe: keyframe,
        pts: CMTime(value: 1000, timescale: 1000)
    )
}

private func scratch() throws -> URL {
    let url = FileManager.default.temporaryDirectory
        .appendingPathComponent("sidecar-\(UUID().uuidString)")
    try FileManager.default.createDirectory(at: url, withIntermediateDirectories: true)
    return url
}

private func assertNoChild(_ pid: pid_t, file: StaticString = #filePath, line: UInt = #line) {
    var status: Int32 = 0
    let result = waitpid(pid, &status, WNOHANG)
    let code = errno
    XCTAssertEqual(result, -1, "already reaped", file: file, line: line)
    XCTAssertEqual(code, ECHILD, file: file, line: line)
}

/// The processes this test process started and has not reaped.
private func children() -> Set<pid_t> {
    var pids = [pid_t](repeating: 0, count: 1024)
    let found = proc_listchildpids(
        getpid(), &pids, Int32(pids.count * MemoryLayout<pid_t>.stride)
    )
    return Set(pids.prefix(Int(max(0, found))).filter { $0 > 0 })
}

/// No fake sidecar outlives its test. `stop()` kills after a grace period on a
/// timer, which is lost if the test process ends first, and the fake, unlike the
/// real sidecar, does not quit when its socket closes: 209 of them were found
/// alive after one day of runs. So each test waits for its own, and one still
/// there is killed AND fails the test.
class ChildlessTestCase: XCTestCase {
    private var before: Set<pid_t> = []

    override func setUp() {
        super.setUp()
        before = children()
    }

    override func tearDown() {
        let deadline = Date().addingTimeInterval(3)
        var left = children().subtracting(before)
        while !left.isEmpty, Date() < deadline {
            usleep(5000)
            left = children().subtracting(before)
        }
        for pid in left { kill(pid, SIGKILL) }
        XCTAssertEqual(left, [], "a child outlived the test")
        super.tearDown()
    }
}

// MARK: - pure

final class SidecarFramingTests: XCTestCase {
    private func golden() throws -> [Data] {
        let url = URL(fileURLWithPath: #filePath)
            .deletingLastPathComponent().deletingLastPathComponent()
            .deletingLastPathComponent().deletingLastPathComponent()
            .appendingPathComponent("media-sidecar/testdata/frames.hex")
        return try String(contentsOf: url, encoding: .utf8)
            .split(separator: "\n")
            .filter { !$0.hasPrefix("#") }
            .map { line in
                var data = Data()
                var index = line.startIndex
                while index < line.endIndex {
                    let next = line.index(index, offsetBy: 2)
                    data.append(UInt8(line[index..<next], radix: 16) ?? 0)
                    index = next
                }
                return data
            }
    }

    func testGoldenBytes() throws {
        let frames = try golden()
        XCTAssertEqual(frames.count, 4)
        guard frames.count == 4 else { return }
        // AU payload = 8 pts + 1 flags + Annex-B.
        let idr = try sidecarAUFrame(
            ptsMicros: 1_000_000, keyframe: true, data: frames[0].dropFirst(14)
        )
        XCTAssertEqual(idr, frames[0])
        let delta = try sidecarAUFrame(
            ptsMicros: 1_033_000, keyframe: false, data: frames[1].dropFirst(14)
        )
        XCTAssertEqual(delta, frames[1])
        XCTAssertEqual(try sidecarCtrlFrame(["t": "stop"]), frames[3])
        var decoder = SidecarFrameDecoder()
        var decoded: [SidecarFrame] = []
        // One byte at a time: a split read is the normal case on a socket.
        for byte in frames.reduce(Data(), +) { decoded += try decoder.append(Data([byte])) }
        XCTAssertEqual(decoded.map(\.kind), [.au, .au, .ctrl, .ctrl])
        guard decoded.count == 4 else { return }
        XCTAssertEqual(try sidecarMessage(decoded[2].payload), .hello(version: 1))
    }

    func testCapsAreCheckedFromTheHeaderAlone() throws {
        func header(_ kind: UInt8, _ length: Int) -> Data {
            Data([kind, UInt8(length >> 24 & 0xFF), UInt8(length >> 16 & 0xFF),
                  UInt8(length >> 8 & 0xFF), UInt8(length & 0xFF)])
        }
        for bad in [header(2, SIDECAR_CTRL_CAP + 1), header(1, SIDECAR_AU_CAP + 1),
                    header(9, 0), header(1, 0xFFFF_FFFF)] {
            var decoder = SidecarFrameDecoder()
            XCTAssertThrowsError(try decoder.append(bad), "\(Array(bad))")
        }
        var decoder = SidecarFrameDecoder()
        XCTAssertEqual(try decoder.append(header(1, SIDECAR_AU_CAP)), [])
        XCTAssertThrowsError(
            try sidecarAUFrame(ptsMicros: 0, keyframe: true, data: Data(count: SIDECAR_AU_CAP))
        )
        XCTAssertNoThrow(
            try sidecarAUFrame(ptsMicros: 0, keyframe: true, data: Data(count: SIDECAR_AU_CAP - 9))
        )
    }

    func testControlDecode() throws {
        func decode(_ json: String) throws -> SidecarMessage {
            try sidecarMessage(Data(json.utf8))
        }
        XCTAssertEqual(
            try decode(#"{"t":"answer","sdp":"v=0","fec":false,"playoutDelay":true,"x":1}"#),
            .answer(sdp: "v=0", fec: false, playoutDelay: true)
        )
        XCTAssertEqual(try decode(#"{"t":"keyframe"}"#), .keyframe)
        XCTAssertEqual(try decode(#"{"t":"bitrate","bps":2000000}"#), .bitrate(2_000_000))
        XCTAssertEqual(try decode(#"{"t":"state","state":"failed","reason":"ice"}"#), .state("failed", reason: "ice"))
        XCTAssertEqual(try decode(#"{"t":"later"}"#), .unknown)
        for bad in ["nope", "[1]", #"{"v":1}"#, #"{"t":"bitrate"}"#, #"{"t":"hello"}"#] {
            XCTAssertThrowsError(try decode(bad), bad)
        }
    }

    func testBacklogDropsTheWholeGopTailOnOverflow() {
        var backlog = SidecarBacklog(limit: 100)
        XCTAssertFalse(backlog.push(Data(count: 60), keyframe: true))
        XCTAssertFalse(backlog.push(Data(count: 40), keyframe: false), "exactly at the limit")
        XCTAssertTrue(backlog.push(Data(count: 1), keyframe: false), "overflow asks for a keyframe")
        XCTAssertEqual(backlog.bytes, 0, "everything pending is dropped")
        // Room again, but a P-frame would be an orphan; ask again, because the
        // first request may have been coalesced away.
        XCTAssertTrue(backlog.push(Data(count: 1), keyframe: false))
        XCTAssertNil(backlog.pop())
        XCTAssertFalse(backlog.push(Data(count: 10), keyframe: true))
        XCTAssertFalse(backlog.push(Data(count: 5), keyframe: false))
        XCTAssertEqual(backlog.pop()?.count, 10)
        XCTAssertEqual(backlog.pop()?.count, 5)
        XCTAssertEqual(backlog.bytes, 0)
    }

    func testBacklogTakesOneLargeUnitAndAKeyframeThatOverflows() {
        var backlog = SidecarBacklog(limit: 100)
        XCTAssertFalse(backlog.push(Data(count: 150), keyframe: true), "alone it is not a backlog")
        XCTAssertFalse(backlog.push(Data(count: 70), keyframe: true), "a keyframe restarts the GOP")
        XCTAssertEqual(backlog.pop()?.count, 70)
        XCTAssertNil(backlog.pop())
    }

    func testTheSidecarIsASibling() {
        XCTAssertEqual(
            sidecarPath(besideExecutable: "/a/b/tentacle-desktop"), "/a/b/tentacle-media-sidecar"
        )
    }
}

// MARK: - the process

final class SidecarProcessTests: ChildlessTestCase {
    // Mutation: drop `SO_NOSIGPIPE` → this write kills the test process.
    func testAWriteToADeadSidecarIsAnErrorNotASignal() throws {
        let previous = signal(SIGPIPE, SIG_DFL)
        defer { signal(SIGPIPE, previous) }
        guard let child = spawnSidecar(executable: "/bin/sh", arguments: ["-c", "exit 0"]) else {
            return XCTFail("spawn")
        }
        defer { close(child.fd) }
        var status: Int32 = 0
        XCTAssertEqual(waitpid(child.pid, &status, 0), child.pid)
        var byte: UInt8 = 0
        let sent = Darwin.send(child.fd, &byte, 1, 0)
        let code = errno
        XCTAssertEqual(sent, -1)
        XCTAssertEqual(code, EPIPE)
    }

    // Mutation: drop `POSIX_SPAWN_CLOEXEC_DEFAULT` → the child sees our fd.
    func testTheChildInheritsNoDescriptorAndNotOurStdout() throws {
        let dir = try scratch()
        defer { try? FileManager.default.removeItem(at: dir) }
        let free = (20...200).map { Int32($0) }.first { fcntl($0, F_GETFD) == -1 }
        guard let leak = free else { return XCTFail("no free descriptor") }
        let null = open("/dev/null", O_RDONLY)
        XCTAssertEqual(dup2(null, leak), leak)
        if null != leak { close(null) }
        defer { close(leak) }
        var pipes: [Int32] = [0, 0]
        XCTAssertEqual(pipe(&pipes), 0)
        let report = dir.appendingPathComponent("report").path
        let script = "echo leaked-out; echo leaked-err >&2; "
            + "if [ -e /dev/fd/\(leak) ]; then echo leak > '\(report)'; "
            + "else echo clean > '\(report)'; fi"
        fflush(stdout)
        let saved = (dup(1), dup(2))
        dup2(pipes[1], 1)
        dup2(pipes[1], 2)
        let child = spawnSidecar(executable: "/bin/sh", arguments: ["-c", script])
        var status: Int32 = 0
        if let child { waitpid(child.pid, &status, 0) }
        dup2(saved.0, 1)
        dup2(saved.1, 2)
        close(saved.0)
        close(saved.1)
        close(pipes[1])
        var buffer = [UInt8](repeating: 0, count: 4096)
        let count = read(pipes[0], &buffer, buffer.count)
        close(pipes[0])
        guard let child else { return XCTFail("spawn") }
        close(child.fd)
        let seen = String(decoding: buffer.prefix(max(0, count)), as: UTF8.self)
        XCTAssertFalse(seen.contains("leaked"), "the child wrote to our stdout/stderr")
        XCTAssertEqual(try String(contentsOfFile: report, encoding: .utf8), "clean\n")
    }

    func testAnExitedSidecarEndsOnceAsFailed() throws {
        let recorder = Recorder()
        let sidecar = shell("\(HELLO); exit 0", recorder)
        sidecar.start(offer: "v=0")
        try until("reaped") { sidecar.isReaped }
        try until("onEnd") { !recorder.ends.value.isEmpty }
        sidecar.send(unit(100, keyframe: true))
        sidecar.stop()
        usleep(20_000)
        XCTAssertEqual(recorder.ends.value, [.failed(detail: "sidecar-exit")])
    }

    // Diagnostics: the end says WHY (docs/fix/live-video-diagnostics.md).
    func testAStateEndCarriesTheSidecarsReason() throws {
        let cases: [(String, String)] = [
            (#"\055{"t":"state","state":"failed","reason":"ice"}"#, "ice"),
            (#"\055{"t":"state","state":"failed","reason":"x y"}"#, "internal"),
            (#"\036{"t":"state","state":"closed"}"#, "peer-closed"),
        ]
        for (frame, detail) in cases {
            let recorder = Recorder()
            let script = HELLO + #"; printf '\002\000\000\000"# + frame + "' >&3; \(FOREVER)"
            let sidecar = shell(script, recorder)
            sidecar.start(offer: "v=0")
            try until("onEnd") { !recorder.ends.value.isEmpty }
            XCTAssertEqual(recorder.ends.value, [.failed(detail: detail)], frame)
        }
    }

    func testTheSidecarsStderrGoesToTheGivenDescriptor() throws {
        let dir = try scratch()
        defer { try? FileManager.default.removeItem(at: dir) }
        let path = dir.appendingPathComponent("log").path
        let log = open(path, O_WRONLY | O_CREAT | O_APPEND | O_CLOEXEC, 0o600)
        XCTAssertGreaterThanOrEqual(log, 0)
        defer { close(log) }
        let child = spawnSidecar(executable: "/bin/sh", arguments: ["-c", "echo x >&2"], stderr: log)
        guard let child else { return XCTFail("spawn") }
        defer { close(child.fd) }
        var status: Int32 = 0
        XCTAssertEqual(waitpid(child.pid, &status, 0), child.pid)
        XCTAssertEqual(try String(contentsOfFile: path, encoding: .utf8), "x\n")
    }

    // The production value: our own fd 2 must survive CLOEXEC_DEFAULT.
    func testTheSidecarInheritsOurStderrWhenAsked() throws {
        let dir = try scratch()
        defer { try? FileManager.default.removeItem(at: dir) }
        let path = dir.appendingPathComponent("log").path
        let log = open(path, O_WRONLY | O_CREAT | O_APPEND, 0o600)
        XCTAssertGreaterThanOrEqual(log, 0)
        let saved = dup(2)
        dup2(log, 2)
        let child = spawnSidecar(
            executable: "/bin/sh", arguments: ["-c", "echo y >&2"], stderr: STDERR_FILENO
        )
        var status: Int32 = 0
        if let child { waitpid(child.pid, &status, 0) }
        dup2(saved, 2)
        close(saved)
        close(log)
        guard let child else { return XCTFail("spawn") }
        close(child.fd)
        XCTAssertTrue(try String(contentsOfFile: path, encoding: .utf8).contains("y\n"))
    }

    func testAMissingBinaryFails() throws {
        let recorder = Recorder()
        let sidecar = Sidecar(executable: "/nonexistent/sidecar", events: recorder.events)
        sidecar.start(offer: "v=0")
        try until("onEnd") { !recorder.ends.value.isEmpty }
        XCTAssertEqual(recorder.ends.value, [.failed(detail: "spawn")])
    }

    func testControlMessagesReachTheOwner() throws {
        let recorder = Recorder()
        let script = HELLO
            + #"; printf '\002\000\000\000\020{"t":"keyframe"}' >&3"#
            + #"; printf '\002\000\000\000\035{"t":"bitrate","bps":2000000}' >&3"#
            + #"; printf '\002\000\000\000\041{"t":"state","state":"connected"}' >&3"#
            + "; \(FOREVER)"
        let sidecar = shell(script, recorder)
        defer { sidecar.stop() }
        sidecar.start(offer: "v=0")
        try until("connected") { recorder.connected.value == 1 }
        XCTAssertEqual(recorder.keyframes.value, 1)
        XCTAssertEqual(recorder.bitrates.value, [2_000_000])
        XCTAssertEqual(recorder.ends.value, [])
    }

    func testAnOversizeInboundFrameKillsTheSidecar() throws {
        let recorder = Recorder()
        let sidecar = shell(
            "\(HELLO); printf '\\002\\377\\377\\377\\377' >&3; \(FOREVER)", recorder
        )
        sidecar.start(offer: "v=0")
        try until("reaped") { sidecar.isReaped }
        try until("onEnd") { !recorder.ends.value.isEmpty }
        XCTAssertEqual(recorder.ends.value, [.failed(detail: "violation")])
    }

    func testNoHelloOrAWrongVersionFails() throws {
        for script in [FOREVER, #"printf '\002\000\000\000\023{"t":"hello","v":2}' >&3; "# + FOREVER] {
            let recorder = Recorder()
            var timing = SidecarTiming()
            timing.hello = 0.3
            let sidecar = shell(script, recorder, timing: timing)
            sidecar.start(offer: "v=0")
            try until("reaped") { sidecar.isReaped }
            try until("onEnd") { !recorder.ends.value.isEmpty }
            XCTAssertEqual(recorder.ends.value, [.failed(detail: script == FOREVER ? "hello-timeout" : "violation")])
        }
    }

    func testAStalledSidecarNeverBlocksTheCallerAndIsKilled() throws {
        let recorder = Recorder()
        var timing = SidecarTiming()
        timing.writeStall = 0.3
        let sidecar = shell("\(HELLO); \(FOREVER)", recorder, timing: timing)
        defer { sidecar.stop() }
        sidecar.start(offer: "v=0")
        let first = Date()
        sidecar.send(unit(1 << 20, keyframe: true))
        XCTAssertLessThan(Date().timeIntervalSince(first), 0.25, "send returned at once")
        // The writer has taken the first frame, which no socket buffer holds whole.
        // A flood before that drops it with the rest: nothing is being written, so
        // nothing stalls (the flake on a busy Mac).
        try until("the first frame is being written") { sidecar.pendingBytes == 0 }
        let began = Date()
        for _ in 0..<20 { sidecar.send(unit(1 << 19)) }
        XCTAssertLessThan(Date().timeIntervalSince(began), 0.25, "send returned at once")
        XCTAssertLessThanOrEqual(sidecar.pendingBytes, SIDECAR_BACKLOG_LIMIT)
        try until("overflow asks for a keyframe") { recorder.keyframes.value > 0 }
        try until("reaped") { sidecar.isReaped }
        try until("onEnd") { !recorder.ends.value.isEmpty }
        XCTAssertEqual(recorder.ends.value, [.failed(detail: "write-stall")])
    }

    func testASidecarThatIgnoresStopAndEOFIsKilledAndReaped() throws {
        let dir = try scratch()
        defer { try? FileManager.default.removeItem(at: dir) }
        let ready = dir.appendingPathComponent("ready").path
        let recorder = Recorder()
        let sidecar = shell(
            "trap '' TERM HUP INT PIPE; \(HELLO); : > '\(ready)'; \(FOREVER)", recorder
        )
        sidecar.start(offer: "v=0")
        try until("child ready") { FileManager.default.fileExists(atPath: ready) }
        let pid = sidecar.pid
        sidecar.stop()
        XCTAssertFalse(sidecar.isReaped, "it ignores the stop and the EOF")
        sidecar.stop()
        try until("reaped") { sidecar.isReaped }
        try until("onEnd") { !recorder.ends.value.isEmpty }
        assertNoChild(pid)
        XCTAssertEqual(recorder.ends.value, [.stopped])
    }

    // Mutation: do not discard the backlog in `stop()` → `pendingBytes` stays.
    func testStopDiscardsTheBacklogAndNoAccessUnitReachesTheChildAfterwards() throws {
        let dir = try scratch()
        defer { try? FileManager.default.removeItem(at: dir) }
        let go = dir.appendingPathComponent("go").path
        let out = dir.appendingPathComponent("out").path
        let done = dir.appendingPathComponent("done").path
        let recorder = Recorder()
        var timing = SidecarTiming()
        timing.killGrace = 3
        let ready = dir.appendingPathComponent("ready").path
        let sidecar = shell(
            "\(HELLO); : > '\(ready)'; while [ ! -f '\(go)' ]; do sleep 0.02; done; "
                + "cat <&3 > '\(out)'; : > '\(done)'",
            recorder, timing: timing
        )
        sidecar.start(offer: "v=0")
        // Not before: a shutdown ahead of the child's own write would SIGPIPE it.
        try until("child ready") { FileManager.default.fileExists(atPath: ready) }
        for _ in 0..<4 { sidecar.send(unit(300_000, keyframe: true)) }
        XCTAssertGreaterThan(sidecar.pendingBytes, 0, "the child is not reading")
        sidecar.stop()
        XCTAssertEqual(sidecar.pendingBytes, 0, "the backlog is discarded by stop()")
        sidecar.send(unit(300_000, keyframe: true))
        XCTAssertEqual(sidecar.pendingBytes, 0, "nothing is queued after stop()")
        FileManager.default.createFile(atPath: go, contents: nil)
        try until("child drained") { FileManager.default.fileExists(atPath: done) }
        let received = try Data(contentsOf: URL(fileURLWithPath: out))
        XCTAssertLessThan(received.count, 300_000, "no whole access unit arrived after stop()")
        try until("reaped") { sidecar.isReaped }
    }

    func testStopBeforeAndDuringSpawn() throws {
        let early = Recorder()
        let never = shell(FOREVER, early)
        never.stop()
        never.start(offer: "v=0")
        try until("onEnd") { !early.ends.value.isEmpty }
        XCTAssertEqual(never.pid, 0, "nothing was spawned")

        let recorder = Recorder()
        let spawned = Box<pid_t>(0)
        let holder = Box<Sidecar?>(nil)
        let sidecar = Sidecar(
            executable: "/bin/sh", arguments: ["-c", FOREVER], events: recorder.events,
            afterSpawn: { pid in
                spawned.update { $0 = pid }
                holder.value?.stop()
            }
        )
        holder.update { $0 = sidecar }
        sidecar.start(offer: "v=0")
        try until("reaped") { sidecar.isReaped }
        try until("onEnd") { !recorder.ends.value.isEmpty }
        XCTAssertGreaterThan(spawned.value, 0)
        assertNoChild(spawned.value)
        XCTAssertEqual(recorder.ends.value, [.stopped])
        holder.update { $0 = nil }
    }
}

// MARK: - the bridge

private final class FakeEncoder: LiveEncoder, @unchecked Sendable {
    let keyframes = Box(0)
    let bitrates = Box<[Int]>([])
    let stops = Box(0)
    var onStop: () -> Void = {}
    func requestKeyframe() { keyframes.update { $0 += 1 } }
    func setTargetBitrate(_ bps: Int) { bitrates.update { $0.append(bps) } }
    func stop() {
        var first = false
        stops.update { first = $0 == 0; $0 += 1 }
        if first { onStop() }
    }
}

final class SidecarBridgeTests: ChildlessTestCase {
    private func bridge(_ script: String, _ recorder: Recorder) -> (SidecarBridge, FakeEncoder) {
        let bridge = SidecarBridge(
            executable: "/bin/sh", arguments: ["-c", script], events: recorder.events
        )
        let encoder = FakeEncoder()
        encoder.onStop = { bridge.encoderStopped() }
        return (bridge, encoder)
    }

    func testKeyframeBitrateAndSidecarEndReachTheEncoder() throws {
        let recorder = Recorder()
        let script = HELLO
            + #"; printf '\002\000\000\000\020{"t":"keyframe"}' >&3"#
            + #"; printf '\002\000\000\000\035{"t":"bitrate","bps":2000000}' >&3"#
            + "; exit 0"
        let (bridge, encoder) = bridge(script, recorder)
        bridge.bind(encoder)
        bridge.start(offer: "v=0")
        try until("encoder stopped") { encoder.stops.value > 0 }
        try until("onEnd") { !recorder.ends.value.isEmpty }
        XCTAssertEqual(recorder.ends.value, [.failed(detail: "sidecar-exit")])
    }

    func testMessagesAreForwarded() throws {
        let recorder = Recorder()
        let script = HELLO
            + #"; printf '\002\000\000\000\020{"t":"keyframe"}' >&3"#
            + #"; printf '\002\000\000\000\035{"t":"bitrate","bps":2000000}' >&3"#
            + "; \(FOREVER)"
        let (bridge, encoder) = bridge(script, recorder)
        bridge.bind(encoder)
        bridge.start(offer: "v=0")
        try until("bitrate") { encoder.bitrates.value == [2_000_000] }
        XCTAssertEqual(encoder.keyframes.value, 1)
        XCTAssertEqual(encoder.stops.value, 0)
        encoder.stop()
        try until("sidecar stopped") { recorder.ends.value == [.stopped] }
    }

    func testASidecarThatDiedBeforeBindStillStopsTheEncoder() throws {
        let recorder = Recorder()
        let (bridge, encoder) = bridge("exit 0", recorder)
        bridge.start(offer: "v=0")
        try until("onEnd") { !recorder.ends.value.isEmpty }
        bridge.bind(encoder)
        try until("encoder stopped") { encoder.stops.value > 0 }
    }
}
