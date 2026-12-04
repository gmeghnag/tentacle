import CryptoKit
import Foundation
import XCTest

@testable import PqCore

/// `modules/tentacle-pq/ios/PqCore` — the iPhone's ML-KEM-768 / ML-DSA-65 on
/// CryptoKit (docs/feat/pq-ios-cryptokit.md, Tests 3) — against the SAME files the
/// TypeScript side reads: the NIST ACVP tables (the independent check) and the
/// cross-check fixtures Bun produced (interoperability). The reverse fixture
/// (`pq-crosscheck-cryptokit-v1.json`) is CryptoKit's own output; Bun and noble
/// read it in `packages/transport/test/pq-crosscheck.test.ts`.
@available(macOS 26.0, *)
final class PqCoreTests: XCTestCase {
    // MARK: - vectors

    private static let repoRoot = URL(fileURLWithPath: #filePath)
        .deletingLastPathComponent()  // PushCoreTests
        .deletingLastPathComponent()  // Tests
        .deletingLastPathComponent()  // PushCoreTests (package)
        .deletingLastPathComponent()  // native-tests
        .deletingLastPathComponent()  // mobile
        .deletingLastPathComponent()  // apps
        .deletingLastPathComponent()  // repo root

    private static func vectorURL(_ name: String) -> URL {
        repoRoot.appendingPathComponent("packages/transport/test/vectors/\(name).json")
    }

    private func vectors(_ name: String) throws -> [String: Any] {
        let data = try Data(contentsOf: Self.vectorURL(name))
        return try XCTUnwrap(JSONSerialization.jsonObject(with: data) as? [String: Any])
    }

    private func rows(_ name: String, _ group: String) throws -> [[String: Any]] {
        try XCTUnwrap(try vectors(name)[group] as? [[String: Any]])
    }

    private func bytes(_ row: [String: Any], _ field: String) throws -> Data {
        try XCTUnwrap(Self.data(hex: try XCTUnwrap(row[field] as? String)), field)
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

    /// Never a vacuous green: CryptoKit's ML-KEM / ML-DSA exist from macOS 26.
    override func setUpWithError() throws {
        XCTAssertTrue(PqSupport.cryptoKit, "PqCore needs macOS 26+ (CryptoKit ML-KEM / ML-DSA)")
    }

    // MARK: - ML-KEM-768 (FIPS 203)

    func testKemAcvpKeyGenDerivesEveryEk() throws {
        let table = try rows("mlkem768-acvp", "keyGen")
        XCTAssertEqual(table.count, 25)
        for row in table {
            let seed = try bytes(row, "d") + bytes(row, "z")
            XCTAssertEqual(
                Self.hex(try PqCore.kemPublicKey(seed: seed)), row["ek"] as? String,
                "keyGen tcId \(row["tcId"] ?? "?")")
        }
    }

    /// FIPS 203 §7.2: an `ek` with a coefficient ≥ q is refused before any
    /// encapsulation; a valid one encapsulates. 10 rows, 5 of each.
    func testKemEncapsulationKeyCheckRows() throws {
        let table = try rows("mlkem768-acvp", "encapsulationKeyCheck")
        XCTAssertEqual(table.count, 10)
        var refused = 0
        for row in table {
            let ek = try bytes(row, "ek")
            let passed = try XCTUnwrap(row["testPassed"] as? Bool)
            do {
                let sent = try PqCore.kemEncaps(ek: ek)
                XCTAssertTrue(passed, "tcId \(row["tcId"] ?? "?") must be refused")
                XCTAssertEqual(sent.ct.count, 1088)
                XCTAssertEqual(sent.ss.count, 32)
            } catch let failure as PqFailure {
                XCTAssertFalse(passed, "tcId \(row["tcId"] ?? "?") must encapsulate")
                XCTAssertEqual(failure.message, "ek failed the FIPS 203 encapsulation-key check")
                refused += 1
            }
        }
        XCTAssertEqual(refused, 5)
    }

    /// Bun's fixture: CryptoKit derives the same `ek` and decapsulates Bun's
    /// ciphertexts to Bun's secrets — including the implicit-rejection row.
    func testKemDecapsulatesBunsCrossCheckRows() throws {
        let core = PqCore()
        let table = try rows("pq-crosscheck-v1", "kem")
        XCTAssertEqual(table.count, 3)
        for (index, row) in table.enumerated() {
            let imported = try core.kemImport(seed: try bytes(row, "seed"))
            if let ek = row["ek"] as? String { XCTAssertEqual(Self.hex(imported.ek), ek) }
            let ss = try core.kemDecaps(handle: imported.handle, ct: try bytes(row, "ct"))
            XCTAssertEqual(Self.hex(ss), row["ss"] as? String, "kem[\(index)]")
        }
    }

    func testKemRoundTripThroughTheTable() throws {
        let core = PqCore()
        let pair = try core.kemKeygen()
        XCTAssertEqual(pair.ek.count, 1184)
        let sent = try PqCore.kemEncaps(ek: pair.ek)
        XCTAssertEqual(try core.kemDecaps(handle: pair.handle, ct: sent.ct), sent.ss)
        XCTAssertEqual(core.liveKeys, 0)
    }

    func testKemDecapsIsOneShot() throws {
        let core = PqCore()
        let pair = try core.kemKeygen()
        let sent = try PqCore.kemEncaps(ek: pair.ek)
        _ = try core.kemDecaps(handle: pair.handle, ct: sent.ct)
        XCTAssertThrowsError(try core.kemDecaps(handle: pair.handle, ct: sent.ct)) {
            XCTAssertEqual($0 as? PqFailure, PqFailure("unknown decapsulation key"))
        }
    }

    func testKemUnknownHandleIsRefused() throws {
        let core = PqCore()
        XCTAssertThrowsError(try core.kemDecaps(handle: "nope", ct: Data(count: 1088))) {
            XCTAssertEqual($0 as? PqFailure, PqFailure("unknown decapsulation key"))
        }
    }

    /// An abandoned handshake never decapsulates: the 33rd keygen evicts the oldest.
    func testKemTableEvictsTheOldestAt33() throws {
        let core = PqCore()
        var pairs: [(ek: Data, handle: String)] = []
        for _ in 0..<(PqCore.tableCapacity + 1) { pairs.append(try core.kemKeygen()) }
        XCTAssertEqual(PqCore.tableCapacity, 32)
        XCTAssertEqual(core.liveKeys, 32)
        let first = try XCTUnwrap(pairs.first)
        XCTAssertThrowsError(
            try core.kemDecaps(handle: first.handle, ct: try PqCore.kemEncaps(ek: first.ek).ct))
        let second = pairs[1]
        let sent = try PqCore.kemEncaps(ek: second.ek)
        XCTAssertEqual(try core.kemDecaps(handle: second.handle, ct: sent.ct), sent.ss)
    }

    /// Wrong lengths are refused by name, before CryptoKit sees them.
    func testKemLengthsAreChecked() throws {
        let core = PqCore()
        let pair = try core.kemKeygen()
        XCTAssertThrowsError(try PqCore.kemEncaps(ek: Data(count: 1183))) {
            XCTAssertEqual($0 as? PqFailure, PqFailure("ek must be 1184 bytes"))
        }
        XCTAssertThrowsError(try core.kemDecaps(handle: pair.handle, ct: Data(count: 1087))) {
            XCTAssertEqual($0 as? PqFailure, PqFailure("ct must be 1088 bytes"))
        }
        // A refused ct does not consume the key: the handshake can still finish.
        let sent = try PqCore.kemEncaps(ek: pair.ek)
        XCTAssertEqual(try core.kemDecaps(handle: pair.handle, ct: sent.ct), sent.ss)
    }

    /// Several computers dialled at once: 16 concurrent keygen → encaps → decaps.
    func testKemTableUnderConcurrency() throws {
        let core = PqCore()
        let lock = NSLock()
        var failures: [String] = []
        DispatchQueue.concurrentPerform(iterations: 16) { _ in
            do {
                let pair = try core.kemKeygen()
                let sent = try PqCore.kemEncaps(ek: pair.ek)
                if try core.kemDecaps(handle: pair.handle, ct: sent.ct) != sent.ss {
                    lock.withLock { failures.append("secret mismatch") }
                }
            } catch {
                lock.withLock { failures.append(String(describing: error)) }
            }
        }
        XCTAssertEqual(failures, [])
        XCTAssertEqual(core.liveKeys, 0)
    }

    // MARK: - ML-DSA-65 (FIPS 204)

    func testMldsaAcvpKeyGenDerivesEveryPk() throws {
        let table = try rows("mldsa65-acvp", "keyGen")
        XCTAssertEqual(table.count, 25)
        for row in table {
            XCTAssertEqual(
                Self.hex(try PqCore.sigPublicKey(seed: try bytes(row, "seed"))),
                row["pk"] as? String, "keyGen tcId \(row["tcId"] ?? "?")")
        }
    }

    func testMldsaAcvpSigVerRows() throws {
        let table = try rows("mldsa65-acvp", "sigVer")
        XCTAssertEqual(table.count, 15)
        for row in table {
            let verdict = PqCore.sigVerify(
                pk: try bytes(row, "pk"), message: try bytes(row, "message"),
                signature: try bytes(row, "signature"), context: try bytes(row, "context"))
            XCTAssertEqual(verdict, row["testPassed"] as? Bool, "sigVer tcId \(row["tcId"] ?? "?")")
        }
    }

    func testMldsaVerifiesBunsSignatureWithItsContextOnly() throws {
        let row = try XCTUnwrap(try vectors("pq-crosscheck-v1")["mldsa"] as? [String: Any])
        let context = Data(try XCTUnwrap(row["ctx"] as? String).utf8)
        XCTAssertEqual(Self.hex(try PqCore.sigPublicKey(seed: try bytes(row, "seed"))), row["pk"] as? String)
        let pk = try bytes(row, "pk")
        let msg = try bytes(row, "msg")
        let sig = try bytes(row, "sig")
        XCTAssertTrue(PqCore.sigVerify(pk: pk, message: msg, signature: sig, context: context))
        XCTAssertFalse(PqCore.sigVerify(pk: pk, message: msg, signature: sig, context: Data()))
    }

    func testMldsaSoftwareKeySignsWithTheContext() throws {
        let key = try PqCore.sigGenerate(preferSecureEnclave: false)
        XCTAssertEqual(key.keyStore, "software")
        XCTAssertEqual(key.pk.count, 1952)
        let msg = Data("tentacle".utf8)
        let ctx = Data("tentacle-e2e/4".utf8)
        let sig = try PqCore.sigSign(keyRef: key.keyRef, keyStore: key.keyStore, message: msg, context: ctx)
        XCTAssertEqual(sig.count, 3309)
        XCTAssertTrue(PqCore.sigVerify(pk: key.pk, message: msg, signature: sig, context: ctx))
        XCTAssertFalse(PqCore.sigVerify(pk: key.pk, message: msg, signature: sig, context: Data()))
    }

    func testMldsaSecureEnclaveKeySignsWithTheContext() throws {
        guard SecureEnclave.isAvailable else {
            throw XCTSkip("no Secure Enclave on \(ProcessInfo.processInfo.operatingSystemVersionString)")
        }
        let key = try PqCore.sigGenerate(preferSecureEnclave: true)
        XCTAssertEqual(key.keyStore, "secure-enclave")
        let msg = Data("tentacle".utf8)
        let ctx = Data("tentacle-e2e/4".utf8)
        let sig = try PqCore.sigSign(keyRef: key.keyRef, keyStore: key.keyStore, message: msg, context: ctx)
        XCTAssertTrue(PqCore.sigVerify(pk: key.pk, message: msg, signature: sig, context: ctx))
        XCTAssertFalse(PqCore.sigVerify(pk: key.pk, message: msg, signature: sig, context: Data()))
    }

    func testMldsaRefusesALongContextAndAnUnknownStore() throws {
        let key = try PqCore.sigGenerate(preferSecureEnclave: false)
        XCTAssertThrowsError(
            try PqCore.sigSign(keyRef: key.keyRef, keyStore: "software", message: Data(), context: Data(count: 256))
        ) { XCTAssertEqual($0 as? PqFailure, PqFailure("context must be at most 255 bytes")) }
        XCTAssertThrowsError(
            try PqCore.sigSign(keyRef: key.keyRef, keyStore: "keychain", message: Data(), context: Data())
        ) { XCTAssertEqual($0 as? PqFailure, PqFailure("unknown key store")) }
    }

    // MARK: - the reverse fixture (CryptoKit → Bun / noble)

    /// `pq-crosscheck-cryptokit-v1.json` is CryptoKit's own output: `kem[0]` is a
    /// CryptoKit encapsulation to `pq-crosscheck-v1.json` `kem[0].ek`, `mldsa` a
    /// CryptoKit signature with its seed. Set `TENTACLE_PQ_WRITE_FIXTURE=1` to
    /// regenerate it (then `bunx biome format --write` it); otherwise this checks
    /// the committed file still reads back on this side.
    func testCryptoKitCrossCheckFixture() throws {
        let url = Self.vectorURL("pq-crosscheck-cryptokit-v1")
        if ProcessInfo.processInfo.environment["TENTACLE_PQ_WRITE_FIXTURE"] == "1" {
            try writeFixture(to: url)
        }
        let fixture = try vectors("pq-crosscheck-cryptokit-v1")
        let kem = try XCTUnwrap((fixture["kem"] as? [[String: Any]])?.first)
        let bun = try XCTUnwrap(try rows("pq-crosscheck-v1", "kem").first)
        XCTAssertEqual(kem["seed"] as? String, bun["seed"] as? String)
        XCTAssertEqual(kem["ek"] as? String, bun["ek"] as? String)
        let core = PqCore()
        let imported = try core.kemImport(seed: try bytes(kem, "seed"))
        XCTAssertEqual(
            Self.hex(try core.kemDecaps(handle: imported.handle, ct: try bytes(kem, "ct"))),
            kem["ss"] as? String)
        let sig = try XCTUnwrap(fixture["mldsa"] as? [String: Any])
        XCTAssertTrue(
            PqCore.sigVerify(
                pk: try bytes(sig, "pk"), message: try bytes(sig, "msg"),
                signature: try bytes(sig, "sig"),
                context: Data(try XCTUnwrap(sig["ctx"] as? String).utf8)))
    }

    private func writeFixture(to url: URL) throws {
        let bunKem = try XCTUnwrap(try rows("pq-crosscheck-v1", "kem").first)
        let bunSig = try XCTUnwrap(try vectors("pq-crosscheck-v1")["mldsa"] as? [String: Any])
        let sent = try PqCore.kemEncaps(ek: try bytes(bunKem, "ek"))
        let ctx = try XCTUnwrap(bunSig["ctx"] as? String)
        let seed = try bytes(bunSig, "seed")
        let sig = try PqCore.sigSign(
            keyRef: seed, keyStore: "software", message: try bytes(bunSig, "msg"),
            context: Data(ctx.utf8))
        let fixture: [String: Any] = [
            "note":
                "CryptoKit (macOS 26+, PqCore) produced every random byte here; `pq-crosscheck.test.ts` checks it with Bun (BoringSSL) and noble. Encapsulation and ML-DSA signing are random, so ct, ss and sig are one run's.",
            "kem": [
                [
                    "note": "pq-crosscheck-v1.json kem[0]: CryptoKit's encapsulation to its ek",
                    "seed": try XCTUnwrap(bunKem["seed"] as? String),
                    "ek": try XCTUnwrap(bunKem["ek"] as? String),
                    "ct": Self.hex(sent.ct),
                    "ss": Self.hex(sent.ss),
                ]
            ],
            "mldsa": [
                "seed": Self.hex(seed),
                "pk": Self.hex(try PqCore.sigPublicKey(seed: seed)),
                "msg": try XCTUnwrap(bunSig["msg"] as? String),
                "ctx": ctx,
                "sig": Self.hex(sig),
            ],
        ]
        let data = try JSONSerialization.data(
            withJSONObject: fixture, options: [.prettyPrinted, .sortedKeys, .withoutEscapingSlashes])
        try data.write(to: url)
    }
}
