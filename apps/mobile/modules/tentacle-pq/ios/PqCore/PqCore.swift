// ML-KEM-768 and ML-DSA-65 through CryptoKit, for the iPhone on iOS 26+
// (docs/feat/pq-ios-cryptokit.md). Foundation + CryptoKit only — never Expo,
// never UIKit — so `bun run test:swift` compiles THIS file through
// `native-tests/PushCoreTests/Sources/PqCore` and runs the NIST ACVP tables and
// the cross-check fixtures against it on macOS. `TentaclePqModule.swift` is the
// bridge only.
//
// The pod's floor stays iOS 18 (owner D3): every CryptoKit entry point is
// `@available(iOS 26.0, *)`, and `PqSupport.cryptoKit` is the one runtime check
// the module exports. Below 26 the app never selects this backend
// (`apps/mobile/src/pq-select.ts`).

import CryptoKit
import Foundation

/// A refusal. `message` is one of a CLOSED set of literals naming the check that
/// failed (a field and its size); it never carries key material, so the bridge
/// may forward it.
public struct PqFailure: Error, Equatable, CustomStringConvertible {
    public let message: String
    init(_ message: String) { self.message = message }
    public var description: String { message }
}

/// The checks BOTH backends apply (CryptoKit here, aws-lc in `AwsLcCore.swift`),
/// written once. Not `@available`-gated: aws-lc is the iOS 18 path.
enum PqChecks {
    static func check(_ field: String, _ value: Data, _ length: Int) throws {
        guard value.count == length else { throw PqFailure("\(field) must be \(length) bytes") }
    }

    static func checkContext(_ context: Data, max: Int) throws {
        guard context.count <= max else {
            throw PqFailure("context must be at most \(max) bytes")
        }
    }

    /// FIPS 203 §7.2 modulus check: the 3 × 384-byte polynomial part of `ek`
    /// (before the 32-byte ρ) decodes to 12-bit coefficients, each < q = 3329.
    static func encapsulationKeyIsReduced(_ ek: Data) -> Bool {
        let bytes = [UInt8](ek.prefix(3 * 384))
        var index = 0
        while index + 2 < bytes.count {
            let b0 = UInt16(bytes[index])
            let b1 = UInt16(bytes[index + 1])
            let b2 = UInt16(bytes[index + 2])
            if (b0 | (b1 & 0x0F) << 8) >= 3329 || (b1 >> 4 | b2 << 4) >= 3329 { return false }
            index += 3
        }
        return true
    }
}

public enum PqSupport {
    /// True where CryptoKit has ML-KEM / ML-DSA (iOS 26, macOS 26 for the tests).
    public static var cryptoKit: Bool {
        if #available(iOS 26.0, macOS 26.0, *) { return true }
        return false
    }
}

@available(iOS 26.0, macOS 26.0, *)
public final class PqCore {
    public static let kemSeedBytes = 64
    public static let kemPublicKeyBytes = 1184
    public static let kemCiphertextBytes = 1088
    public static let signSeedBytes = 32
    public static let signPublicKeyBytes = 1952
    public static let signatureBytes = 3309
    /// FIPS 204 caps the domain-separation context at 255 bytes.
    public static let contextMaxBytes = 255
    /// Live decapsulation keys. An abandoned handshake never decapsulates, so the
    /// oldest is evicted past this many; 32 is far above simultaneous dials.
    public static let tableCapacity = 32

    // MARK: - the decapsulation-key table (the secret never crosses the bridge)

    private let lock = NSLock()
    private var keys: [String: MLKEM768.PrivateKey] = [:]
    private var order: [String] = []

    public init() {}

    public var liveKeys: Int { lock.withLock { keys.count } }

    private func store(_ key: MLKEM768.PrivateKey) -> String {
        let handle = UUID().uuidString
        lock.withLock {
            keys[handle] = key
            order.append(handle)
            while order.count > Self.tableCapacity {
                keys.removeValue(forKey: order.removeFirst())
            }
        }
        return handle
    }

    /// One-shot: a handle decapsulates once, then it is gone.
    private func take(_ handle: String) throws -> MLKEM768.PrivateKey {
        try lock.withLock {
            guard let key = keys.removeValue(forKey: handle) else {
                throw PqFailure("unknown decapsulation key")
            }
            order.removeAll { $0 == handle }
            return key
        }
    }

    private static func check(_ field: String, _ value: Data, _ length: Int) throws {
        try PqChecks.check(field, value, length)
    }

    private static func checkContext(_ context: Data) throws {
        try PqChecks.checkContext(context, max: contextMaxBytes)
    }

    // MARK: - ML-KEM-768 (FIPS 203)

    /// A fresh ephemeral keypair from CryptoKit's own randomness. Only `ek` and
    /// the opaque handle leave; the private key stays in the table.
    public func kemKeygen() throws -> (ek: Data, handle: String) {
        let key: MLKEM768.PrivateKey
        do { key = try MLKEM768.PrivateKey() } catch { throw PqFailure("keygen failed") }
        return (key.publicKey.rawRepresentation, store(key))
    }

    /// The ACVP / cross-check route (tests only): a KNOWN seed `d ‖ z` into the table.
    func kemImport(seed: Data) throws -> (ek: Data, handle: String) {
        try Self.check("seed", seed, Self.kemSeedBytes)
        let key = try MLKEM768.PrivateKey(seedRepresentation: seed, publicKey: nil)
        return (key.publicKey.rawRepresentation, store(key))
    }

    /// A well-formed but wrong ciphertext does not throw: FIPS 203's implicit
    /// rejection answers a derived secret, which the channel's AEAD tag detects.
    /// A wrong-length `ct` is refused BEFORE the key is taken, so it is not consumed.
    public func kemDecaps(handle: String, ct: Data) throws -> Data {
        try Self.check("ct", ct, Self.kemCiphertextBytes)
        let key = try take(handle)
        do {
            return try key.decapsulate(ct).withUnsafeBytes { Data($0) }
        } catch {
            throw PqFailure("decapsulation failed")
        }
    }

    /// Encapsulate to a peer's `ek` (the interface and the vectors; the phone, the
    /// Noise initiator, never encapsulates on the wire).
    public static func kemEncaps(ek: Data) throws -> (ct: Data, ss: Data) {
        try check("ek", ek, kemPublicKeyBytes)
        // CryptoKit accepts such a key at import and refuses only inside
        // `encapsulate()` (measured on the 5 ACVP rows, macOS 27): the check is
        // ours, so the refusal is named and does not depend on where CK throws.
        guard PqChecks.encapsulationKeyIsReduced(ek) else {
            throw PqFailure("ek failed the FIPS 203 encapsulation-key check")
        }
        let key: MLKEM768.PublicKey
        do {
            key = try MLKEM768.PublicKey(rawRepresentation: ek)
        } catch {
            throw PqFailure("ek failed the FIPS 203 encapsulation-key check")
        }
        let sent: KEM.EncapsulationResult
        do { sent = try key.encapsulate() } catch { throw PqFailure("encapsulation failed") }
        return (sent.encapsulated, sent.sharedSecret.withUnsafeBytes { Data($0) })
    }

    /// The ACVP keyGen route (tests only): seed → `ek`.
    static func kemPublicKey(seed: Data) throws -> Data {
        try check("seed", seed, kemSeedBytes)
        return try MLKEM768.PrivateKey(seedRepresentation: seed, publicKey: nil).publicKey
            .rawRepresentation
    }

    // MARK: - ML-DSA-65 (FIPS 204) — in the module, no caller on the wire (P5)

    /// A signing key: in the Secure Enclave when asked and possible, else in
    /// software. Never classical. `keyRef` is the SE key's `dataRepresentation`
    /// (an encrypted blob only this device's SE opens) or the software seed.
    public static func sigGenerate(preferSecureEnclave: Bool) throws
        -> (pk: Data, keyRef: Data, keyStore: String)
    {
        if preferSecureEnclave, SecureEnclave.isAvailable,
            let key = try? SecureEnclave.MLDSA65.PrivateKey()
        {
            return (key.publicKey.rawRepresentation, key.dataRepresentation, "secure-enclave")
        }
        let key: MLDSA65.PrivateKey
        do { key = try MLDSA65.PrivateKey() } catch { throw PqFailure("keygen failed") }
        return (key.publicKey.rawRepresentation, key.seedRepresentation, "software")
    }

    public static func sigSign(keyRef: Data, keyStore: String, message: Data, context: Data) throws
        -> Data
    {
        try checkContext(context)
        switch keyStore {
        case "software":
            try check("seed", keyRef, signSeedBytes)
            do {
                let key = try MLDSA65.PrivateKey(seedRepresentation: keyRef, publicKey: nil)
                return try key.signature(for: message, context: context)
            } catch {
                throw PqFailure("signing failed")
            }
        case "secure-enclave":
            do {
                let key = try SecureEnclave.MLDSA65.PrivateKey(dataRepresentation: keyRef)
                return try key.signature(for: message, context: context)
            } catch {
                throw PqFailure("signing failed")
            }
        default:
            throw PqFailure("unknown key store")
        }
    }

    /// A malformed key, signature or context answers `false`; it never throws.
    public static func sigVerify(pk: Data, message: Data, signature: Data, context: Data) -> Bool {
        guard pk.count == signPublicKeyBytes, signature.count == signatureBytes,
            context.count <= contextMaxBytes,
            let key = try? MLDSA65.PublicKey(rawRepresentation: pk)
        else { return false }
        return key.isValidSignature(signature, for: message, context: context)
    }

    /// The ACVP keyGen route (tests only): seed → `pk`.
    static func sigPublicKey(seed: Data) throws -> Data {
        try check("seed", seed, signSeedBytes)
        return try MLDSA65.PrivateKey(seedRepresentation: seed, publicKey: nil).publicKey
            .rawRepresentation
    }
}
