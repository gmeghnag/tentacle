import Foundation
import XCTest

@testable import tentacle_desktop

/// P2 (docs/feat/desktop-whole-pc.md): the pictures of several helpers on one Mac. Two
/// `FlockLocks` are two helpers: a `flock` belongs to the open file, not to the process.
/// The fake program stands for macOS's capture service: it fails when another runs.
final class ShotProgramTests: XCTestCase {
    private var folder = ""

    override func setUpWithError() throws {
        folder = NSTemporaryDirectory() + "shot-\(UUID().uuidString)"
        try FileManager.default.createDirectory(atPath: folder, withIntermediateDirectories: true)
    }

    override func tearDown() { try? FileManager.default.removeItem(atPath: folder) }

    private func program(_ name: String, _ body: String) throws -> String {
        let path = "\(folder)/\(name)"
        try "#!/bin/sh\n\(body)\n".write(toFile: path, atomically: true, encoding: .utf8)
        try FileManager.default.setAttributes([.posixPermissions: 0o700], ofItemAtPath: path)
        return path
    }

    /// One more helper on this Mac.
    private func helper(_ path: String, limit: Double = 2, wait: Double = 6, isOurs: Bool = true) -> ShotProgram {
        let locks = FlockLocks(folder: folder)
        return ShotProgram(
            executable: { _ in path }, isOurs: { _ in isOurs },
            openTurn: { locks.openLock(GroupLockNames.shot) }, limit: limit, wait: wait
        )
    }

    private func alone() throws -> String {
        try program("alone", "mkdir '\(folder)/in' || exit 4; /bin/sleep 0.1; rmdir '\(folder)/in'; printf picture")
    }

    private func take(_ helper: ShotProgram) async throws -> String {
        String(decoding: try await helper.picture(window: 1, width: 2, height: 3), as: UTF8.self)
    }

    private func secondsOf(_ work: () async throws -> Void) async rethrows -> Double {
        let start = ProcessInfo.processInfo.systemUptime
        try await work()
        return ProcessInfo.processInfo.systemUptime - start
    }

    // Mutation: no `flock` → the programs overlap and fail → red.
    func testPicturesOfSeveralHelpersNeverOverlap() async throws {
        let path = try alone()
        let pictures = try await withThrowingTaskGroup(of: String.self) { group in
            for _ in 0..<6 {
                let one = helper(path)
                group.addTask { try await self.take(one) }
            }
            return try await group.reduce(into: [String]()) { $0.append($1) }
        }
        XCTAssertEqual(pictures, Array(repeating: "picture", count: 6))
    }

    // Mutation: no limit on the program → the second waits for ever → red.
    func testAProgramThatHangsHoldsTheOthersForItsLimitOnly() async throws {
        let hung = helper(try program("hung", "exec /bin/sleep 60"), limit: 0.4)
        let next = helper(try alone())
        async let first: Void = {
            do {
                _ = try await self.take(hung)
                XCTFail("a hung program gave a picture")
            } catch let error as HelperError {
                XCTAssertEqual(error.code, CGPreflightScreenCaptureAccess() ? "internal" : "no_permission")
            }
        }()
        try await Task.sleep(nanoseconds: 100_000_000)
        let waited = try await secondsOf { let got = try await take(next); XCTAssertEqual(got, "picture") }
        XCTAssertLessThan(waited, 1.5)
        try await first
    }

    // Mutation: the program does not inherit the turn → free at once → red. Mutation: a
    // turn kept in a file that says so → never free → red.
    func testTheTurnOfAHelperThatDiedEndsWithItsProgram() async throws {
        // The dead helper: a process that took the turn, gave it to a program, and was killed.
        let locks = FlockLocks(folder: folder)
        let fd = try XCTUnwrap(locks.openLock(GroupLockNames.shot))
        XCTAssertEqual(flock(fd, LOCK_EX | LOCK_NB), 0)
        var actions: posix_spawn_file_actions_t?
        posix_spawn_file_actions_init(&actions)
        posix_spawn_file_actions_addinherit_np(&actions, fd)
        var argv: [UnsafeMutablePointer<CChar>?] = [strdup("/bin/sleep"), strdup("0.6"), nil]
        var pid: pid_t = 0
        XCTAssertEqual(posix_spawn(&pid, "/bin/sleep", &actions, nil, &argv, nil), 0)
        close(fd)
        let next = helper(try alone())
        let waited = try await secondsOf { let got = try await take(next); XCTAssertEqual(got, "picture") }
        XCTAssertGreaterThan(waited, 0.4, "the program still ran")
        XCTAssertLessThan(waited, 2)
        var status: Int32 = 0
        waitpid(pid, &status, 0)
    }

    /// The helper of the test below, in a process of its own: it dies while it asks whether
    /// the program it started, still stopped, is ours.
    func testHelperThatDiesDuringTheCheck() async throws {
        let shared = ProcessInfo.processInfo.environment["SHOT_DYING_HELPER"] ?? ""
        try XCTSkipIf(shared.isEmpty, "only as the helper of the next test")
        let locks = FlockLocks(folder: shared)
        let dying = ShotProgram(
            executable: { _ in "\(shared)/ran" },
            isOurs: { pid in
                try? "\(pid)".write(toFile: "\(shared)/pid", atomically: true, encoding: .utf8)
                // Not one more line: a killed process may still run a moment.
                while true { kill(getpid(), SIGKILL) }
            },
            openTurn: { locks.openLock(GroupLockNames.shot) }
        )
        _ = try await take(dying)
    }

    // Review finding 2. Mutation: the program not in a process group of its own → it stays
    // stopped with the turn and nobody gets a picture → red. Mutation: SIGHUP left as the
    // helper had it → a helper that ignored it lets an unchecked program run → red.
    func testAHelperThatDiesDuringTheCheckGivesTheTurnBack() async throws {
        _ = try program("ran", "touch '\(folder)/went'")
        signal(SIGHUP, SIG_IGN)
        defer { signal(SIGHUP, SIG_DFL) }
        for ownSession in [true, false] {
            let words = [
                CommandLine.arguments[0], "-XCTest",
                "TentacleDesktopTests.ShotProgramTests/testHelperThatDiesDuringTheCheck",
                Bundle(for: Self.self).bundlePath,
            ]
            var argv = words.map { strdup($0) } + [nil]
            var envp = ProcessInfo.processInfo.environment
                .merging(["SHOT_DYING_HELPER": folder]) { $1 }.map { strdup("\($0)=\($1)") } + [nil]
            defer { for word in argv + envp { free(word) } }
            var actions: posix_spawn_file_actions_t?
            posix_spawn_file_actions_init(&actions)
            defer { posix_spawn_file_actions_destroy(&actions) }
            for fd in [Int32(1), 2] { posix_spawn_file_actions_addopen(&actions, fd, "/dev/null", O_WRONLY, 0) }
            var attributes: posix_spawnattr_t?
            posix_spawnattr_init(&attributes)
            defer { posix_spawnattr_destroy(&attributes) }
            posix_spawnattr_setflags(&attributes, Int16(ownSession ? POSIX_SPAWN_SETSID : POSIX_SPAWN_SETPGROUP))
            var dying: pid_t = 0
            XCTAssertEqual(posix_spawn(&dying, words[0], &actions, &attributes, &argv, &envp), 0)
            var status: Int32 = 0
            waitpid(dying, &status, 0)
            XCTAssertEqual(status, SIGKILL)
            let left = try XCTUnwrap(pid_t(String(contentsOfFile: "\(folder)/pid", encoding: .utf8)))
            defer { kill(left, SIGKILL) }

            do {
                let got = try await take(helper(try alone(), wait: 3))
                XCTAssertEqual(got, "picture")
            } catch {
                XCTFail("the turn never came back (own session: \(ownSession)): \(error)")
            }
            XCTAssertFalse(FileManager.default.fileExists(atPath: "\(folder)/went"), "it never ran")
        }
    }

    // The program ends itself with `alarm` when its helper is gone. Mutation: it takes our
    // thread's signal mask, which blocks SIGALRM → only the helper's limit ends it → red.
    func testTheProgramsOwnTimeLimitWorks() async throws {
        let own = helper(try program("own", "exec /usr/bin/perl -e 'alarm 1; sleep 60'"), limit: 4)
        let waited = await secondsOf { _ = try? await take(own) }
        XCTAssertLessThan(waited, 3)
    }

    // Mutation: wait for ever → red.
    func testATurnThatNeverComesIsRefusedInTime() async throws {
        let locks = FlockLocks(folder: folder)
        let fd = try XCTUnwrap(locks.openLock(GroupLockNames.shot))
        XCTAssertEqual(flock(fd, LOCK_EX | LOCK_NB), 0)
        defer { close(fd) }
        let refused = helper(try alone(), wait: 0.2)
        let waited = await secondsOf {
            do {
                _ = try await take(refused)
                XCTFail("a picture without a turn")
            } catch {}
        }
        XCTAssertLessThan(waited, 1)
    }

    // The daemon gives a shot 10 s (`desktop-link.ts`): an answer of ours must come first.
    func testTheWorstCaseFitsTheDaemonsTime() {
        XCTAssertLessThan(SHOT_TURN_SECONDS + SHOT_PROGRAM_SECONDS, 9)
    }

    // Mutation: run whatever is there → the file appears → red.
    func testAProgramThatIsNotOursNeverRuns() async throws {
        let other = helper(try program("other", "touch '\(folder)/ran'; printf picture"), isOurs: false)
        do {
            _ = try await take(other)
            XCTFail("a replaced program was run")
        } catch {}
        XCTAssertFalse(FileManager.default.fileExists(atPath: "\(folder)/ran"))
        // Nor does it keep the turn.
        let got = try await take(helper(try alone()))
        XCTAssertEqual(got, "picture")
    }

    // Mutation: release it when the picture ends, or never take it → red.
    func testOneHelperAtATimeShowsLivePictures() throws {
        var first: LivePictureRight? = LivePictureRight(locks: FlockLocks(folder: folder))
        let second = LivePictureRight(locks: FlockLocks(folder: folder))
        XCTAssertTrue(try XCTUnwrap(first).take())
        XCTAssertTrue(try XCTUnwrap(first).take(), "its own next picture")
        XCTAssertFalse(second.take())
        first = nil
        XCTAssertTrue(second.take(), "the first helper ended")
        // Not a lost connection: no retry, and no new helper process is asked for.
        XCTAssertFalse(captureConnectionLost(CaptureFailed(detail: CAPTURE_IN_USE)))
        XCTAssertEqual(captureCause(CaptureFailed(detail: CAPTURE_IN_USE)), "capture-in-use")
    }

    func testAProcessIsKnownByItsCodeHash() throws {
        let process = Process()
        process.executableURL = URL(fileURLWithPath: "/bin/sleep")
        process.arguments = ["5"]
        try process.run()
        defer { process.terminate() }
        // Its hash for the architecture it runs as, whichever that is.
        var running: SecCode?
        var code: SecStaticCode?
        var info: CFDictionary?
        let pid = [kSecGuestAttributePid: process.processIdentifier] as CFDictionary
        SecCodeCopyGuestWithAttributes(nil, pid, [], &running)
        SecCodeCopyStaticCode(try XCTUnwrap(running), [], &code)
        SecCodeCopySigningInformation(try XCTUnwrap(code), [], &info)
        let hash = try XCTUnwrap((info as? [String: Any])?[kSecCodeInfoUnique as String] as? Data)
        let hex = hash.map { String(format: "%02x", $0) }.joined()
        XCTAssertTrue(runsCode(process.processIdentifier, hashes: ["00" + hex.dropFirst(2), hex]))
        XCTAssertFalse(runsCode(process.processIdentifier, hashes: [String(repeating: "0", count: 40)]))
        XCTAssertFalse(runsCode(process.processIdentifier, hashes: []))
    }

    func testTheWrittenProgramReplacesThatOfOtherBuilds() throws {
        let locks = FlockLocks(folder: folder)
        let old = try writtenShot(Data("old".utf8), name: "shot-old", in: locks, again: false)
        let new = try writtenShot(Data("new".utf8), name: "shot-new", in: locks, again: false)
        XCTAssertFalse(FileManager.default.fileExists(atPath: old))
        try Data("replaced".utf8).write(to: URL(fileURLWithPath: new))
        _ = try writtenShot(Data("new".utf8), name: "shot-new", in: locks, again: true)
        XCTAssertEqual(try Data(contentsOf: URL(fileURLWithPath: new)), Data("new".utf8))
    }

    /// The capture service is reached by the program, and by a live picture: nothing else of
    /// the helper may open the connection that two helpers take from each other.
    func testOnlyTheLivePictureUsesScreenCaptureKit() throws {
        let sources = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
            .appendingPathComponent("../../Sources/TentacleDesktop").standardizedFileURL
        let files = try FileManager.default.contentsOfDirectory(at: sources, includingPropertiesForKeys: nil)
        let users = try files.filter {
            let text = try String(contentsOf: $0, encoding: .utf8).split(separator: "\n")
                .filter { !$0.contains("///") && !$0.contains("// ") }.joined(separator: "\n")
            return text.contains("SCShareableContent") || text.contains("SCScreenshotManager")
        }
        XCTAssertEqual(users.map(\.lastPathComponent), ["StreamCapture.swift"])
    }
}
