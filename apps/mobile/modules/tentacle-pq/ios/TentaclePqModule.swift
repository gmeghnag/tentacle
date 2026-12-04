// The `tentacle-pq` Expo module (docs/feat/pq-ios-cryptokit.md): wiring only.
// Every rule lives in `PqCore/PqCore.swift` (tested under macOS `swift test`).
//
// - `cryptoKit` is the one constant the JS selector reads, computed once with
//   `#available(iOS 26.0, *)`. Below 26 every function throws `cryptokit
//   unavailable` (never reached: the selector picks noble there).
// - The ML-KEM decapsulation key NEVER crosses the bridge: `kemKeygen` answers
//   `ek` and an opaque handle into `PqCore`'s table (O3).
// - Bytes cross as base64 strings (O4); a refusal is `tentacle-pq: <message>`,
//   where `<message>` is one of `PqCore`'s fixed literals (no key material).

import ExpoModulesCore
import Foundation

internal final class PqBridgeException: Exception {
    /// The JS error's message is this description (Expo SDK 58 `Exception.message`).
    init(_ refusal: String) {
        super.init(name: "TentaclePqException", description: "tentacle-pq: \(refusal)")
    }
}

private func decoded(_ field: String, _ value: String) throws -> Data {
    guard let data = Data(base64Encoded: value) else {
        throw PqBridgeException("\(field) must be base64")
    }
    return data
}

/// `PqFailure` → the bridge's exception; anything else is a generic refusal
/// (its text is not ours, so it is not forwarded).
private func bridged<T>(_ body: () throws -> T) throws -> T {
    do {
        return try body()
    } catch let failure as PqFailure {
        throw PqBridgeException(failure.message)
    } catch let exception as PqBridgeException {
        throw exception
    } catch {
        throw PqBridgeException("native call failed")
    }
}

public class TentaclePqModule: Module {
    /// One table per process, created only where CryptoKit has ML-KEM.
    private lazy var core: Any? = {
        if #available(iOS 26.0, *) { return PqCore() }
        return nil
    }()

    @available(iOS 26.0, *)
    private func requireCore() throws -> PqCore {
        guard let core = core as? PqCore else { throw PqBridgeException("cryptokit unavailable") }
        return core
    }

    private static func unavailable() -> PqBridgeException {
        PqBridgeException("cryptokit unavailable")
    }

    public func definition() -> ModuleDefinition {
        Name("TentaclePq")

        Constant("cryptoKit") { PqSupport.cryptoKit }

        AsyncFunction("kemKeygen") { () throws -> [String: String] in
            guard #available(iOS 26.0, *) else { throw Self.unavailable() }
            let core = try self.requireCore()
            let pair = try bridged { try core.kemKeygen() }
            return ["ek": pair.ek.base64EncodedString(), "handle": pair.handle]
        }

        AsyncFunction("kemEncaps") { (ek: String) throws -> [String: String] in
            guard #available(iOS 26.0, *) else { throw Self.unavailable() }
            let key = try decoded("ek", ek)
            let sent = try bridged { try PqCore.kemEncaps(ek: key) }
            return ["ct": sent.ct.base64EncodedString(), "ss": sent.ss.base64EncodedString()]
        }

        AsyncFunction("kemDecaps") { (handle: String, ct: String) throws -> String in
            guard #available(iOS 26.0, *) else { throw Self.unavailable() }
            let core = try self.requireCore()
            let cipherText = try decoded("ct", ct)
            return try bridged { try core.kemDecaps(handle: handle, ct: cipherText) }
                .base64EncodedString()
        }

        AsyncFunction("sigGenerate") { (preferSecureEnclave: Bool) throws -> [String: String] in
            guard #available(iOS 26.0, *) else { throw Self.unavailable() }
            let key = try bridged { try PqCore.sigGenerate(preferSecureEnclave: preferSecureEnclave) }
            return [
                "pk": key.pk.base64EncodedString(),
                "keyRef": key.keyRef.base64EncodedString(),
                "keyStore": key.keyStore,
            ]
        }

        AsyncFunction("sigSign") {
            (keyRef: String, keyStore: String, message: String, context: String) throws -> String in
            guard #available(iOS 26.0, *) else { throw Self.unavailable() }
            let ref = try decoded("keyRef", keyRef)
            let msg = try decoded("message", message)
            let ctx = try decoded("context", context)
            return try bridged {
                try PqCore.sigSign(keyRef: ref, keyStore: keyStore, message: msg, context: ctx)
            }.base64EncodedString()
        }

        AsyncFunction("sigVerify") {
            (pk: String, message: String, signature: String, context: String) throws -> Bool in
            guard #available(iOS 26.0, *) else { throw Self.unavailable() }
            return PqCore.sigVerify(
                pk: try decoded("pk", pk), message: try decoded("message", message),
                signature: try decoded("signature", signature),
                context: try decoded("context", context))
        }
    }
}
