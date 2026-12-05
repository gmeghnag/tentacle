// The `tentacle-pq` Expo module (docs/feat/pq-ios-cryptokit.md,
// docs/feat/pq-ios-awslc.md): wiring only. Every rule lives in
// `PqCore/PqCore.swift` (CryptoKit) and `PqCore/AwsLcCore.swift` (aws-lc), both
// tested under macOS `swift test`.
//
// - `cryptoKit` / `awsLc` are the constants the JS selector reads: CryptoKit
//   where `#available(iOS 26.0, *)`, aws-lc always (statically linked).
//   `backendOverride` is the Debug-only `TENTACLE_PQ_BACKEND=aws-lc` (nil in a
//   Release build: compiled out).
// - Every function takes a leading `backend` ("cryptokit" | "aws-lc"); anything
//   else is refused with a fixed literal. One decapsulation-key table per
//   backend per process.
// - The ML-KEM decapsulation key NEVER crosses the bridge: `kemKeygen` answers
//   `ek` and an opaque handle into the backend's table (O3).
// - Bytes cross as base64 strings (O4); a refusal is `tentacle-pq: <message>`,
//   where `<message>` is one of the cores' fixed literals (no key material).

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

private enum Backend {
    case cryptoKit
    case awsLc

    static func parse(_ name: String) throws -> Backend {
        switch name {
        case "cryptokit": return .cryptoKit
        case "aws-lc": return .awsLc
        default: throw PqBridgeException("unknown backend")
        }
    }
}

public class TentaclePqModule: Module {
    /// One CryptoKit table per process, created only where CryptoKit has ML-KEM.
    private lazy var core: Any? = {
        if #available(iOS 26.0, *) { return PqCore() }
        return nil
    }()

    /// One aws-lc table per process, separate from CryptoKit's.
    private lazy var awsLcCore = AwsLcCore()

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
        Constant("awsLc") { true }
        Constant("backendOverride") { AwsLcSupport.backendOverride }

        AsyncFunction("kemKeygen") { (backend: String) throws -> [String: String] in
            let pair: (ek: Data, handle: String)
            switch try Backend.parse(backend) {
            case .awsLc:
                pair = try bridged { try self.awsLcCore.kemKeygen() }
            case .cryptoKit:
                guard #available(iOS 26.0, *) else { throw Self.unavailable() }
                let core = try self.requireCore()
                pair = try bridged { try core.kemKeygen() }
            }
            return ["ek": pair.ek.base64EncodedString(), "handle": pair.handle]
        }

        AsyncFunction("kemEncaps") { (backend: String, ek: String) throws -> [String: String] in
            let which = try Backend.parse(backend)
            let key = try decoded("ek", ek)
            let sent: (ct: Data, ss: Data)
            switch which {
            case .awsLc:
                sent = try bridged { try AwsLcCore.kemEncaps(ek: key) }
            case .cryptoKit:
                guard #available(iOS 26.0, *) else { throw Self.unavailable() }
                sent = try bridged { try PqCore.kemEncaps(ek: key) }
            }
            return ["ct": sent.ct.base64EncodedString(), "ss": sent.ss.base64EncodedString()]
        }

        AsyncFunction("kemDecaps") { (backend: String, handle: String, ct: String) throws -> String in
            let which = try Backend.parse(backend)
            let cipherText = try decoded("ct", ct)
            switch which {
            case .awsLc:
                return try bridged { try self.awsLcCore.kemDecaps(handle: handle, ct: cipherText) }
                    .base64EncodedString()
            case .cryptoKit:
                guard #available(iOS 26.0, *) else { throw Self.unavailable() }
                let core = try self.requireCore()
                return try bridged { try core.kemDecaps(handle: handle, ct: cipherText) }
                    .base64EncodedString()
            }
        }

        AsyncFunction("sigGenerate") {
            (backend: String, preferSecureEnclave: Bool) throws -> [String: String] in
            let key: (pk: Data, keyRef: Data, keyStore: String)
            switch try Backend.parse(backend) {
            case .awsLc:
                key = try bridged { try AwsLcCore.sigGenerate() }
            case .cryptoKit:
                guard #available(iOS 26.0, *) else { throw Self.unavailable() }
                key = try bridged { try PqCore.sigGenerate(preferSecureEnclave: preferSecureEnclave) }
            }
            return [
                "pk": key.pk.base64EncodedString(),
                "keyRef": key.keyRef.base64EncodedString(),
                "keyStore": key.keyStore,
            ]
        }

        AsyncFunction("sigSign") {
            (backend: String, keyRef: String, keyStore: String, message: String, context: String)
                throws -> String in
            let which = try Backend.parse(backend)
            let ref = try decoded("keyRef", keyRef)
            let msg = try decoded("message", message)
            let ctx = try decoded("context", context)
            switch which {
            case .awsLc:
                guard keyStore == "software" else { throw PqBridgeException("unknown key store") }
                return try bridged { try AwsLcCore.sigSign(keyRef: ref, message: msg, context: ctx) }
                    .base64EncodedString()
            case .cryptoKit:
                guard #available(iOS 26.0, *) else { throw Self.unavailable() }
                return try bridged {
                    try PqCore.sigSign(keyRef: ref, keyStore: keyStore, message: msg, context: ctx)
                }.base64EncodedString()
            }
        }

        AsyncFunction("sigVerify") {
            (backend: String, pk: String, message: String, signature: String, context: String)
                throws -> Bool in
            let which = try Backend.parse(backend)
            let key = try decoded("pk", pk)
            let msg = try decoded("message", message)
            let sig = try decoded("signature", signature)
            let ctx = try decoded("context", context)
            switch which {
            case .awsLc:
                return AwsLcCore.sigVerify(pk: key, message: msg, signature: sig, context: ctx)
            case .cryptoKit:
                guard #available(iOS 26.0, *) else { throw Self.unavailable() }
                return PqCore.sigVerify(pk: key, message: msg, signature: sig, context: ctx)
            }
        }
    }
}
