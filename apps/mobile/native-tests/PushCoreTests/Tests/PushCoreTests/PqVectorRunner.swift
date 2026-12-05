import Foundation
import XCTest

@testable import PqCore

/// One iPhone ML-KEM / ML-DSA backend under test. `PqCoreTests` (CryptoKit) and
/// `AwsLcCoreTests` (aws-lc) run the SAME `PqVectorRunner` loops over the SAME
/// files (docs/feat/pq-ios-awslc.md, Tests 1), so the two cannot drift.
struct PqBackend {
    let name: String
    let tableCapacity: Int
    let kemPublicKey: (_ seed: Data) throws -> Data
    let kemKeygen: () throws -> (ek: Data, handle: String)
    let kemImport: (_ seed: Data) throws -> (ek: Data, handle: String)
    let kemDecaps: (_ handle: String, _ ct: Data) throws -> Data
    let kemEncaps: (_ ek: Data) throws -> (ct: Data, ss: Data)
    let liveKeys: () -> Int
    let sigPublicKey: (_ seed: Data) throws -> Data
    /// A fresh software key: (pk, 32-byte seed).
    let sigGenerate: () throws -> (pk: Data, seed: Data)
    let sigSign: (_ seed: Data, _ message: Data, _ context: Data) throws -> Data
    let sigVerify: (_ pk: Data, _ message: Data, _ signature: Data, _ context: Data) -> Bool

    @available(macOS 26.0, *)
    static func cryptoKit() -> PqBackend {
        let core = PqCore()
        return PqBackend(
            name: "cryptokit", tableCapacity: PqCore.tableCapacity,
            kemPublicKey: { try PqCore.kemPublicKey(seed: $0) },
            kemKeygen: { try core.kemKeygen() },
            kemImport: { try core.kemImport(seed: $0) },
            kemDecaps: { try core.kemDecaps(handle: $0, ct: $1) },
            kemEncaps: { try PqCore.kemEncaps(ek: $0) },
            liveKeys: { core.liveKeys },
            sigPublicKey: { try PqCore.sigPublicKey(seed: $0) },
            sigGenerate: {
                let key = try PqCore.sigGenerate(preferSecureEnclave: false)
                return (key.pk, key.keyRef)
            },
            sigSign: { try PqCore.sigSign(keyRef: $0, keyStore: "software", message: $1, context: $2) },
            sigVerify: { PqCore.sigVerify(pk: $0, message: $1, signature: $2, context: $3) })
    }

    static func awsLc() -> PqBackend {
        let core = AwsLcCore()
        return PqBackend(
            name: "aws-lc", tableCapacity: AwsLcCore.tableCapacity,
            kemPublicKey: { try AwsLcCore.kemKeyPair(seed: $0).ek },
            kemKeygen: { try core.kemKeygen() },
            kemImport: { try core.kemImport(seed: $0) },
            kemDecaps: { try core.kemDecaps(handle: $0, ct: $1) },
            kemEncaps: { try AwsLcCore.kemEncaps(ek: $0) },
            liveKeys: { core.liveKeys },
            sigPublicKey: { try AwsLcCore.sigPublicKey(seed: $0) },
            sigGenerate: {
                let key = try AwsLcCore.sigGenerate()
                return (key.pk, key.keyRef)
            },
            sigSign: { try AwsLcCore.sigSign(keyRef: $0, message: $1, context: $2) },
            sigVerify: { AwsLcCore.sigVerify(pk: $0, message: $1, signature: $2, context: $3) })
    }
}

enum PqVectors {
    static let repoRoot = URL(fileURLWithPath: #filePath)
        .deletingLastPathComponent()  // PushCoreTests
        .deletingLastPathComponent()  // Tests
        .deletingLastPathComponent()  // PushCoreTests (package)
        .deletingLastPathComponent()  // native-tests
        .deletingLastPathComponent()  // mobile
        .deletingLastPathComponent()  // apps
        .deletingLastPathComponent()  // repo root

    static func url(_ name: String) -> URL {
        repoRoot.appendingPathComponent("packages/transport/test/vectors/\(name).json")
    }

    static func file(_ name: String) throws -> [String: Any] {
        let data = try Data(contentsOf: url(name))
        return try XCTUnwrap(JSONSerialization.jsonObject(with: data) as? [String: Any])
    }

    static func rows(_ name: String, _ group: String) throws -> [[String: Any]] {
        try XCTUnwrap(try file(name)[group] as? [[String: Any]])
    }

    static func bytes(_ row: [String: Any], _ field: String) throws -> Data {
        try XCTUnwrap(data(hex: try XCTUnwrap(row[field] as? String)), field)
    }

    static func data(hex: String) -> Data? {
        guard hex.count % 2 == 0 else { return nil }
        var out = Data(capacity: hex.count / 2)
        var index = hex.startIndex
        while index < hex.endIndex {
            let next = hex.index(index, offsetBy: 2)
            guard let byte = UInt8(hex[index..<next], radix: 16) else { return nil }
            out.append(byte)
            index = next
        }
        return out
    }

    static func hex(_ data: Data) -> String {
        data.map { String(format: "%02X", $0) }.joined()
    }
}

/// The loops both backends run. Each takes a FRESH backend (its own table).
enum PqVectorRunner {
    private typealias V = PqVectors

    // MARK: - ML-KEM-768 (FIPS 203)

    static func kemAcvpKeyGen(_ b: PqBackend) throws {
        let table = try V.rows("mlkem768-acvp", "keyGen")
        XCTAssertEqual(table.count, 25)
        for row in table {
            let seed = try V.bytes(row, "d") + V.bytes(row, "z")
            XCTAssertEqual(
                V.hex(try b.kemPublicKey(seed)), row["ek"] as? String,
                "\(b.name) keyGen tcId \(row["tcId"] ?? "?")")
        }
    }

    /// FIPS 203 §7.2: an `ek` with a coefficient ≥ q is refused before any
    /// encapsulation; a valid one encapsulates. 10 rows, 5 of each.
    static func kemEncapsulationKeyCheck(_ b: PqBackend) throws {
        let table = try V.rows("mlkem768-acvp", "encapsulationKeyCheck")
        XCTAssertEqual(table.count, 10)
        var refused = 0
        for row in table {
            let ek = try V.bytes(row, "ek")
            let passed = try XCTUnwrap(row["testPassed"] as? Bool)
            do {
                let sent = try b.kemEncaps(ek)
                XCTAssertTrue(passed, "\(b.name) tcId \(row["tcId"] ?? "?") must be refused")
                XCTAssertEqual(sent.ct.count, 1088)
                XCTAssertEqual(sent.ss.count, 32)
            } catch let failure as PqFailure {
                XCTAssertFalse(passed, "\(b.name) tcId \(row["tcId"] ?? "?") must encapsulate")
                XCTAssertEqual(failure.message, "ek failed the FIPS 203 encapsulation-key check")
                refused += 1
            }
        }
        XCTAssertEqual(refused, 5)
    }

    /// Bun's fixture: the same `ek`, and Bun's ciphertexts decapsulate to Bun's
    /// secrets — including the implicit-rejection row.
    static func kemBunCrossCheck(_ b: PqBackend) throws {
        let table = try V.rows("pq-crosscheck-v1", "kem")
        XCTAssertEqual(table.count, 3)
        for (index, row) in table.enumerated() {
            let imported = try b.kemImport(try V.bytes(row, "seed"))
            if let ek = row["ek"] as? String { XCTAssertEqual(V.hex(imported.ek), ek) }
            let ss = try b.kemDecaps(imported.handle, try V.bytes(row, "ct"))
            XCTAssertEqual(V.hex(ss), row["ss"] as? String, "\(b.name) kem[\(index)]")
        }
    }

    /// CryptoKit's committed output (`pq-crosscheck-cryptokit-v1.json`).
    static func kemCryptoKitFixture(_ b: PqBackend) throws {
        let fixture = try V.file("pq-crosscheck-cryptokit-v1")
        let kem = try XCTUnwrap((fixture["kem"] as? [[String: Any]])?.first)
        let bun = try XCTUnwrap(try V.rows("pq-crosscheck-v1", "kem").first)
        XCTAssertEqual(kem["seed"] as? String, bun["seed"] as? String)
        XCTAssertEqual(kem["ek"] as? String, bun["ek"] as? String)
        let imported = try b.kemImport(try V.bytes(kem, "seed"))
        XCTAssertEqual(V.hex(imported.ek), kem["ek"] as? String)
        XCTAssertEqual(
            V.hex(try b.kemDecaps(imported.handle, try V.bytes(kem, "ct"))), kem["ss"] as? String,
            b.name)
    }

    static func kemRoundTrip(_ b: PqBackend) throws {
        let pair = try b.kemKeygen()
        XCTAssertEqual(pair.ek.count, 1184)
        let sent = try b.kemEncaps(pair.ek)
        XCTAssertEqual(try b.kemDecaps(pair.handle, sent.ct), sent.ss)
        XCTAssertEqual(b.liveKeys(), 0)
    }

    static func kemOneShot(_ b: PqBackend) throws {
        let pair = try b.kemKeygen()
        let sent = try b.kemEncaps(pair.ek)
        _ = try b.kemDecaps(pair.handle, sent.ct)
        XCTAssertThrowsError(try b.kemDecaps(pair.handle, sent.ct)) {
            XCTAssertEqual($0 as? PqFailure, PqFailure("unknown decapsulation key"))
        }
        XCTAssertThrowsError(try b.kemDecaps("nope", Data(count: 1088))) {
            XCTAssertEqual($0 as? PqFailure, PqFailure("unknown decapsulation key"))
        }
    }

    /// An abandoned handshake never decapsulates: the 33rd keygen evicts the oldest.
    static func kemEvictsTheOldestAt33(_ b: PqBackend) throws {
        XCTAssertEqual(b.tableCapacity, 32)
        var pairs: [(ek: Data, handle: String)] = []
        for _ in 0..<(b.tableCapacity + 1) { pairs.append(try b.kemKeygen()) }
        XCTAssertEqual(b.liveKeys(), 32)
        let first = try XCTUnwrap(pairs.first)
        XCTAssertThrowsError(try b.kemDecaps(first.handle, try b.kemEncaps(first.ek).ct)) {
            XCTAssertEqual($0 as? PqFailure, PqFailure("unknown decapsulation key"))
        }
        let second = pairs[1]
        let sent = try b.kemEncaps(second.ek)
        XCTAssertEqual(try b.kemDecaps(second.handle, sent.ct), sent.ss)
    }

    /// Wrong lengths are refused by name, before the native call.
    static func kemLengths(_ b: PqBackend) throws {
        let pair = try b.kemKeygen()
        XCTAssertThrowsError(try b.kemEncaps(Data(count: 1183))) {
            XCTAssertEqual($0 as? PqFailure, PqFailure("ek must be 1184 bytes"))
        }
        XCTAssertThrowsError(try b.kemImport(Data(count: 63))) {
            XCTAssertEqual($0 as? PqFailure, PqFailure("seed must be 64 bytes"))
        }
        XCTAssertThrowsError(try b.kemDecaps(pair.handle, Data(count: 1087))) {
            XCTAssertEqual($0 as? PqFailure, PqFailure("ct must be 1088 bytes"))
        }
        // A refused ct does not consume the key: the handshake can still finish.
        let sent = try b.kemEncaps(pair.ek)
        XCTAssertEqual(try b.kemDecaps(pair.handle, sent.ct), sent.ss)
    }

    /// Several computers dialled at once: 16 concurrent keygen → encaps → decaps.
    static func kemConcurrency(_ b: PqBackend) throws {
        let lock = NSLock()
        var failures: [String] = []
        DispatchQueue.concurrentPerform(iterations: 16) { _ in
            do {
                let pair = try b.kemKeygen()
                let sent = try b.kemEncaps(pair.ek)
                if try b.kemDecaps(pair.handle, sent.ct) != sent.ss {
                    lock.withLock { failures.append("secret mismatch") }
                }
            } catch {
                lock.withLock { failures.append(String(describing: error)) }
            }
        }
        XCTAssertEqual(failures, [])
        XCTAssertEqual(b.liveKeys(), 0)
    }

    // MARK: - ML-DSA-65 (FIPS 204)

    static func mldsaAcvpKeyGen(_ b: PqBackend) throws {
        let table = try V.rows("mldsa65-acvp", "keyGen")
        XCTAssertEqual(table.count, 25)
        for row in table {
            XCTAssertEqual(
                V.hex(try b.sigPublicKey(try V.bytes(row, "seed"))), row["pk"] as? String,
                "\(b.name) keyGen tcId \(row["tcId"] ?? "?")")
        }
    }

    static func mldsaAcvpSigVer(_ b: PqBackend) throws {
        let table = try V.rows("mldsa65-acvp", "sigVer")
        XCTAssertEqual(table.count, 15)
        for row in table {
            let verdict = b.sigVerify(
                try V.bytes(row, "pk"), try V.bytes(row, "message"), try V.bytes(row, "signature"),
                try V.bytes(row, "context"))
            XCTAssertEqual(verdict, row["testPassed"] as? Bool, "\(b.name) sigVer tcId \(row["tcId"] ?? "?")")
        }
    }

    /// `name`'s `mldsa` row: the same `pk` from its seed, and its signature
    /// verifies with ITS context only (an empty or a flipped one is refused).
    static func mldsaVerifiesFixture(_ b: PqBackend, _ name: String) throws {
        let row = try XCTUnwrap(try V.file(name)["mldsa"] as? [String: Any])
        let context = Data(try XCTUnwrap(row["ctx"] as? String).utf8)
        XCTAssertEqual(V.hex(try b.sigPublicKey(try V.bytes(row, "seed"))), row["pk"] as? String)
        let pk = try V.bytes(row, "pk")
        let msg = try V.bytes(row, "msg")
        let sig = try V.bytes(row, "sig")
        var flipped = context
        flipped[flipped.startIndex] ^= 0x01
        XCTAssertTrue(b.sigVerify(pk, msg, sig, context), "\(b.name) \(name)")
        XCTAssertFalse(b.sigVerify(pk, msg, sig, Data()), "\(b.name) \(name) empty ctx")
        XCTAssertFalse(b.sigVerify(pk, msg, sig, flipped), "\(b.name) \(name) wrong ctx")
    }

    static func mldsaSignsWithTheContext(_ b: PqBackend) throws {
        let key = try b.sigGenerate()
        XCTAssertEqual(key.pk.count, 1952)
        XCTAssertEqual(key.seed.count, 32)
        XCTAssertEqual(try b.sigPublicKey(key.seed), key.pk)
        let msg = Data("tentacle".utf8)
        let ctx = Data("tentacle-e2e/4".utf8)
        let sig = try b.sigSign(key.seed, msg, ctx)
        XCTAssertEqual(sig.count, 3309)
        XCTAssertTrue(b.sigVerify(key.pk, msg, sig, ctx))
        XCTAssertFalse(b.sigVerify(key.pk, msg, sig, Data()))
        XCTAssertFalse(b.sigVerify(key.pk, msg, sig, Data("tentacle-e2e/5".utf8)))
        // An empty message signs and verifies too.
        let empty = try b.sigSign(key.seed, Data(), ctx)
        XCTAssertTrue(b.sigVerify(key.pk, Data(), empty, ctx))
    }

    static func mldsaRefusals(_ b: PqBackend) throws {
        let key = try b.sigGenerate()
        XCTAssertThrowsError(try b.sigSign(key.seed, Data(), Data(count: 256))) {
            XCTAssertEqual($0 as? PqFailure, PqFailure("context must be at most 255 bytes"))
        }
        XCTAssertThrowsError(try b.sigSign(Data(count: 31), Data(), Data())) {
            XCTAssertEqual($0 as? PqFailure, PqFailure("seed must be 32 bytes"))
        }
        let sig = try b.sigSign(key.seed, Data(), Data(count: 255))
        XCTAssertTrue(b.sigVerify(key.pk, Data(), sig, Data(count: 255)))
        XCTAssertFalse(b.sigVerify(key.pk, Data(), sig, Data(count: 256)))
        XCTAssertFalse(b.sigVerify(key.pk.prefix(1951), Data(), sig, Data(count: 255)))
        XCTAssertFalse(b.sigVerify(key.pk, Data(), sig.prefix(3308), Data(count: 255)))
    }
}
