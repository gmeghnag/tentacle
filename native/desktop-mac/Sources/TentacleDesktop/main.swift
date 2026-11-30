import Foundation

/// The helper's front door (docs/feat/desktop-control-d2.md A).
///
/// No arguments: speak the D1 wire on stdin/stdout until EOF. Non-protocol
/// modes, all of which print plain lines and exit: `--version` (the release
/// smoke test and the installer's "does it run on this Mac" check) and `--setup`
/// (the two TCC grants, decision 4).
///
/// **Start-up order is load-bearing.** Everything except `--version` first takes
/// its own TCC identity (decision 1): the outer process re-spawns itself
/// disclaimed, forwards signals, and exits with the child's code. It writes
/// nothing to stdout — stdout is the wire. If the SPI is missing or the spawn
/// fails, the helper still answers but refuses every op, because running
/// attributed to the terminal is exactly what must never happen.

let writer = LineWriter()
let arguments = Array(CommandLine.arguments.dropFirst())
let environment = ProcessInfo.processInfo.environment

if arguments.contains("--version") {
    out("tentacle-desktop \(HELPER_CLI_VERSION) protocol \(HELPER_PROTOCOL_VERSION)")
    exit(0)
}

let plan = disclaimPlan(
    symbolFound: disclaimFunction() != nil,
    alreadyDisclaimed: environment[ISOLATION_ENV] == "1"
)

switch plan {
case .respawn:
    let executable = executablePath(CommandLine.arguments.first ?? "tentacle-desktop")
    if let code = respawnIsolated(
        executable: executable,
        arguments: arguments,
        environment: environment
    ) {
        exit(code)
    }
    // The spawn failed: still answer, but as an unisolated helper.
    serve(unisolated: true, arguments: arguments)
case .serve:
    serve(unisolated: false, arguments: arguments)
case .serveUnisolated:
    serve(unisolated: true, arguments: arguments)
}

// MARK: - serving

/// `--setup`, or the protocol loop until stdin EOF. Never returns.
func serve(unisolated: Bool, arguments: [String]) -> Never {
    if arguments.contains("--setup") {
        exit(runSetup(unisolated: unisolated))
    }
    // A killed wrapper must not leave a child holding a screen-capture grant.
    exitWhenParentDies()
    runProtocolLoop(unisolated: unisolated)
    exit(0)
}

/// Read stdin line by line on the main thread; each op answers from its own
/// Task, so a slow capture never blocks a probe (the TS pending map handles
/// out-of-order ids).
func runProtocolLoop(unisolated: Bool) {
    let input = FileHandle.standardInput
    var buffer = Data()
    while true {
        let chunk = input.availableData
        if chunk.isEmpty { return } // EOF: the lifetime rule, the daemon is gone
        buffer.append(chunk)
        while let newline = buffer.firstIndex(of: 0x0A) {
            let line = String(decoding: buffer[buffer.startIndex..<newline], as: UTF8.self)
            buffer.removeSubrange(buffer.startIndex...newline)
            if line.trimmingCharacters(in: .whitespaces).isEmpty { continue }
            handle(line: line, unisolated: unisolated)
        }
    }
}

/// One line in, one reply out. An unparseable line or an unknown op is
/// `bad_request` for that id and the helper keeps serving: one bad frame must
/// never kill the daemon's child.
func handle(line: String, unisolated: Bool) {
    switch decodeRequest(line) {
    case .unparseable:
        writer.write(
            .failure(id: 0, code: FailureCode.badRequest, message: "unparseable request line")
        )
    case let .request(request):
        guard let op = request.known else {
            writer.write(
                .failure(
                    id: request.id,
                    code: FailureCode.badRequest,
                    message: "unknown op \(request.op)"
                )
            )
            return
        }
        if op == .probe {
            // The probe is cheap and must never queue behind a capture.
            writer.write(.ok(id: request.id, result: liveProbe(unisolated: unisolated).json))
            return
        }
        Task.detached {
            do {
                let result = try await perform(op, request: request, unisolated: unisolated)
                writer.write(.ok(id: request.id, result: result))
            } catch let failure as HelperError {
                writer.write(.failure(id: request.id, code: failure.code, message: failure.message))
            } catch {
                writer.write(
                    .failure(id: request.id, code: FailureCode.internalError, message: "\(error)")
                )
            }
        }
    }
}

/// The three OS ops. Their arguments are mandatory on the wire (the TS side
/// always sends them), so a missing one is the caller's `bad_request`.
func perform(
    _ op: HelperOp,
    request: HelperRequest,
    unisolated: Bool
) async throws -> [String: Any] {
    switch op {
    case .probe:
        return liveProbe(unisolated: unisolated).json
    case .windows:
        return try await windowsResult(unisolated: unisolated)
    case .shot:
        guard let window = request.window, let maxEdge = request.maxEdge else {
            throw HelperError(code: FailureCode.badRequest, message: "shot needs window and maxEdge")
        }
        return try await shotResult(window: window, maxEdge: maxEdge, unisolated: unisolated)
    case .tree:
        guard let window = request.window, let maxNodes = request.maxNodes else {
            throw HelperError(code: FailureCode.badRequest, message: "tree needs window and maxNodes")
        }
        return try await treeResult(window: window, maxNodes: maxNodes, unisolated: unisolated)
    }
}
