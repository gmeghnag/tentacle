// ML-KEM-768 and ML-DSA-65 through aws-lc, for the iPhone on iOS 18–25
// (docs/feat/pq-ios-awslc.md). aws-lc is compiled into the app
// (`TentacleAwsLc.xcframework`, built by `scripts/awslc-ios.ts`, symbols
// prefixed); Swift sees only the byte-buffer shim `tpq_awslc.h`. Foundation +
// `TentacleAwsLc` only, so `bun run test:swift` runs the SAME NIST ACVP tables
// and cross-check fixtures against it as against `PqCore` (CryptoKit).
//
// The same API and the same rules as `PqCore`: a one-shot, bounded, locked
// decapsulation-key table (the `dk` stays in a native `EVP_PKEY`, freed on take
// or eviction); every length checked before any C call; refusals are fixed
// `PqFailure` literals; verify never throws. NOT `@available`-gated: this is
// the iOS 18 path.

import Foundation
import TentacleAwsLc

/// A native decapsulation key; freed when the table drops it.
private final class AwsLcKemKey {
    let pointer: OpaquePointer
    init(_ pointer: OpaquePointer) { self.pointer = pointer }
    deinit { tpq_mlkem768_free(pointer) }
}

public enum AwsLcSupport {
    /// The Debug-only selector override (`TENTACLE_PQ_BACKEND=aws-lc`): only that
    /// exact value counts, anything else is ignored (nil).
    static func overrideValue(_ environment: [String: String]) -> String? {
        environment["TENTACLE_PQ_BACKEND"] == "aws-lc" ? "aws-lc" : nil
    }

    /// Compiled out of a Release build: always nil there.
    public static var backendOverride: String? {
        #if DEBUG
            return overrideValue(ProcessInfo.processInfo.environment)
        #else
            return nil
        #endif
    }
}

public final class AwsLcCore {
    public static let kemSeedBytes = 64
    public static let kemPublicKeyBytes = 1184
    public static let kemSecretKeyBytes = 2400
    public static let kemCiphertextBytes = 1088
    public static let kemSharedSecretBytes = 32
    public static let signSeedBytes = 32
    public static let signPublicKeyBytes = 1952
    public static let signatureBytes = 3309
    public static let contextMaxBytes = 255
    public static let tableCapacity = 32

    // MARK: - the decapsulation-key table (the secret never crosses the bridge)

    private let lock = NSLock()
    private var keys: [String: AwsLcKemKey] = [:]
    private var order: [String] = []

    public init() {}

    public var liveKeys: Int { lock.withLock { keys.count } }

    private func store(_ key: AwsLcKemKey) -> String {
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

    private func take(_ handle: String) throws -> AwsLcKemKey {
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

    private static func bytes(_ count: Int, _ fill: (UnsafeMutablePointer<UInt8>) -> Bool) -> Data? {
        var out = Data(count: count)
        let ok = out.withUnsafeMutableBytes { raw -> Bool in
            guard let base = raw.bindMemory(to: UInt8.self).baseAddress else { return false }
            return fill(base)
        }
        return ok ? out : nil
    }

    /// `Data` → a C pointer for the call's duration (nil for an empty buffer;
    /// the shim maps nil to an empty input).
    private static func with<R>(_ data: Data, _ body: (UnsafePointer<UInt8>?) -> R) -> R {
        data.withUnsafeBytes { body($0.bindMemory(to: UInt8.self).baseAddress) }
    }

    // MARK: - ML-KEM-768 (FIPS 203)

    public func kemKeygen() throws -> (ek: Data, handle: String) {
        var key: OpaquePointer?
        guard let ek = Self.bytes(Self.kemPublicKeyBytes, { ek in
            key = tpq_mlkem768_keygen(ek)
            return key != nil
        }), let key else { throw PqFailure("keygen failed") }
        return (ek, store(AwsLcKemKey(key)))
    }

    /// The ACVP / cross-check route (tests only, O4): a KNOWN seed `d ‖ z` into
    /// the table, through aws-lc's experimental deterministic keygen.
    func kemImport(seed: Data) throws -> (ek: Data, handle: String) {
        try Self.check("seed", seed, Self.kemSeedBytes)
        var key: OpaquePointer?
        guard let ek = Self.bytes(Self.kemPublicKeyBytes, { ek in
            key = Self.with(seed) { tpq_mlkem768_from_seed($0, ek) }
            return key != nil
        }), let key else { throw PqFailure("keygen failed") }
        return (ek, store(AwsLcKemKey(key)))
    }

    /// The NIST decapsulation rows (tests only): the 2400-byte `dk` through the
    /// STABLE raw import. aws-lc refuses a `dk` that fails its import checks.
    func kemImport(dk: Data) throws -> String {
        try Self.check("dk", dk, Self.kemSecretKeyBytes)
        guard let key = Self.with(dk, { tpq_mlkem768_from_dk($0) }) else {
            throw PqFailure("dk failed the FIPS 203 decapsulation-key check")
        }
        return store(AwsLcKemKey(key))
    }

    /// The ACVP keyGen route (tests only): seed → (`ek`, `dk`).
    static func kemKeyPair(seed: Data) throws -> (ek: Data, dk: Data) {
        try check("seed", seed, kemSeedBytes)
        var key: OpaquePointer?
        guard let ek = bytes(kemPublicKeyBytes, { ek in
            key = with(seed) { tpq_mlkem768_from_seed($0, ek) }
            return key != nil
        }), let key else { throw PqFailure("keygen failed") }
        let owned = AwsLcKemKey(key)
        guard let dk = bytes(kemSecretKeyBytes, { tpq_mlkem768_dk(owned.pointer, $0) == 1 }) else {
            throw PqFailure("keygen failed")
        }
        return (ek, dk)
    }

    /// Wrong-length `ct` is refused BEFORE the key is taken, so it is not consumed.
    public func kemDecaps(handle: String, ct: Data) throws -> Data {
        try Self.check("ct", ct, Self.kemCiphertextBytes)
        let key = try take(handle)
        guard let ss = Self.bytes(Self.kemSharedSecretBytes, { ss in
            Self.with(ct) { tpq_mlkem768_decaps(key.pointer, $0, ss) } == 1
        }) else { throw PqFailure("decapsulation failed") }
        return ss
    }

    public static func kemEncaps(ek: Data) throws -> (ct: Data, ss: Data) {
        try check("ek", ek, kemPublicKeyBytes)
        guard PqChecks.encapsulationKeyIsReduced(ek) else {
            throw PqFailure("ek failed the FIPS 203 encapsulation-key check")
        }
        var ss = Data()
        guard let ct = bytes(kemCiphertextBytes, { ct in
            guard let secret = bytes(kemSharedSecretBytes, { s in
                with(ek) { tpq_mlkem768_encaps($0, ct, s) } == 1
            }) else { return false }
            ss = secret
            return true
        }) else { throw PqFailure("encapsulation failed") }
        return (ct, ss)
    }

    // MARK: - ML-DSA-65 (FIPS 204) — in the module, no caller on the wire (P5)

    /// O2: the key is stored as its 32-byte seed (`keyRef`), in software.
    public static func sigGenerate() throws -> (pk: Data, keyRef: Data, keyStore: String) {
        var seed = Data()
        guard let pk = bytes(signPublicKeyBytes, { pk in
            guard let s = bytes(signSeedBytes, { tpq_mldsa65_generate(pk, $0) == 1 }) else { return false }
            seed = s
            return true
        }) else { throw PqFailure("keygen failed") }
        return (pk, seed, "software")
    }

    public static func sigSign(keyRef: Data, message: Data, context: Data) throws -> Data {
        try PqChecks.checkContext(context, max: contextMaxBytes)
        try check("seed", keyRef, signSeedBytes)
        guard let sig = bytes(signatureBytes, { sig in
            with(keyRef) { seed in
                with(message) { msg in
                    with(context) { ctx in
                        tpq_mldsa65_sign(seed, msg, message.count, ctx, context.count, sig) == 1
                    }
                }
            }
        }) else { throw PqFailure("signing failed") }
        return sig
    }

    /// A malformed key, signature or context answers `false`; it never throws.
    public static func sigVerify(pk: Data, message: Data, signature: Data, context: Data) -> Bool {
        guard pk.count == signPublicKeyBytes, signature.count == signatureBytes,
            context.count <= contextMaxBytes
        else { return false }
        return with(pk) { key in
            with(message) { msg in
                with(context) { ctx in
                    with(signature) { sig in
                        tpq_mldsa65_verify(key, msg, message.count, ctx, context.count, sig) == 1
                    }
                }
            }
        }
    }

    /// The ACVP keyGen route (tests only): seed → `pk`.
    static func sigPublicKey(seed: Data) throws -> Data {
        try check("seed", seed, signSeedBytes)
        guard let pk = with(seed, { seed in
            bytes(signPublicKeyBytes) { tpq_mldsa65_pk_from_seed(seed, $0) == 1 }
        }) else { throw PqFailure("keygen failed") }
        return pk
    }
}
