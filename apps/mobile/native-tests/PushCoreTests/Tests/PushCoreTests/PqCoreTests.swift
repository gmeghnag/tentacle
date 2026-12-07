import CryptoKit
import Foundation
import XCTest

@testable import PqCore

/// `modules/tentacle-pq/ios/PqCore` — the iPhone's ML-KEM-768 / ML-DSA-65 on
/// CryptoKit (docs/feat/pq-ios-cryptokit.md, Tests 3) — against the SAME files the
/// TypeScript side reads: the NIST ACVP tables (the independent check) and the
/// cross-check fixtures Bun produced (interoperability). The loops are
/// `PqVectorRunner`'s, shared with `AwsLcCoreTests` (docs/feat/pq-ios-awslc.md).
/// The reverse fixture (`pq-crosscheck-cryptokit-v1.json`) is CryptoKit's own
/// output; Bun and noble read it in `packages/transport/test/pq-crosscheck.test.ts`.
@available(macOS 26.0, *)
final class PqCoreTests: XCTestCase {
    private typealias V = PqVectors
    private var backend: PqBackend { PqBackend.cryptoKit() }

    /// Never a vacuous green: CryptoKit's ML-KEM / ML-DSA exist from macOS 26.
    override func setUpWithError() throws {
        XCTAssertTrue(PqSupport.cryptoKit, "PqCore needs macOS 26+ (CryptoKit ML-KEM / ML-DSA)")
    }

    // MARK: - ML-KEM-768 (FIPS 203)

    func testKemAcvpKeyGenDerivesEveryEk() throws { try PqVectorRunner.kemAcvpKeyGen(backend) }
    func testKemEncapsulationKeyCheckRows() throws { try PqVectorRunner.kemEncapsulationKeyCheck(backend) }
    func testKemDecapsulatesBunsCrossCheckRows() throws { try PqVectorRunner.kemBunCrossCheck(backend) }
    func testKemRoundTripThroughTheTable() throws { try PqVectorRunner.kemRoundTrip(backend) }
    func testKemDecapsIsOneShot() throws { try PqVectorRunner.kemOneShot(backend) }
    func testKemTableEvictsTheOldestAt33() throws { try PqVectorRunner.kemEvictsTheOldestAt33(backend) }
    func testKemLengthsAreChecked() throws { try PqVectorRunner.kemLengths(backend) }
    func testKemTableUnderConcurrency() throws { try PqVectorRunner.kemConcurrency(backend) }

    // MARK: - ML-DSA-65 (FIPS 204)

    func testMldsaAcvpKeyGenDerivesEveryPk() throws { try PqVectorRunner.mldsaAcvpKeyGen(backend) }
    func testMldsaAcvpSigVerRows() throws { try PqVectorRunner.mldsaAcvpSigVer(backend) }
    func testMldsaVerifiesBunsSignatureWithItsContextOnly() throws {
        try PqVectorRunner.mldsaVerifiesFixture(backend, "pq-crosscheck-v1")
    }
    func testMldsaSoftwareKeySignsWithTheContext() throws {
        try PqVectorRunner.mldsaSignsWithTheContext(backend)
        XCTAssertEqual(try PqCore.sigGenerate(preferSecureEnclave: false).keyStore, "software")
    }
    func testMldsaRefusals() throws { try PqVectorRunner.mldsaRefusals(backend) }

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

    func testMldsaRefusesAnUnknownStore() throws {
        let key = try PqCore.sigGenerate(preferSecureEnclave: false)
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
        let url = V.url("pq-crosscheck-cryptokit-v1")
        if ProcessInfo.processInfo.environment["TENTACLE_PQ_WRITE_FIXTURE"] == "1" {
            try writeFixture(to: url)
        }
        try PqVectorRunner.kemCryptoKitFixture(backend)
        try PqVectorRunner.mldsaVerifiesFixture(backend, "pq-crosscheck-cryptokit-v1")
    }

    private func writeFixture(to url: URL) throws {
        let bunKem = try XCTUnwrap(try V.rows("pq-crosscheck-v1", "kem").first)
        let bunSig = try XCTUnwrap(try V.file("pq-crosscheck-v1")["mldsa"] as? [String: Any])
        let sent = try PqCore.kemEncaps(ek: try V.bytes(bunKem, "ek"))
        let ctx = try XCTUnwrap(bunSig["ctx"] as? String)
        let seed = try V.bytes(bunSig, "seed")
        let sig = try PqCore.sigSign(
            keyRef: seed, keyStore: "software", message: try V.bytes(bunSig, "msg"),
            context: Data(ctx.utf8))
        let fixture: [String: Any] = [
            "note":
                "CryptoKit (macOS 26+, PqCore) produced every random byte here; `pq-crosscheck.test.ts` checks it with Bun (BoringSSL) and noble. Encapsulation and ML-DSA signing are random, so ct, ss and sig are one run's.",
            "kem": [
                [
                    "note": "pq-crosscheck-v1.json kem[0]: CryptoKit's encapsulation to its ek",
                    "seed": try XCTUnwrap(bunKem["seed"] as? String),
                    "ek": try XCTUnwrap(bunKem["ek"] as? String),
                    "ct": V.hex(sent.ct),
                    "ss": V.hex(sent.ss),
                ]
            ],
            "mldsa": [
                "seed": V.hex(seed),
                "pk": V.hex(try PqCore.sigPublicKey(seed: seed)),
                "msg": try XCTUnwrap(bunSig["msg"] as? String),
                "ctx": ctx,
                "sig": V.hex(sig),
            ],
        ]
        let data = try JSONSerialization.data(
            withJSONObject: fixture, options: [.prettyPrinted, .sortedKeys, .withoutEscapingSlashes])
        try data.write(to: url)
    }
}
