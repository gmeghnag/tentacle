import Foundation

/// The helper's wire protocol, v1 (docs/feat/voice-dictation.md §3): ONE JSON
/// object per line over stdin/stdout. This file is the encoding/decoding half and
/// nothing else, so it is testable without a microphone or a model.
///
/// The TUI (`packages/tui/src/voice-protocol.ts`) is the other end of exactly
/// these shapes. A line over 64 KiB is a protocol error, never an unbounded read.

public let VOICE_PROTOCOL_VERSION = 4
public let MAX_LINE_BYTES = 64 * 1024

/// A command from the TUI.
public enum Command: Equatable {
    case start(id: Int, lang: Language)
    case turn(id: Int)
    case stop(id: Int)
    case cancel(id: Int)
    /// v2 (docs/feat/voice-mac-engine.md, a strict superset of v1): open the mic
    /// for a whole conversation (`mode:"continuous"`).
    /// v4: in `lang`, mandatory — a `listen` that does not say its language is a
    /// bad request, never the Mac's own language by default.
    case listen(id: Int, lang: Language)
    case unlisten(id: Int)
    /// v2: say `text` in `lang` (`it`|`en`); `seq` is the TUI's, echoed back.
    case speak(seq: Int, text: String, lang: Language)
    /// v2: stop speaking now and drop everything queued.
    case hush
    /// v3: the requested duplex (`auto` follows the route, `half` = barge-in off).
    case duplex(mode: DuplexMode)
}

public enum Language: String, Equatable, CaseIterable {
    case auto
    case it
    case en
}

/// What a command that opens the microphone asks for: a dictation (`start`) or a
/// conversation (`listen`), in the language THAT command carries.
public struct TakeRequest: Equatable {
    public let id: Int
    public let language: Language
    /// `listen`: `stop` cuts one utterance and the mic stays open until `unlisten`.
    public let continuous: Bool
}

extension Command {
    public var take: TakeRequest? {
        switch self {
        case let .start(id, lang): return TakeRequest(id: id, language: lang, continuous: false)
        case let .listen(id, lang): return TakeRequest(id: id, language: lang, continuous: true)
        default: return nil
        }
    }
}

/// A message to the TUI. Encoded by `encode`, one line each.
public enum Message: Equatable {
    case ready(engine: String, device: String)
    case listening(id: Int, device: String, duplex: String? = nil)
    case vad(id: Int, ms: Int, p: Double)
    case level(id: Int, dbfs: Double)
    case turnp(id: Int, p: Double)
    case partial(id: Int, text: String)
    case final(id: Int, text: String, lang: String, audioMs: Int, sttMs: Int)
    case error(id: Int?, code: ErrorCode, message: String)
    /// v2: the first speech window of a take.
    case utter(id: Int)
    case speaking(seq: Int)
    case spoken(seq: Int)
    /// v2: the user spoke over the assistant; the speaker was hushed FIRST.
    case bargein(seq: Int, ms: Int)
    /// v2: the audio route changed (or voice processing could not start).
    case route(reason: String, vp: Bool, output: String, duplex: String? = nil)
}

/// The error codes the TUI knows how to turn into an actionable notice.
public enum ErrorCode: String, Equatable {
    case micDenied = "mic_denied"
    case noInput = "no_input"
    case modelsMissing = "models_missing"
    case modelLoadFailed = "model_load_failed"
    case sttFailed = "stt_failed"
    case routeLost = "route_lost"
    case badRequest = "bad_request"
    case ttsFailed = "tts_failed"
    case voiceMissing = "voice_missing"
}

public enum ProtocolError: Error, Equatable {
    /// The line is over `MAX_LINE_BYTES`.
    case lineTooLong
    /// The line is not a JSON object, or not a command this version knows.
    case badRequest(String)
}

/// Decode one line the TUI sent. Total: anything unreadable is a `ProtocolError`.
public func decodeCommand(_ line: String) -> Result<Command, ProtocolError> {
    let trimmed = line.trimmingCharacters(in: .whitespacesAndNewlines)
    if trimmed.isEmpty { return .failure(.badRequest("empty line")) }
    if trimmed.utf8.count > MAX_LINE_BYTES { return .failure(.lineTooLong) }
    guard let data = trimmed.data(using: .utf8) else {
        return .failure(.badRequest("line is not UTF-8"))
    }
    guard let raw = try? JSONSerialization.jsonObject(with: data) else {
        return .failure(.badRequest("line is not JSON"))
    }
    guard let object = raw as? [String: Any] else {
        return .failure(.badRequest("line is not a JSON object"))
    }
    let tag = object["t"] as? String
    // The two commands without an `id`: `speak` is keyed by its `seq`, `hush` is global.
    if tag == "hush" { return .success(.hush) }
    if tag == "duplex" {
        guard let name = object["mode"] as? String, name == "auto" || name == "half",
              let mode = DuplexMode(rawValue: name)
        else {
            return .failure(.badRequest("duplex without a mode (auto|half)"))
        }
        return .success(.duplex(mode: mode))
    }
    if tag == "speak" {
        guard let seq = object["seq"] as? Int else {
            return .failure(.badRequest("speak without a seq"))
        }
        guard let text = object["text"] as? String else {
            return .failure(.badRequest("speak without text"))
        }
        guard let name = object["lang"] as? String, let lang = Language(rawValue: name),
              lang != .auto
        else {
            return .failure(.badRequest("speak without a language (it|en)"))
        }
        return .success(.speak(seq: seq, text: text, lang: lang))
    }
    guard let id = object["id"] as? Int else {
        return .failure(.badRequest("command without an id"))
    }
    switch tag {
    case "start":
        guard let name = object["lang"] as? String, let lang = Language(rawValue: name) else {
            return .failure(.badRequest("start without a language"))
        }
        return .success(.start(id: id, lang: lang))
    case "turn":
        return .success(.turn(id: id))
    case "stop":
        return .success(.stop(id: id))
    case "cancel":
        return .success(.cancel(id: id))
    case "listen":
        guard object["mode"] as? String == "continuous" else {
            return .failure(.badRequest("listen without mode continuous"))
        }
        guard let name = object["lang"] as? String, let lang = Language(rawValue: name) else {
            return .failure(.badRequest("listen without a language"))
        }
        return .success(.listen(id: id, lang: lang))
    case "unlisten":
        return .success(.unlisten(id: id))
    case let other:
        return .failure(.badRequest("unknown command \(other ?? "nil")"))
    }
}

/// Encode one message as ONE wire line, newline included.
///
/// Built by hand rather than with `JSONSerialization` so key order is stable (a
/// `trace` replay is diffable) and a transcript's newlines are escaped here, not
/// by luck: a transcript may contain anything at all.
public func encode(_ message: Message) -> String {
    var fields: [(String, String)] = []
    func str(_ key: String, _ value: String) {
        fields.append((key, "\"\(key)\":\(quote(value))"))
    }
    func num(_ key: String, _ value: Int) {
        fields.append((key, "\"\(key)\":\(value)"))
    }
    func dbl(_ key: String, _ value: Double) {
        // 4 decimals: enough for a probability, short enough to read in a log.
        fields.append((key, "\"\(key)\":\(String(format: "%.4f", value))"))
    }
    switch message {
    case let .ready(engine, device):
        fields.append(("t", "\"t\":\"ready\""))
        num("v", VOICE_PROTOCOL_VERSION)
        str("engine", engine)
        str("device", device)
    case let .listening(id, device, duplex):
        fields.append(("t", "\"t\":\"listening\""))
        num("id", id)
        str("device", device)
        if let duplex { str("duplex", duplex) }
    case let .vad(id, ms, p):
        fields.append(("t", "\"t\":\"vad\""))
        num("id", id)
        num("ms", ms)
        dbl("p", p)
    case let .level(id, dbfs):
        fields.append(("t", "\"t\":\"level\""))
        num("id", id)
        dbl("dbfs", dbfs)
    case let .turnp(id, p):
        fields.append(("t", "\"t\":\"turnp\""))
        num("id", id)
        dbl("p", p)
    case let .partial(id, text):
        fields.append(("t", "\"t\":\"partial\""))
        num("id", id)
        str("text", text)
    case let .final(id, text, lang, audioMs, sttMs):
        fields.append(("t", "\"t\":\"final\""))
        num("id", id)
        str("text", text)
        str("lang", lang)
        num("audioMs", audioMs)
        num("sttMs", sttMs)
    case let .error(id, code, text):
        fields.append(("t", "\"t\":\"error\""))
        if let id { num("id", id) }
        str("code", code.rawValue)
        str("message", text)
    case let .utter(id):
        fields.append(("t", "\"t\":\"utter\""))
        num("id", id)
    case let .speaking(seq):
        fields.append(("t", "\"t\":\"speaking\""))
        num("seq", seq)
    case let .spoken(seq):
        fields.append(("t", "\"t\":\"spoken\""))
        num("seq", seq)
    case let .bargein(seq, ms):
        fields.append(("t", "\"t\":\"bargein\""))
        num("seq", seq)
        num("ms", ms)
    case let .route(reason, vp, output, duplex):
        fields.append(("t", "\"t\":\"route\""))
        str("reason", reason)
        fields.append(("vp", "\"vp\":\(vp)"))
        str("output", output)
        if let duplex { str("duplex", duplex) }
    }
    return "{" + fields.map(\.1).joined(separator: ",") + "}\n"
}

/// Encode one command as one wire line — the TUI's direction. Used by the tests
/// and by a future self-test; the helper itself only DECODES commands.
public func encodeCommandForTest(_ command: Command) -> String {
    switch command {
    case let .start(id, lang):
        return "{\"t\":\"start\",\"id\":\(id),\"lang\":\"\(lang.rawValue)\"}"
    case let .turn(id):
        return "{\"t\":\"turn\",\"id\":\(id)}"
    case let .stop(id):
        return "{\"t\":\"stop\",\"id\":\(id)}"
    case let .cancel(id):
        return "{\"t\":\"cancel\",\"id\":\(id)}"
    case let .listen(id, lang):
        return "{\"t\":\"listen\",\"id\":\(id),\"mode\":\"continuous\",\"lang\":\"\(lang.rawValue)\"}"
    case let .unlisten(id):
        return "{\"t\":\"unlisten\",\"id\":\(id)}"
    case let .speak(seq, text, lang):
        return "{\"t\":\"speak\",\"seq\":\(seq),\"text\":\(quote(text)),\"lang\":\"\(lang.rawValue)\"}"
    case .hush:
        return "{\"t\":\"hush\"}"
    case let .duplex(mode):
        return "{\"t\":\"duplex\",\"mode\":\"\(mode.rawValue)\"}"
    }
}

/// A JSON string literal, escaped per RFC 8259. Everything below 0x20 is escaped,
/// so a control character a transcript somehow carried cannot break the framing.
public func quote(_ value: String) -> String {    var out = "\""
    for scalar in value.unicodeScalars {
        switch scalar {
        case "\"": out += "\\\""
        case "\\": out += "\\\\"
        case "\n": out += "\\n"
        case "\r": out += "\\r"
        case "\t": out += "\\t"
        default:
            if scalar.value < 0x20 {
                out += String(format: "\\u%04x", scalar.value)
            } else {
                out.unicodeScalars.append(scalar)
            }
        }
    }
    return out + "\""
}
