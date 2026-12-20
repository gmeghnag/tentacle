import Foundation

/// The wire (docs/feat/desktop-control-d1.md A, frozen by D1): JSON lines over
/// stdio, one request and one reply per line, `id` mandatory. This file is the
/// whole contract on the helper's side — pure, no OS call, no I/O — so the
/// Swift tests can pin the shapes the TS schemas parse
/// (`packages/tools/src/desktop-wire.ts`).
///
/// Requests are decoded LENIENTLY (an unknown member is ignored: the TS side is
/// the one that owns strip-vs-strict), replies are encoded with sorted keys so
/// a test can compare bytes.

/// What the TS side speaks (`DESKTOP_HELPER_PROTOCOL`). A different number is a
/// clean `version_mismatch` refusal on their side, never negotiated here.
///
/// 2 since d3b (O11): the acting wire landed on BOTH ends in one change — the
/// ops below, the unsolicited EVENT lines and `probe.controls`.
///
/// 4 since fix/desktop-sheet-dialog: an input that presses a dialog's button it
/// did not name is refused `dialog_choice`.
///
/// 5 since fix/desktop-app-identity: every window, shot, tree and launch target
/// says what the app is in a way no system language changes (`identity`).
///
/// 6 since feat/never-capture-origins: every helper answers `page` (which page a
/// browser window shows), so a daemon needs no flag to know it.
let HELPER_PROTOCOL_VERSION = 6

/// The ops this helper answers. `list_windows` (the ASK) is a TS-side op.
///
/// The first six are read-only (a link may retry them); every op after them
/// POSTS something at the OS and carries an armed `token` (D3 O3): the latch
/// refuses one it never armed (`not_armed`).
enum HelperOp: String, CaseIterable {
    case probe
    case windows
    case shot
    case tree
    /// feat/desktop-whole-pc D4 (read-only): is someone at this Mac?
    case presence
    /// feat/never-capture-origins OD6: which page a window shows. Read-only:
    /// it POSTS nothing, so a link may retry it and it needs no token.
    case page
    /// fix/desktop-app-identity: which app a `launch` of `app` would start. Reads
    /// the disk, starts nothing, needs no token.
    case resolve
    case arm
    case disarm
    case input
    case focus
    case launch
    case close
    case clipboardRead = "clipboard_read"
    case clipboardWrite = "clipboard_write"
    /// LV1c (docs/feat/live-lv1c.md): live video of the LEASE token's window.
    /// `stream_stop` is idempotent and needs no live token (OD-C5).
    case streamStart = "stream_start"
    case streamStop = "stream_stop"
    /// feat/desktop-whole-pc P1: one of the model's questions opened or closed in a
    /// terminal (`question`, `open`, `expiresInMs`). Needs no token: it only makes an
    /// input count LESS while nothing acts (`touchVerdict`).
    case asking
    /// feat/desktop-person-pause D5, built in P1: TS paused; show Resume and Stop.
    case pauseShow = "pause_show"
    case pauseClear = "pause_clear"

    /// feat/desktop-whole-pc P1: from its start to its reply a step ACTS, and any input of
    /// the person pauses it, whatever is in front or asked. A `focus` too: while it waits for
    /// its window, another app is the one in front.
    var acts: Bool { self == .input || self == .focus }
}

/// The longest SDP offer a `stream_start` may carry (bytes; the TS cap is 16 KiB).
let STREAM_OFFER_MAX_BYTES = 16_384

/// A `stream_start`'s offer, or `bad_request` (no token, empty, over the cap).
func streamOffer(_ request: HelperRequest) throws -> String {
    guard request.token != nil, let offer = request.offer, !offer.isEmpty else {
        throw HelperError(code: FailureCode.badRequest, message: "stream_start needs token and offer")
    }
    guard offer.utf8.count <= STREAM_OFFER_MAX_BYTES else {
        throw HelperError(code: FailureCode.badRequest, message: "offer too large")
    }
    return offer
}

/// One ICE server a `stream_start` forwards to the sidecar (docs/feat/live-lv4.md).
struct IceServer: Equatable {
    let urls: [String]
    let username: String?
    let credential: String?

    /// The ctrl frame's JSON value.
    var frameValue: [String: Any] {
        var value: [String: Any] = ["urls": urls]
        if let username { value["username"] = username }
        if let credential { value["credential"] = credential }
        return value
    }
}

/// At most this many servers, and URLs per server; strings at most `STREAM_ICE_STRING_MAX` bytes.
let STREAM_ICE_MAX = 4
let STREAM_ICE_STRING_MAX = 512

/// The `ice` member as decoded: absent → nil; anything not an array of
/// `{urls: [String], username?, credential?}` → one server with no URLs (refused).
func iceServers(_ raw: Any?) -> [IceServer]? {
    guard let raw else { return nil }
    let invalid = [IceServer(urls: [], username: nil, credential: nil)]
    guard let list = raw as? [Any] else { return invalid }
    var out: [IceServer] = []
    for entry in list {
        guard let object = entry as? [String: Any], let urls = object["urls"] as? [String] else {
            return invalid
        }
        out.append(IceServer(
            urls: urls,
            username: object["username"] as? String,
            credential: object["credential"] as? String
        ))
    }
    return out
}

/// A `stream_start`'s ICE servers, bounded, or `bad_request`. Absent = `[]`.
func streamIce(_ request: HelperRequest) throws -> [IceServer] {
    guard let ice = request.ice else { return [] }
    let bad = HelperError(code: FailureCode.badRequest, message: "stream_start ice is malformed")
    guard ice.count <= STREAM_ICE_MAX else { throw bad }
    for server in ice {
        guard !server.urls.isEmpty, server.urls.count <= STREAM_ICE_MAX else { throw bad }
        let strings = server.urls + [server.username, server.credential].compactMap { $0 }
        guard strings.allSatisfy({ $0.utf8.count <= STREAM_ICE_STRING_MAX }) else { throw bad }
    }
    return ice
}

/// One decoded request line. Unknown members are dropped, a missing one is `nil`.
struct HelperRequest: Equatable {
    let id: Int
    /// Kept as a string, not a `HelperOp`: an unknown op must be answered
    /// `bad_request` for its id, which needs the raw value.
    let op: String
    var protocolNumber: Int?
    var window: String?
    var maxEdge: Int?
    var maxNodes: Int?
    // ---- d3b: the acting ops' fields (absent on the four read-only ones) ----
    var token: String?
    var app: String?
    var title: String?
    var session: String?
    var kind: String?
    var expiresInMs: Int?
    /// The frame the caller's coordinates came from: a mismatch is `moved`.
    var expect: CGRect?
    /// What an `input` posts (decoded once, here, so `perform` holds no JSON).
    var input: InputPayload?
    /// fix/desktop-background-windows D2: the tree node an `input` names (a
    /// background click or fill), decoded from `input.node`.
    var inputNode: NodeRef?
    /// feat/desktop-target-recheck D3: `input.node` was sent but is not a whole
    /// reference: refused `bad_request`, never a silent front path.
    var inputNodeMalformed = false
    /// fix/desktop-sheet-dialog D3: the dialog button(s) this input may press
    /// (`input.choice.presses`). Absent or malformed: none.
    var inputChoice: DialogChoice?
    var args: [String]?
    var text: String?
    /// LV1c: a `stream_start`'s SDP offer.
    var offer: String?
    /// LV4: our relay's TURN grant for the sidecar (absent = host only). A
    /// malformed member decodes to a server with no URLs, refused by `streamIce`.
    var ice: [IceServer]?
    /// live-video-hd: a `stream_start`'s named profile; anything but `"hd"` is auto.
    var quality: String?
    /// `pause_show` / `pause_clear`: the pause's id; `asking`: the question's id.
    var pause: String?
    var question: String?
    var open: Bool?
    var endsInMs: Int?
    /// `pause_show`: the person's input as TS names it (`key`, `click`, …).
    var inputWord: String?

    var known: HelperOp? { HelperOp(rawValue: op) }
}

/// A decoded line: a request, or garbage (answered `bad_request` with id 0 —
/// the real helper never dies of one bad frame).
enum DecodedLine: Equatable {
    case request(HelperRequest)
    case unparseable
}

func decodeRequest(_ line: String) -> DecodedLine {
    guard let data = line.data(using: .utf8),
          let raw = try? JSONSerialization.jsonObject(with: data),
          let object = raw as? [String: Any]
    else { return .unparseable }
    // An id is what a reply is addressed to; without it there is nothing to
    // answer, so the caller uses id 0.
    guard let id = object["id"] as? NSNumber, id.intValue >= 0, isIntegral(id) else {
        return .unparseable
    }
    let op = object["op"] as? String ?? ""
    return .request(
        HelperRequest(
            id: id.intValue,
            op: op,
            protocolNumber: (object["protocol"] as? NSNumber)?.intValue,
            window: object["window"] as? String,
            maxEdge: (object["maxEdge"] as? NSNumber)?.intValue,
            maxNodes: (object["maxNodes"] as? NSNumber)?.intValue,
            token: object["token"] as? String,
            app: object["app"] as? String,
            title: object["title"] as? String,
            session: object["session"] as? String,
            kind: object["kind"] as? String,
            expiresInMs: (object["expiresInMs"] as? NSNumber)?.intValue,
            expect: rectFromBounds(object["expect"] as? [String: Any]),
            input: inputPayload(object["input"] as? [String: Any]),
            inputNode: nodeRef((object["input"] as? [String: Any])?["node"] as? [String: Any]),
            inputNodeMalformed: ((object["input"] as? [String: Any])?["node"] != nil)
                && nodeRef((object["input"] as? [String: Any])?["node"] as? [String: Any]) == nil,
            inputChoice: namedChoice(
                (object["input"] as? [String: Any])?["choice"] as? [String: Any]
            ),
            args: object["args"] as? [String],
            text: object["text"] as? String,
            offer: object["offer"] as? String,
            ice: iceServers(object["ice"]),
            quality: object["quality"] as? String,
            pause: object["pause"] as? String,
            question: object["question"] as? String,
            open: object["open"] as? Bool,
            endsInMs: (object["endsInMs"] as? NSNumber)?.intValue,
            inputWord: object["input"] as? String
        )
    )
}

/// `1` and `1.0` are both an `Int` to the TS side; `1.5` is not.
private func isIntegral(_ number: NSNumber) -> Bool {
    number.doubleValue == number.doubleValue.rounded()
}

/// A reply. `result` is a JSON object built by the op that answered.
enum Reply {
    case ok(id: Int, result: [String: Any])
    case failure(id: Int, code: String, message: String)
    /// An op's own refusal, with everything it carries.
    case refused(id: Int, HelperError)
}

/// One reply as ONE line, keys sorted (a test compares the bytes).
func encodeReply(_ reply: Reply) throws -> String {
    let object: [String: Any]
    switch reply {
    case let .ok(id, result):
        object = ["id": id, "ok": true, "result": result]
    case let .failure(id, code, message):
        object = ["id": id, "ok": false, "error": ["code": code, "message": message]]
    case let .refused(id, error):
        var body: [String: Any] = ["code": error.code, "message": error.message]
        if let found = error.choice {
            var choice = found.json
            if let done = error.done { choice["done"] = done }
            body["choice"] = choice
        }
        // A text cut short: how many of its UTF-16 units are done.
        if let typed = error.typed { body["typed"] = typed }
        // A name's Return did not follow the name.
        if error.returnLeft == true { body["returnLeft"] = true }
        object = ["id": id, "ok": false, "error": body]
    }
    let data = try JSONSerialization.data(withJSONObject: object, options: [.sortedKeys])
    return String(decoding: data, as: UTF8.self)
}

/// One accessibility node as the wire takes it. A password field NEVER encodes
/// its `value` — the AX walk already withholds it, and this is the second,
/// independent net (the TS side drops it too: D1 defence in depth).
struct NodeFact: Equatable {
    var i: Int
    var depth: Int = 0
    var role: String = ""
    var name: String = ""
    var value: String?
    var bounds: [String: Double]?
    var enabled: Bool = true
    var focused: Bool = false
    var password: Bool = false

    var json: [String: Any] {
        var object: [String: Any] = [
            "i": i,
            "depth": depth,
            "role": role,
            "name": name,
            "enabled": enabled,
            "focused": focused,
        ]
        if !password, let value {
            object["value"] = value
        }
        if password {
            object["password"] = true
        }
        if let bounds {
            object["bounds"] = bounds
        }
        return object
    }
}

/// The failure codes the TS side knows (a new one must be added there too).
enum FailureCode {
    static let noSuchWindow = "no_such_window"
    static let badRequest = "bad_request"
    static let internalError = "internal"
    static let noPermission = "no_permission"
    static let locked = "locked"
    static let noDesktop = "no_desktop"
    static let secureDesktop = "secure_desktop"
    // d3b: the latch (D3 O3), the re-checks before anything is posted, and the
    // one-session rule.
    static let notArmed = "not_armed"
    static let stopped = "stopped"
    static let moved = "moved"
    /// feat/desktop-target-recheck D4: the node an input names is no longer the
    /// one its tree showed (the message lists WHICH fields, never their text).
    static let targetChanged = "target_changed"
    static let covered = "covered"
    static let secureInput = "secure_input"
    static let passwordField = "password_field"
    static let busy = "busy"
    /// LV1c: this helper cannot stream (no media sidecar beside it).
    static let unsupported = "unsupported"
    /// fix/desktop-background-windows D1: the window could not be brought to the
    /// front for an op that needs it (never a stop).
    static let notFocused = "not_focused"
    /// D2: a fill by node whose field takes no value through accessibility.
    static let notSettable = "not_settable"
    /// fix/desktop-sheet-dialog D3: the input would press a dialog's button that
    /// the request did not name. Nothing (more) was done.
    static let dialogChoice = "dialog_choice"
}

// MARK: - unsolicited events (D3)

/// One line out that is NOT a reply: it carries no `id`, so the TS side can
/// tell the two apart by shape alone (`parseDesktopEvent` then
/// `parseDesktopReply`).
struct DesktopEvent: Equatable {
    /// `stopped` (the token is gone) or `extend` (a person pressed +10 min).
    static let stopped = "stopped"
    /// feat/desktop-whole-pc: a `stopped` about no one token — the kill switch.
    static let everything = "*"
    static let extend = "extend"
    /// feat/desktop-whole-pc D7: the `presence` facts may have changed, read them
    /// again (token `*`). Only to a TS that asked for them: an older one ends the
    /// helper over an event it does not know.
    static let presence = "presence"
    /// LV1c: the live view of the token's window changed (`state` below). Sent
    /// only to a TS that started a stream on that token.
    static let stream = "stream"
    /// feat/desktop-whole-pc P1: a person answered the pause on this Mac (token = the
    /// pause id, reason `resume` | `stop`). Only to a TS that sent `pause_show`.
    static let pauseAnswer = "pause_answer"

    var event: String
    var token: String
    var reason: String?
    /// `stream` only: `visible` | `hidden` | `stopped`.
    var state: String?
    /// `stream` + state `format` only: what the encoder ACTUALLY runs (the
    /// profile after any step-down, and the encoded size).
    var quality: String?
    var width: Int?
    var height: Int?
    /// `stream` + state `stopped` + reason `failed` only: what failed, a fixed
    /// token for the daemon's log (docs/fix/live-video-diagnostics.md). A member
    /// and not a new `reason`/`state` value: an older TS strips it.
    var detail: String?
    /// `stopped{user-input}` only: which input (`key`, `click`, `scroll`, `gesture`).
    var input: String?

    var json: [String: Any] {
        var object: [String: Any] = ["event": event, "token": token]
        if let reason { object["reason"] = reason }
        if let input { object["input"] = input }
        if let detail { object["detail"] = detail }
        if let state { object["state"] = state }
        if let quality { object["quality"] = quality }
        if let width { object["width"] = width }
        if let height { object["height"] = height }
        return object
    }
}

/// A `stream` event's state and reason tokens (fixed: never free text).
enum StreamEventState {
    static let visible = "visible"
    static let hidden = "hidden"
    static let stopped = "stopped"
    /// live-video-hd: the encoder's real profile + size (no visibility change).
    static let format = "format"
}

enum StreamEventReason {
    static let windowHidden = "window-hidden"
    static let screenLocked = "screen-locked"
    static let failed = "failed"
    static let leaseEnded = "lease-ended"
    static let stopped = "stopped"
}

/// One event as ONE line, keys sorted like a reply (a test compares the bytes).
func encodeEvent(_ event: DesktopEvent) throws -> String {
    let data = try JSONSerialization.data(withJSONObject: event.json, options: [.sortedKeys])
    return String(decoding: data, as: UTF8.self)
}

/// The ONE serial writer: every reply line goes through it, so two requests in
/// flight can answer out of order but never inside each other's line.
final class LineWriter: @unchecked Sendable {
    private let lock = NSLock()
    private let handle: FileHandle

    init(handle: FileHandle = FileHandle.standardOutput) {
        self.handle = handle
    }

    func write(_ line: String) {
        let data = Data((line + "\n").utf8)
        lock.lock()
        defer { lock.unlock() }
        handle.write(data)
    }

    func write(_ reply: Reply) {
        guard let line = try? encodeReply(reply) else { return }
        write(line)
    }

    /// An unsolicited event. Same lock as a reply: two lines never interleave.
    func write(_ event: DesktopEvent) {
        guard let line = try? encodeEvent(event) else { return }
        write(line)
    }
}
