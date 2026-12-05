import Foundation
import XCTest

@testable import PqCore

/// `modules/tentacle-pq/ios/PqCore/AwsLcCore.swift` — the iPhone's ML-KEM-768 /
/// ML-DSA-65 on aws-lc for iOS 18–25 (docs/feat/pq-ios-awslc.md, Tests 1) —
/// linked from the macOS slice of the SAME xcframework the app ships. The same
/// `PqVectorRunner` loops as CryptoKit's `PqCoreTests`, plus what only aws-lc
/// can run (the NIST decapsulation rows, through the stable 2400-byte `dk`
/// import) and live cross-checks against CryptoKit in-process.
final class AwsLcCoreTests: XCTestCase {
    private typealias V = PqVectors
    private var backend: PqBackend { PqBackend.awsLc() }

    // MARK: - the shared vector loops

    func testKemAcvpKeyGenDerivesEveryEk() throws { try PqVectorRunner.kemAcvpKeyGen(backend) }
    func testKemEncapsulationKeyCheckRows() throws { try PqVectorRunner.kemEncapsulationKeyCheck(backend) }
    func testKemDecapsulatesBunsCrossCheckRows() throws { try PqVectorRunner.kemBunCrossCheck(backend) }
    func testKemDecapsulatesCryptoKitsFixture() throws { try PqVectorRunner.kemCryptoKitFixture(backend) }
    func testKemRoundTripThroughTheTable() throws { try PqVectorRunner.kemRoundTrip(backend) }
    func testKemDecapsIsOneShot() throws { try PqVectorRunner.kemOneShot(backend) }
    func testKemTableEvictsTheOldestAt33() throws { try PqVectorRunner.kemEvictsTheOldestAt33(backend) }
    func testKemLengthsAreChecked() throws { try PqVectorRunner.kemLengths(backend) }
    func testKemTableUnderConcurrency() throws { try PqVectorRunner.kemConcurrency(backend) }
    func testMldsaAcvpKeyGenDerivesEveryPk() throws { try PqVectorRunner.mldsaAcvpKeyGen(backend) }
    func testMldsaAcvpSigVerRows() throws { try PqVectorRunner.mldsaAcvpSigVer(backend) }
    func testMldsaVerifiesBunsSignatureWithItsContextOnly() throws {
        try PqVectorRunner.mldsaVerifiesFixture(backend, "pq-crosscheck-v1")
    }
    func testMldsaVerifiesCryptoKitsSignatureWithItsContextOnly() throws {
        try PqVectorRunner.mldsaVerifiesFixture(backend, "pq-crosscheck-cryptokit-v1")
    }
    func testMldsaSignsWithTheContext() throws { try PqVectorRunner.mldsaSignsWithTheContext(backend) }
    func testMldsaRefusals() throws { try PqVectorRunner.mldsaRefusals(backend) }

    // MARK: - aws-lc only

    /// keyGen also yields the expanded `dk` NIST lists (only aws-lc exposes it).
    func testKemAcvpKeyGenDerivesEveryDk() throws {
        let table = try V.rows("mlkem768-acvp", "keyGen")
        XCTAssertEqual(table.count, 25)
        for row in table {
            let pair = try AwsLcCore.kemKeyPair(seed: try V.bytes(row, "d") + V.bytes(row, "z"))
            XCTAssertEqual(V.hex(pair.dk), row["dk"] as? String, "keyGen tcId \(row["tcId"] ?? "?")")
        }
    }

    /// The 10 NIST decapsulation rows (2400-byte `dk`), which Bun and CryptoKit
    /// cannot run (they import only the 64-byte seed).
    func testKemAcvpDecapsulationRows() throws {
        let core = AwsLcCore()
        let table = try V.rows("mlkem768-acvp", "decapsulation")
        XCTAssertEqual(table.count, 10)
        for row in table {
            let handle = try core.kemImport(dk: try V.bytes(row, "dk"))
            XCTAssertEqual(
                V.hex(try core.kemDecaps(handle: handle, ct: try V.bytes(row, "c"))), row["k"] as? String,
                "decapsulation tcId \(row["tcId"] ?? "?")")
        }
        XCTAssertEqual(core.liveKeys, 0)
    }

    /// FIPS 203 §7.3's decapsulation-key check is NOT exposed by aws-lc's stable
    /// raw import at the pin (measured: all 10 rows import, the 5 `testPassed:
    /// false` ones too). Production never imports a `dk` (keygen is random and
    /// the key never leaves the table), so nothing relies on it; this pins the
    /// measured behaviour, so a future aws-lc that adds the check is noticed and
    /// the test turns into the real 5/5 split (docs/feat/pq-ios-awslc.md).
    func testKemDecapsulationKeyCheckIsNotExposedByTheStableImport() throws {
        let core = AwsLcCore()
        let table = try V.rows("mlkem768-acvp", "decapsulationKeyCheck")
        XCTAssertEqual(table.count, 10)
        XCTAssertEqual(table.filter { $0["testPassed"] as? Bool == false }.count, 5)
        for row in table {
            XCTAssertNoThrow(try core.kemImport(dk: try V.bytes(row, "dk")), "tcId \(row["tcId"] ?? "?")")
        }
    }

    func testKemImportRefusesAWrongLengthDk() throws {
        XCTAssertThrowsError(try AwsLcCore().kemImport(dk: Data(count: 2399))) {
            XCTAssertEqual($0 as? PqFailure, PqFailure("dk must be 2400 bytes"))
        }
    }

    /// O2: the signing key is the 32-byte seed, in software.
    func testMldsaKeyIsStoredAsItsSeed() throws {
        let key = try AwsLcCore.sigGenerate()
        XCTAssertEqual(key.keyStore, "software")
        XCTAssertEqual(key.keyRef.count, 32)
        XCTAssertEqual(try AwsLcCore.sigPublicKey(seed: key.keyRef), key.pk)
    }

    /// The Debug-only override reader: only the exact value counts.
    func testBackendOverrideReader() {
        XCTAssertEqual(AwsLcSupport.overrideValue(["TENTACLE_PQ_BACKEND": "aws-lc"]), "aws-lc")
        XCTAssertNil(AwsLcSupport.overrideValue([:]))
        XCTAssertNil(AwsLcSupport.overrideValue(["TENTACLE_PQ_BACKEND": "cryptokit"]))
        XCTAssertNil(AwsLcSupport.overrideValue(["TENTACLE_PQ_BACKEND": "AWS-LC"]))
        XCTAssertNil(AwsLcSupport.overrideValue(["TENTACLE_PQ_BACKEND": "aws-lc "]))
    }

    // MARK: - live cross-checks with CryptoKit (macOS 26+)

    func testLiveKemBothWaysWithCryptoKit() throws {
        guard #available(macOS 26.0, *) else { throw XCTSkip("CryptoKit ML-KEM needs macOS 26") }
        let aws = AwsLcCore()
        let ck = PqCore()
        let awsPair = try aws.kemKeygen()
        let toAws = try PqCore.kemEncaps(ek: awsPair.ek)
        XCTAssertEqual(try aws.kemDecaps(handle: awsPair.handle, ct: toAws.ct), toAws.ss)
        let ckPair = try ck.kemKeygen()
        let toCk = try AwsLcCore.kemEncaps(ek: ckPair.ek)
        XCTAssertEqual(try ck.kemDecaps(handle: ckPair.handle, ct: toCk.ct), toCk.ss)
    }

    func testLiveMldsaBothWaysWithCryptoKit() throws {
        guard #available(macOS 26.0, *) else { throw XCTSkip("CryptoKit ML-DSA needs macOS 26") }
        let msg = Data("tentacle".utf8)
        let ctx = Data("tentacle-e2e/4 initiator".utf8)
        let aws = try AwsLcCore.sigGenerate()
        let awsSig = try AwsLcCore.sigSign(keyRef: aws.keyRef, message: msg, context: ctx)
        XCTAssertTrue(PqCore.sigVerify(pk: aws.pk, message: msg, signature: awsSig, context: ctx))
        XCTAssertFalse(PqCore.sigVerify(pk: aws.pk, message: msg, signature: awsSig, context: Data()))
        let ck = try PqCore.sigGenerate(preferSecureEnclave: false)
        let ckSig = try PqCore.sigSign(keyRef: ck.keyRef, keyStore: "software", message: msg, context: ctx)
        XCTAssertTrue(AwsLcCore.sigVerify(pk: ck.pk, message: msg, signature: ckSig, context: ctx))
        XCTAssertFalse(AwsLcCore.sigVerify(pk: ck.pk, message: msg, signature: ckSig, context: Data()))
        // The same seed gives the same pk on both.
        XCTAssertEqual(try AwsLcCore.sigPublicKey(seed: ck.keyRef), ck.pk)
    }
}
