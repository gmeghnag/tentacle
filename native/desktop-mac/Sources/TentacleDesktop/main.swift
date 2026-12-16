import AppKit
import Carbon.HIToolbox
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
///
/// d3b: the main thread belongs to AppKit now (D3's precondition — the event
/// tap, the hotkey and the status item are main-thread objects), so the wire is
/// read on a thread of its own. EOF still means exit: the daemon is gone.
func serve(unisolated: Bool, arguments: [String]) -> Never {
    if arguments.contains("--setup") {
        exit(runSetup(unisolated: unisolated))
    }
    // A killed wrapper must not leave a child holding a screen-capture grant.
    exitWhenParentDies()
    let control = DesktopControl(
        latch: ActionLatch(),
        group: IndicatorGroup(locks: FlockLocks())
    ) { event in
        writer.write(event)
    }
    let indicator = StatusIndicator(control: control)
    control.indicator = indicator
    // Creating either control may fail; the probe then reports it and TS offers
    // the read-only three (O4), and `arm` is refused besides (O13).
    control.start()
    let reader = Thread {
        runProtocolLoop(unisolated: unisolated, control: control)
        exit(0) // EOF: the lifetime rule, the daemon is gone
    }
    reader.name = "tentacle-desktop-stdin"
    reader.start()
    NSApplication.shared.setActivationPolicy(.accessory)
    NSApplication.shared.run()
    exit(0)
}

/// Read stdin line by line on a THREAD of its own; each op answers from its own
/// Task, so a slow capture never blocks a probe (the TS pending map handles
/// out-of-order ids).
func runProtocolLoop(unisolated: Bool, control: DesktopControl) {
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
            handle(line: line, unisolated: unisolated, control: control)
        }
    }
}

/// One line in, one reply out. An unparseable line or an unknown op is
/// `bad_request` for that id and the helper keeps serving: one bad frame must
/// never kill the daemon's child.
func handle(line: String, unisolated: Bool, control: DesktopControl) {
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
            writer.write(
                .ok(
                    id: request.id,
                    result: liveProbe(unisolated: unisolated, controls: control.facts).json
                )
            )
            return
        }
        Task.detached {
            do {
                let result = try await perform(
                    op,
                    request: request,
                    unisolated: unisolated,
                    control: control
                )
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

/// Every op's body. The read-only four are D1/D2 unchanged; the acting eight
/// (d3b) all pass the same front door — `actingToken` — so the token rule is
/// written once and cannot be skipped by one op.
func perform(
    _ op: HelperOp,
    request: HelperRequest,
    unisolated: Bool,
    control: DesktopControl
) async throws -> [String: Any] {
    switch op {
    case .probe:
        return liveProbe(unisolated: unisolated, controls: control.facts).json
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

    // ---- the acting ops (d3b) ------------------------------------------------
    case .arm:
        return try await armResult(request, unisolated: unisolated, control: control)
    case .disarm:
        guard let token = request.token else {
            throw HelperError(code: FailureCode.badRequest, message: "disarm needs a token")
        }
        // Idempotent: an unknown token is not an error (a respawned helper holds
        // none, and the store disarms anyway).
        control.disarm(token)
        return [:]
    case .streamStart:
        // LV1c: the window is the TOKEN's (a lease); the request carries none.
        let offer = try streamOffer(request)
        // LV4: our relay's UDP servers for the sidecar, bounded (absent = host only).
        let ice = try streamIce(request)
        let token = try actingToken(request, control: control).token
        let started = try await control.streams.startStream(
            token: token, offer: offer, ice: ice, quality: request.quality
        ) {
            _ = try requireUsableDesktop(unisolated: unisolated)
        }
        return ["answer": started.answer, "quality": started.quality]
    case .streamStop:
        // Idempotent, no live token needed (OD-C5): a stop after the lease ended answers {}.
        guard let token = request.token else {
            throw HelperError(code: FailureCode.badRequest, message: "stream_stop needs a token")
        }
        control.streams.stop(token: token, tombstone: true)
        return [:]
    case .input:
        return try await inputResult(request, unisolated: unisolated, control: control)
    case .focus:
        let (_, fact) = try actingWindow(request, control: control)
        _ = try requireUsableDesktop(unisolated: unisolated)
        return try focusResult(window: fact.id, expect: request.expect)
    case .close:
        let (_, fact) = try actingWindow(request, control: control)
        _ = try requireUsableDesktop(unisolated: unisolated)
        return try closeResult(window: fact.id)
    case .launch:
        guard let app = request.app, !app.isEmpty else {
            throw HelperError(code: FailureCode.badRequest, message: "launch needs an app")
        }
        try tokenOnly(request, control: control)
        _ = try requireUsableDesktop(unisolated: unisolated)
        return try await launchResult(app: app, args: request.args ?? [])
    case .clipboardRead:
        try tokenOnly(request, control: control)
        _ = try requireUsableDesktop(unisolated: unisolated)
        return await clipboardReadResult()
    case .clipboardWrite:
        guard let text = request.text else {
            throw HelperError(code: FailureCode.badRequest, message: "clipboard_write needs text")
        }
        try tokenOnly(request, control: control)
        _ = try requireUsableDesktop(unisolated: unisolated)
        return try await clipboardWriteResult(text: text)
    }
}

// MARK: - the acting ops' shared rules

/// The latch's answer for one op, or its refusal. Nothing is posted without it.
func actingToken(_ request: HelperRequest, control: DesktopControl) throws -> ArmedToken {
    guard let token = request.token else {
        throw HelperError(code: FailureCode.badRequest, message: "this op needs a token")
    }
    guard let armed = control.latch.lookup(token) else {
        throw HelperError(code: FailureCode.notArmed, message: "no token armed")
    }
    return armed
}

/// An op that is not scoped to a window (launch, clipboard): the token alone.
func tokenOnly(_ request: HelperRequest, control: DesktopControl) throws {
    _ = try actingToken(request, control: control)
}

/// A window-scoped op's front door: the token is live, it was armed for THIS
/// window, the window still exists and it has not moved since the caller's frame.
func actingWindow(
    _ request: HelperRequest,
    control: DesktopControl
) throws -> (ArmedToken, WindowFact) {
    let armed = try actingToken(request, control: control)
    guard let window = request.window else {
        throw HelperError(code: FailureCode.badRequest, message: "this op needs a window")
    }
    if let scoped = armed.window, scoped != window {
        throw HelperError(code: FailureCode.notArmed, message: "that token is for another window")
    }
    guard let fact = windowFact(window) else {
        throw HelperError(code: FailureCode.noSuchWindow, message: "window \(window) is gone")
    }
    if frameMoved(expect: request.expect, actual: fact.frame) {
        throw HelperError(
            code: FailureCode.moved,
            message: "the window moved or resized since its screenshot"
        )
    }
    return (armed, fact)
}

/// Input only goes to the window the person is looking at: focus leaving it is
/// one of the stop reasons (D3), and it clears every token on the way out.
func requireFocus(_ fact: WindowFact, control: DesktopControl) throws {
    let reached = CGWindowID(fact.id).map { window in
        keyboardReaches(
            window: window,
            frame: fact.frame,
            hostPid: fact.hostPid,
            focused: focusedWindowID(),
            frontPid: NSWorkspace.shared.frontmostApplication?.processIdentifier,
            hostFocusedFrame: focusedWindowFrame
        )
    }
    guard reached == true else {
        control.stopAll(reason: StopReason.focusLost)
        throw HelperError(code: FailureCode.stopped, message: "the window lost the focus")
    }
}

/// `covered`: EVERY point a mouse op touches — where it goes down, and for a
/// drag where it ends — must have the leased window frontmost. Any other window
/// refuses the op: a banner or a panel over the leased window, the Dock, the
/// indicator and its open menu (the hit test keeps every layer and the helper's
/// own windows), so a click can never land on one of them.
func requireUncovered(_ mouse: MouseAction, window: String) throws {
    let frames = windowFrames()
    for point in mouseReach(mouse) where windowAt(point, windows: frames) != window {
        throw HelperError(code: FailureCode.covered, message: "another window covers that spot")
    }
}

/// `arm`: TS decides, the helper refuses only what it cannot stop (O13) or a
/// second session (the one-session rule).
func armResult(
    _ request: HelperRequest,
    unisolated: Bool,
    control: DesktopControl
) async throws -> [String: Any] {
    _ = try requireUsableDesktop(unisolated: unisolated)
    guard
        let token = request.token,
        let kind = request.kind,
        kind == "lease" || kind == "once",
        let expiresInMs = request.expiresInMs,
        expiresInMs > 0
    else {
        throw HelperError(
            code: FailureCode.badRequest,
            message: "arm needs token, kind (lease|once) and expiresInMs"
        )
    }
    let candidate = ArmedToken(
        token: token,
        window: request.window,
        app: request.app ?? "",
        title: request.title ?? "",
        session: request.session ?? "",
        kind: kind,
        expiresAt: control.latch.now + Double(expiresInMs) / 1000
    )
    switch await armOutcome(candidate, control: control) {
    case let .refused(code, message):
        throw HelperError(code: code, message: message)
    case .armed:
        control.refresh()
        return ["token": token]
    }
}

/// `input`: the token, the window, the focus, then — only for a mouse op — the
/// hit test, then Secure Event Input / a password field, and only then post.
func inputResult(
    _ request: HelperRequest,
    unisolated: Bool,
    control: DesktopControl
) async throws -> [String: Any] {
    guard let payload = request.input else {
        throw HelperError(code: FailureCode.badRequest, message: "input needs an input body")
    }
    let (armed, fact) = try actingWindow(request, control: control)
    _ = try requireUsableDesktop(unisolated: unisolated)
    try requireFocus(fact, control: control)
    if case let .mouse(mouse) = payload {
        try requireUncovered(mouse, window: fact.id)
    }
    if payload.isTextual {
        let refusal = inputRefusal(
            secureInput: IsSecureEventInputEnabled(),
            // A service-owned panel: the focused field may be known to either
            // process, and either saying «password» refuses.
            passwordField: [fact.pid, fact.hostPid].compactMap { $0 }
                .contains(where: focusedFieldIsPassword)
        )
        if let refusal {
            throw HelperError(code: refusal.code, message: refusal.message)
        }
    }
    switch payload {
    case let .type(text):
        try postText(text, latch: control.latch, token: armed.token)
    case let .keys(chords):
        try postChords(chords, latch: control.latch, token: armed.token)
    case let .mouse(mouse):
        try postMouse(mouse, latch: control.latch, token: armed.token)
    }
    return ["window": fact.id, "app": fact.app]
}
