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

// What the build checks: the picture program this helper carries (`ShotProgram`).
if arguments.contains("--shot-program") {
    out(shotProgramHashes().joined(separator: " "))
    exit(shotProgramHashes().isEmpty ? 1 : 0)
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
                    result: liveProbe(unisolated: unisolated, controls: probeControls(control)).json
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
                writer.write(.refused(id: request.id, failure))
            } catch {
                writer.write(
                    .failure(id: request.id, code: FailureCode.internalError, message: "\(error)")
                )
            }
        }
    }
}

/// Every op's body. The read-only five are D1/D2 unchanged; the acting eight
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
        return liveProbe(unisolated: unisolated, controls: probeControls(control)).json
    case .presence:
        return control.presence(
            session: { sessionFacts(CGSessionCopyCurrentDictionary() as? [String: Any]) })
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
    case .page:
        guard let window = request.window else {
            throw HelperError(code: FailureCode.badRequest, message: "page needs window")
        }
        return try await pageResult(window: window, unisolated: unisolated)
    case .resolve:
        guard let app = request.app, !app.isEmpty else {
            throw HelperError(code: FailureCode.badRequest, message: "resolve needs an app")
        }
        return resolveResult(app: app)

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
        // feat/desktop-live-view-manual: NOT `actingToken` — a person's view
        // token (view latch) may stream but never act. `startStream` itself
        // accepts only a live `lease` (acting latch) or `view` (view latch).
        guard let token = request.token else {
            throw HelperError(code: FailureCode.badRequest, message: "this op needs a token")
        }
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
        // feat/desktop-whole-pc P1: from its start to its reply a step ACTS, and any
        // input of the person pauses it, whatever is in front or asked.
        control.beginActing()
        defer { control.judge.endActing() }
        return try await inputResult(request, unisolated: unisolated, control: control)
    case .asking:
        return try askingResult(request, control: control)
    case .pauseShow:
        guard let pause = request.pause, !pause.isEmpty, let ms = request.endsInMs, ms > 0 else {
            throw HelperError(code: FailureCode.badRequest, message: "pause_show needs pause and endsInMs")
        }
        control.showPause(
            ShownPause(
                id: pause, app: request.app ?? "", input: request.inputWord ?? "",
                until: control.latch.now + Double(ms) / 1000
            )
        )
        return [:]
    case .pauseClear:
        guard let pause = request.pause else {
            throw HelperError(code: FailureCode.badRequest, message: "pause_clear needs pause")
        }
        control.clearPause(pause)
        return [:]
    case .focus:
        let (armed, fact) = try actingWindow(request, control: control, offScreen: true)
        _ = try requireUsableDesktop(unisolated: unisolated)
        return try await focusResult(fact) { try requireStillArmed(armed, control: control) }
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

/// `asking` (feat/desktop-whole-pc P1): a question opened or closed. A deadline is
/// required, so a close that never comes cannot keep inputs uncounted.
func askingResult(_ request: HelperRequest, control: DesktopControl) throws -> [String: Any] {
    guard let question = request.question, !question.isEmpty, let open = request.open else {
        throw HelperError(code: FailureCode.badRequest, message: "asking needs question and open")
    }
    let ms = request.expiresInMs ?? 0
    if open, ms <= 0 {
        throw HelperError(code: FailureCode.badRequest, message: "an open question needs expiresInMs")
    }
    control.judge.asking(question, open: open, expiresIn: Double(ms) / 1000, now: control.latch.now)
    return [:]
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
/// It must be on a screen now, but for `focus` (`offScreen`), which brings it there.
func actingWindow(
    _ request: HelperRequest,
    control: DesktopControl,
    offScreen: Bool = false
) throws -> (ArmedToken, WindowFact) {
    let armed = try actingToken(request, control: control)
    guard let window = request.window else {
        throw HelperError(code: FailureCode.badRequest, message: "this op needs a window")
    }
    if let scoped = armed.window, scoped != window {
        throw HelperError(code: FailureCode.notArmed, message: "that token is for another window")
    }
    guard let fact = windowFact(window, offScreen: offScreen) else {
        if windowFact(window, offScreen: true) != nil {
            throw HelperError(code: FailureCode.notFocused, message: "window \(window) is \(NOT_ON_SCREEN)")
        }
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

/// Does the keyboard reach this window right now?
func keyboardReachesNow(_ fact: WindowFact) -> Bool {
    let reached = CGWindowID(fact.id).map { window in
        keyboardReaches(
            window: window,
            frame: fact.frame,
            hostPid: fact.hostPid,
            focused: focusedWindowID(),
            frontPid: NSWorkspace.shared.frontmostApplication?.processIdentifier,
            ownerPid: fact.pid,
            hostFocusedFrame: focusedWindowFrame,
            sheetFocused: { focusedSheetBelongs($0, to: fact) }
        )
    }
    return reached == true
}

/// fix/desktop-background-windows D1: a window that is not in front is brought
/// there by the helper itself (the token was armed for it — the person's OK
/// already reaches it). It is NEVER a stop: focus plays no part in the person's
/// stop, which is the event tap's alone. `true`: it had to raise it.
func ensureFocus(_ fact: WindowFact) async throws -> Bool {
    let outcome = try await focusOutcome(
        reached: { keyboardReachesNow(fact) },
        raise: { try raiseWindow(fact) },
        pause: { try? await Task.sleep(nanoseconds: FOCUS_POLL_NANOS) }
    )
    switch outcome {
    case .already:
        return false
    case .raised:
        return true
    case .notFocused:
        throw HelperError(
            code: FailureCode.notFocused,
            message: "could not bring the window to the front"
        )
    }
}

/// The token must still be armed right before a background action: a person's
/// key or click since the request began cleared it.
func requireStillArmed(_ armed: ArmedToken, control: DesktopControl) throws {
    guard control.latch.lookup(armed.token) != nil else {
        throw HelperError(code: FailureCode.stopped, message: "stopped before the action")
    }
}

/// `covered`: EVERY point a mouse op touches — where it goes down, and for a
/// drag where it ends — must be one where the leased window, or a sheet of it,
/// receives the click.
/// Any other receiver refuses the op: a banner or a panel over the leased window,
/// the Dock, the indicator's open menu. A see-through system window above it does
/// not (`clickReceiver`).
func requireUncovered(_ mouse: MouseAction, fact: WindowFact, aimsAtNode: Bool) async throws {
    let points = mouseReach(mouse)
    // Only AppKit's hit test needs the main thread; an AX read may block.
    let receivers = await MainActor.run { points.map { clickReceiver($0) } }
    let clear = uncovered(
        points,
        window: fact.id,
        receiver: { point in points.firstIndex(of: point).flatMap { receivers[$0] } },
        sheet: { sheetReceivesNow($0, receiver: $1, leased: fact) }
    )
    guard clear else {
        throw HelperError(
            code: FailureCode.covered,
            message: coveredMessage(
                point: CGPoint(x: mouse.x, y: mouse.y),
                window: fact.frame,
                aimsAtNode: aimsAtNode
            )
        )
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
        kind == "lease" || kind == "once" || kind == "view",
        let expiresInMs = request.expiresInMs,
        expiresInMs > 0
    else {
        throw HelperError(
            code: FailureCode.badRequest,
            message: "arm needs token, kind (lease|once|view) and expiresInMs"
        )
    }
    var candidate = ArmedToken(
        token: token,
        window: request.window,
        app: request.app ?? "",
        title: request.title ?? "",
        session: request.session ?? "",
        kind: kind,
        expiresAt: control.latch.now + Double(expiresInMs) / 1000
    )
    // feat/desktop-whole-pc P1: the app it acts on, for `touchVerdict`'s «in front».
    if let window = request.window, !candidate.isView {
        candidate.ownerPid = windowFact(window, offScreen: true).map { $0.hostPid ?? $0.pid }
    }
    // feat/desktop-live-view-manual: a person's view goes to the VIEW latch
    // only (no group lock, hotkey required), never to `control.latch`.
    let outcome = candidate.isView
        ? await control.armView(candidate)
        : await armOutcome(candidate, control: control)
    switch outcome {
    case let .refused(code, message):
        throw HelperError(code: code, message: message)
    case .armed:
        control.followKeptPicture(candidate)
        control.refresh()
        return ["token": token]
    }
}

/// `input`: the token, the window; then a node's BACKGROUND path when the
/// request names one (D2: a click is `AXPress`, a fill sets `AXValue` — no
/// pointer, no focus change); else the focus (brought there by the helper,
/// never a stop — D1), then — only for a mouse op — the hit test, then Secure
/// Event Input / a password field, and only then post.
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
    if request.inputNodeMalformed {
        throw HelperError(code: FailureCode.badRequest, message: "input.node is not a whole node reference")
    }
    // The node a front-path mouse op aims at: its point must land on it.
    var frontNode: AXUIElement?
    if let ref = request.inputNode {
        // feat/desktop-target-recheck D3: every node-addressed input re-reads
        // its node first, before anything is raised or posted.
        let element = try nodeElement(fact, ref: ref)
        frontNode = element
        switch payload {
        case let .type(text):
            // OD2: a fill SETS the value; no fallback to typing.
            if IsSecureEventInputEnabled() {
                throw HelperError(
                    code: FailureCode.secureInput,
                    message: "secure keyboard entry is on"
                )
            }
            if isPasswordElement(element) {
                throw HelperError(code: FailureCode.passwordField, message: "a password field")
            }
            if namesAnItem(actions: actionNames(element)) {
                throw HelperError(code: FailureCode.notSettable, message: ITEM_NAME_NOT_A_FIELD)
            }
            // Setting a value presses nothing, so a named button is a mistake.
            try requireChoice(nil, named: request.inputChoice)
            try requireStillArmed(armed, control: control)
            guard setElementValue(element, text) else {
                throw HelperError(
                    code: FailureCode.notSettable,
                    message: "that field takes no value through accessibility"
                )
            }
            return ["window": fact.id, "app": fact.app, "path": "background"]
        case let .mouse(mouse) where mouse.action == "click":
            let background = pressesInBackground(
                role: stringAttribute(element, kAXRoleAttribute) ?? "",
                offersPress: actionNames(element).contains(kAXPressAction),
                ancestorRoles: { ancestorRoles(element) }
            )
            try requireStillArmed(armed, control: control)
            if background, try pressNode(
                element,
                mouse,
                fact: fact,
                named: request.inputChoice,
                stillArmed: { try requireStillArmed(armed, control: control) },
                press: { pressElement(element) }
            ) {
                return ["window": fact.id, "app": fact.app, "path": "background"]
            }
        // No press, or an item a click must select: the front path clicks the node's centre (`x`,`y`).
        default:
            break
        }
    }
    let raised = try await ensureFocus(fact)
    if case let .mouse(mouse) = payload {
        try await requireUncovered(mouse, fact: fact, aimsAtNode: frontNode != nil)
        // `covered` passes for another control of the SAME window, e.g. a list
        // row scrolled under the toolbar: the click must land on the node.
        if let node = frontNode, !pointReachesElement(CGPoint(x: mouse.x, y: mouse.y), node) {
            let point = CGPoint(x: mouse.x, y: mouse.y)
            let receiver = await MainActor.run { clickReceiver(point) }
            throw HelperError(
                code: FailureCode.covered,
                message: unreachedNodeMessage(receiver: receiver, window: fact.id)
            )
        }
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
    var posts = [payload]
    if case let .type(text) = payload, text.last?.isNewline == true {
        posts = typedPayloads(text, inNameField: currentFocus().fieldWindow != nil)
    }
    var leftOut = 0
    var done = 0
    let pressesReturn = payloadsPressReturn(posts)
    for post in posts {
        do {
            let typed = try postInput(
                post, fact: fact, named: request.inputChoice, latch: control.latch, token: armed.token
            )
            leftOut += typed?.leftOut ?? 0
            done += typed?.typed ?? 0
        } catch var error as HelperError {
            // A Stop between the name and its Return: the name is in, the
            // Return is not. Without the count the answer is «not done» with
            // the whole name typed.
            if error.typed == nil, error.code == FailureCode.stopped, pressesReturn {
                error.typed = done
                error.returnLeft = true
            }
            throw error
        }
    }
    // `path` only when it says something: the helper raised the window first.
    // Already in front → no path (nothing to tell the model).
    var reply: [String: Any] = ["window": fact.id, "app": fact.app]
    if raised { reply["path"] = "front" }
    // The control characters at the start of the text were not typed (no event may begin
    // with one): the caller says so. Absent when none were.
    if leftOut > 0 { reply["leftOut"] = leftOut }
    // A last newline in a name field was pressed as Return: the caller must not
    // say that typing never presses it.
    if pressesReturn { reply["pressedReturn"] = true }
    return reply
}
