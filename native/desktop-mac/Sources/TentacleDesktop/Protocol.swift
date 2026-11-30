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
let HELPER_PROTOCOL_VERSION = 1

/// The ops this helper answers. `list_windows` (the ASK) is a TS-side op.
enum HelperOp: String, CaseIterable {
    case probe
    case windows
    case shot
    case tree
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
            maxNodes: (object["maxNodes"] as? NSNumber)?.intValue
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
}

/// One reply as ONE line, keys sorted (a test compares the bytes).
func encodeReply(_ reply: Reply) throws -> String {
    let object: [String: Any]
    switch reply {
    case let .ok(id, result):
        object = ["id": id, "ok": true, "result": result]
    case let .failure(id, code, message):
        object = ["id": id, "ok": false, "error": ["code": code, "message": message]]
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
}
