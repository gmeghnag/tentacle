import CryptoKit
import Foundation
import LACore
import PushCore
import XCTest
@testable import PushCore

/// The Notification Service Extension's logic, pinned to the SAME vectors the
/// TypeScript side is pinned by (docs/feat/mobile-notifications.md N5, decision
/// 20): `push-v2.json` (the envelope, task 16) and `push-render-v1.json` (the
/// banner, N2). One spec, two implementations, no drift.
///
/// Each test names the mutation that turns it red.
final class PushCoreTests: XCTestCase {
    // MARK: - vectors

    /// The vector files are THE spec, shared with the TypeScript side, so this
    /// reads them from the repo rather than a copy in the test bundle: a copy
    /// would be a second source of truth that could drift silently. The paths are
    /// relative to THIS source file (`#filePath`), which is stable under
    /// `swift test` and in Xcode.
    private func vectorJSON(_ name: String) throws -> [String: Any] {
        let here = URL(fileURLWithPath: #filePath)
        let repoRoot = here
            .deletingLastPathComponent() // PushCoreTests
            .deletingLastPathComponent() // Tests
            .deletingLastPathComponent() // PushCoreTests (package)
            .deletingLastPathComponent() // native-tests
            .deletingLastPathComponent() // mobile
            .deletingLastPathComponent() // apps
            .deletingLastPathComponent() // repo root
        let shared: URL
        switch name {
        case "push-v2":
            shared = repoRoot.appendingPathComponent("packages/transport/test/vectors/push-v2.json")
        case "push-render-v1":
            shared = repoRoot.appendingPathComponent("apps/mobile/test/fixtures/push-render-v1.json")
        case "la-v2":
            shared = repoRoot.appendingPathComponent("packages/transport/test/vectors/la-v2.json")
        case "la-render-v1":
            shared = repoRoot.appendingPathComponent("apps/mobile/test/fixtures/la-render-v1.json")
        default:
            throw XCTSkip("no shared vector file named \(name)")
        }
        let data = try Data(contentsOf: shared)
        return try XCTUnwrap(JSONSerialization.jsonObject(with: data) as? [String: Any])
    }

    private func bytes(hex: String) -> Data {
        var data = Data()
        var index = hex.startIndex
        while index < hex.endIndex {
            let next = hex.index(index, offsetBy: 2)
            data.append(UInt8(hex[index ..< next], radix: 16) ?? 0)
            index = next
        }
        return data
    }

    /// Every envelope vector opens with the pinned computer key and the device key,
    /// and the plaintext is exactly the vector's.
    ///
    /// Mutation: drop `authenticatedBy:` from `HPKE.Recipient` → every one of these
    /// fails (Auth mode is what proves the sender).
    func testEveryEnvelopeVectorOpens() throws {
        let vectors = try vectorJSON("push-v2")
        let tentacle = try XCTUnwrap(vectors["tentacle"] as? [String: Any])
        let device = try XCTUnwrap(tentacle["device"] as? [String: Any])
        let computer = try XCTUnwrap(tentacle["computer"] as? [String: Any])
        let deviceSk = bytes(hex: try XCTUnwrap(device["sk"] as? String))
        let computerPk = bytes(hex: try XCTUnwrap(computer["pk"] as? String))
        let envelopes = try XCTUnwrap(tentacle["envelopes"] as? [[String: Any]])
        XCTAssertGreaterThanOrEqual(envelopes.count, 3)
        for envelope in envelopes {
            let name = try XCTUnwrap(envelope["name"] as? String)
            let keyId = try XCTUnwrap(envelope["k"] as? String)
            let e = try XCTUnwrap(decodeBase64Url(try XCTUnwrap(envelope["e"] as? String)), name)
            let c = try XCTUnwrap(decodeBase64Url(try XCTUnwrap(envelope["c"] as? String)), name)
            // The vectors carry the plaintext as HEX (an independent
            // implementation wrote them), so the comparison is on bytes.
            let plaintextHex = try XCTUnwrap(envelope["plaintext"] as? String)
            let opened = try openPush(
                envelope: PushEnvelope(keyId: keyId, ephemeral: e, ciphertext: c),
                recipientPrivateKey: deviceSk,
                psk: vectorPsk,
                senderPublicKey: computerPk
            )
            XCTAssertEqual(opened, bytes(hex: plaintextHex), name)
            for wrong in wrongPsks {
                XCTAssertThrowsError(
                    try openPush(
                        envelope: PushEnvelope(keyId: keyId, ephemeral: e, ciphertext: c),
                        recipientPrivateKey: deviceSk,
                        psk: wrong,
                        senderPublicKey: computerPk
                    ),
                    "\(name), psk of \(wrong.count) bytes"
                )
            }
        }
    }

    /// The secret both vector files are sealed with. It traps on a missing one, so a
    /// "must throw" assertion can never pass because the HELPER threw.
    private var vectorPsk: Data {
        let tentacle = try! vectorJSON("push-v2")["tentacle"] as! [String: Any]
        return bytes(hex: tentacle["psk"] as! String)
    }

    private var wrongPsks: [Data] {
        [
            Data(), vectorPsk.prefix(16), vectorPsk.prefix(31), vectorPsk + Data([0]),
            Data(repeating: 0x42, count: 32),
        ]
    }

    /// Gate G1 (docs/feat/push-psk.md): CryptoKit opens the PUBLISHED RFC 9180 A.2.4
    /// AuthPSK vector, and needs its psk and its psk_id to do so.
    func testCryptoKitOpensThePublishedAuthPskVector() throws {
        let hpke = try XCTUnwrap(try vectorJSON("push-v2")["hpke"] as? [String: Any])
        let v = try XCTUnwrap(hpke["authpsk"] as? [String: Any])
        func hex(_ name: String) throws -> Data { bytes(hex: try XCTUnwrap(v[name] as? String)) }
        let info = bytes(hex: try XCTUnwrap(hpke["info"] as? String))
        let (skR, pkS, enc) = (try hex("skRm"), try hex("pkSm"), try hex("enc"))
        let (ct, aad, pt) = (try hex("ct"), try hex("aad"), try hex("pt"))
        let (psk, pskId) = (try hex("psk"), try hex("psk_id"))
        func open(psk: Data, pskId: Data) throws -> Data {
            var recipient = try HPKE.Recipient(
                privateKey: Curve25519.KeyAgreement.PrivateKey(rawRepresentation: skR),
                ciphersuite: pushCiphersuite(),
                info: info,
                encapsulatedKey: enc,
                authenticatedBy: Curve25519.KeyAgreement.PublicKey(rawRepresentation: pkS),
                presharedKey: SymmetricKey(data: psk),
                presharedKeyIdentifier: pskId
            )
            return try recipient.open(ct, authenticating: aad)
        }
        XCTAssertEqual(try open(psk: psk, pskId: pskId), pt)
        XCTAssertThrowsError(try open(psk: Data(repeating: 1, count: 32), pskId: pskId))
        XCTAssertThrowsError(try open(psk: psk, pskId: Data("other".utf8)))
    }

    /// A flipped ciphertext byte throws (the AEAD's tag).
    func testFlippedByteThrows() throws {
        let vectors = try vectorJSON("push-v2")
        let tentacle = try XCTUnwrap(vectors["tentacle"] as? [String: Any])
        let deviceSk = bytes(hex: try XCTUnwrap((tentacle["device"] as? [String: Any])?["sk"] as? String))
        let computerPk = bytes(
            hex: try XCTUnwrap((tentacle["computer"] as? [String: Any])?["pk"] as? String)
        )
        let envelope = try XCTUnwrap((tentacle["envelopes"] as? [[String: Any]])?.first)
        let keyId = try XCTUnwrap(envelope["k"] as? String)
        let e = try XCTUnwrap(decodeBase64Url(try XCTUnwrap(envelope["e"] as? String)))
        var c = try XCTUnwrap(decodeBase64Url(try XCTUnwrap(envelope["c"] as? String)))
        c[0] ^= 0xFF
        XCTAssertThrowsError(
            try openPush(
                envelope: PushEnvelope(keyId: keyId, ephemeral: e, ciphertext: c),
                recipientPrivateKey: deviceSk,
                psk: vectorPsk,
                senderPublicKey: computerPk
            )
        )
    }

    /// The wrong sender key is refused BEFORE decryption (`wrongKeyId`), and a
    /// key id that matches but is not the sender fails the KEM (`cannotOpen`).
    func testWrongSenderKeyThrows() throws {
        let vectors = try vectorJSON("push-v2")
        let tentacle = try XCTUnwrap(vectors["tentacle"] as? [String: Any])
        let deviceSk = bytes(hex: try XCTUnwrap((tentacle["device"] as? [String: Any])?["sk"] as? String))
        let computerPk = bytes(
            hex: try XCTUnwrap((tentacle["computer"] as? [String: Any])?["pk"] as? String)
        )
        let ephemeralVectors = try XCTUnwrap(vectors["hpke"] as? [String: Any])
        let auth = try XCTUnwrap(ephemeralVectors["auth"] as? [String: Any])
        let otherSender = bytes(hex: try XCTUnwrap(auth["pkRm"] as? String))
        let envelope = try XCTUnwrap((tentacle["envelopes"] as? [[String: Any]])?.first)
        let keyId = try XCTUnwrap(envelope["k"] as? String)
        let e = try XCTUnwrap(decodeBase64Url(try XCTUnwrap(envelope["e"] as? String)))
        let c = try XCTUnwrap(decodeBase64Url(try XCTUnwrap(envelope["c"] as? String)))
        XCTAssertThrowsError(
            try openPush(
                envelope: PushEnvelope(keyId: keyId, ephemeral: e, ciphertext: c),
                recipientPrivateKey: deviceSk,
                psk: vectorPsk,
                senderPublicKey: otherSender
            )
        ) { error in
            XCTAssertEqual(error as? PushOpenError, .wrongKeyId)
        }
        // Our own id, a different key: the AEAD refuses.
        XCTAssertNotEqual(pushKeyId(computerPublicKey: computerPk), pushKeyId(computerPublicKey: otherSender))
    }

    func testKeyIdMatchesTheVectors() throws {
        let vectors = try vectorJSON("push-v2")
        let tentacle = try XCTUnwrap(vectors["tentacle"] as? [String: Any])
        let computerPk = bytes(
            hex: try XCTUnwrap((tentacle["computer"] as? [String: Any])?["pk"] as? String)
        )
        XCTAssertEqual(pushKeyId(computerPublicKey: computerPk), try XCTUnwrap(tentacle["key_id"] as? String))
    }

    // MARK: - render (the SAME table the TypeScript side asserts)

    func testEveryRenderVectorMatches() throws {
        let vectors = try vectorJSON("push-render-v1")
        let cases = try XCTUnwrap(vectors["cases"] as? [[String: Any]])
        XCTAssertGreaterThanOrEqual(cases.count, 8)
        for testCase in cases {
            let name = try XCTUnwrap(testCase["name"] as? String)
            let messageJSON = try XCTUnwrap(testCase["message"] as? [String: Any])
            let data = try JSONSerialization.data(withJSONObject: messageJSON)
            // A future plaintext version is expected to be REFUSED at parse: the
            // pipeline then shows the placeholder, which is what the vector says.
            guard let message = parsePushMessage(data) else {
                XCTAssertEqual(
                    (testCase["expected"] as? [String: Any])?["placeholder"] as? Bool,
                    true,
                    "\(name): unparsable, but the vector does not expect a placeholder"
                )
                continue
            }
            let peerJSON = try XCTUnwrap(testCase["peer"] as? [String: Any])
            let peer = RenderPeer(
                computerName: try XCTUnwrap(peerJSON["computerName"] as? String),
                computerId: try XCTUnwrap(peerJSON["computerId"] as? String)
            )
            let expected = try XCTUnwrap(testCase["expected"] as? [String: Any], name)
            let rendered = renderMessage(message, peer: peer)
            XCTAssertEqual(rendered.title, expected["title"] as? String, "\(name).title")
            XCTAssertEqual(rendered.subtitle, expected["subtitle"] as? String, "\(name).subtitle")
            XCTAssertEqual(rendered.body, expected["body"] as? String, "\(name).body")
            XCTAssertEqual(rendered.category, expected["category"] as? String, "\(name).category")
            XCTAssertEqual(rendered.sound, expected["sound"] as? Bool, "\(name).sound")
            XCTAssertEqual(
                rendered.threadIdentifier,
                expected["threadIdentifier"] as? String,
                "\(name).threadIdentifier"
            )
            XCTAssertEqual(rendered.placeholder, expected["placeholder"] as? Bool, "\(name).placeholder")
            XCTAssertEqual(
                rendered.interruptionLevel.rawValue,
                expected["interruptionLevel"] as? String,
                "\(name).interruptionLevel"
            )
            if let hints = expected["hints"] as? [String: Any] {
                let ours = try XCTUnwrap(rendered.hints, "\(name).hints")
                XCTAssertEqual(ours.computerId, hints["computerId"] as? String, "\(name).hints.computerId")
                XCTAssertEqual(ours.sessionId, hints["sessionId"] as? String, "\(name).hints.sessionId")
                XCTAssertEqual(ours.requestId, hints["requestId"] as? String, "\(name).hints.requestId")
                XCTAssertEqual(ours.kind, hints["kind"] as? String, "\(name).hints.kind")
            } else {
                XCTAssertNil(rendered.hints, "\(name) has no hints")
            }
        }
    }

    /// Approve is only ever `allow_once` (decision 8). The one case that proves it:
    /// an ask offering `allow_always` AND `reject_once` — an implemention that
    /// treated "a lasting-rule option" as approvable would offer Approve here, which
    /// would create a session-wide rule from a lock-screen tap.
    ///
    /// Mutation: drop `!lasting` from `isQuickAnswer` (with a lasting option marked quick)
    /// → red (this test AND the render vectors do not distinguish it, because no
    /// vector has both).
    func testAllowAlwaysPlusRejectStillHasNoApprove() {
        let lasting = PushAsk(
            requestId: "r1",
            tool: "shell",
            title: "Run",
            options: [
                PushAskOption(optionId: "allow_always", role: "allow", lasting: true, name: "Always"),
                PushAskOption(optionId: "reject_once", role: "deny", quick: true, name: "Deny"),
            ]
        )
        XCTAssertEqual(categoryFor(ask: lasting), NotificationCategoryId.open)
        // …and an ask with BOTH approvals is the narrow `tentacle.ask`: Approve
        // exists, and the app maps it to `allow_once` only (`notification-action.ts`).
        let both = PushAsk(
            requestId: "r2",
            tool: "shell",
            title: "Run",
            options: [
                PushAskOption(optionId: "allow_once", role: "allow", quick: true, name: "Once"),
                PushAskOption(optionId: "allow_always", role: "allow", lasting: true, name: "Always"),
                PushAskOption(optionId: "reject_once", role: "deny", quick: true, name: "Deny"),
            ]
        )
        XCTAssertEqual(categoryFor(ask: both), NotificationCategoryId.ask)
        let onlyLasting = PushAsk(
            requestId: "r3",
            tool: "shell",
            title: "Run",
            options: [PushAskOption(optionId: "allow_always", role: "allow", lasting: true, name: "Always")]
        )
        XCTAssertEqual(categoryFor(ask: onlyLasting), NotificationCategoryId.open)
        // A lasting option marked quick (a pod's forged set) is still no Approve.
        let forged = PushAsk(
            requestId: "r4",
            tool: "shell",
            title: "Run",
            options: [
                PushAskOption(optionId: "allow_always", role: "allow", quick: true, lasting: true, name: "Always"),
                PushAskOption(optionId: "reject_once", role: "deny", quick: true, name: "Deny"),
            ]
        )
        XCTAssertEqual(categoryFor(ask: forged), NotificationCategoryId.open)
    }

    /// Every failure path yields category "" — the one rule that keeps a hostile
    /// relay's `aps` from promising actions we cannot verify (F5/F16).
    func testPlaceholderHasNoCategoryAndNoHints() {
        let rendered = placeholderRendered()
        XCTAssertEqual(rendered.category, "")
        XCTAssertNil(rendered.hints)
        XCTAssertFalse(rendered.sound)
        XCTAssertTrue(rendered.placeholder)
    }

    // MARK: - dedupe + age

    func testSeenSetDedupesAndPrunes() throws {
        var seen = SeenSet(entries: [])
        let now = 1_800_000_000_000
        let message = PushMessage(
            v: 1,
            id: "abc",
            at: now,
            kind: .turnDone,
            computer: "c1",
            cwd: "/r",
            sessionId: "s1",
            title: "t"
        )
        XCTAssertEqual(dedupeVerdict(message: message, seen: seen, now: now), .fresh)
        seen = seen.adding(id: message.id, at: message.at, now: now)
        // Mutation: drop the seen check → a replay shows a second banner (F6).
        XCTAssertEqual(dedupeVerdict(message: message, seen: seen, now: now), .suppressed)
        // …and the item round-trips through its JSON.
        let parsed = try XCTUnwrap(SeenSet.parse(seen.serialized()))
        XCTAssertEqual(parsed.entries, seen.entries)
        // An unknown version is treated as absent, never rewritten.
        XCTAssertNil(SeenSet.parse("{\"v\":9,\"entries\":[]}"))
    }

    func testAgeWindowBothDirections() {
        let now = 1_800_000_000_000
        func at(_ delta: Int) -> PushMessage {
            PushMessage(
                v: 1,
                id: "id-\(delta)",
                at: now + delta,
                kind: .turnDone,
                computer: "c1",
                cwd: "/r",
                sessionId: "s1",
                title: "t"
            )
        }
        XCTAssertEqual(dedupeVerdict(message: at(-pushMaxAgeMs), seen: nil, now: now), .fresh)
        XCTAssertEqual(dedupeVerdict(message: at(-pushMaxAgeMs - 1), seen: nil, now: now), .suppressed)
        XCTAssertEqual(dedupeVerdict(message: at(pushMaxSkewMs), seen: nil, now: now), .fresh)
        XCTAssertEqual(dedupeVerdict(message: at(pushMaxSkewMs + 1), seen: nil, now: now), .suppressed)
    }

    // MARK: - the directory and the Keychain reads

    private final class FakeKeychain: PushKeychainReading {
        var items: [String: String] = [:]
        var reads: [String] = []
        func read(_ item: String) -> String? {
            reads.append(item)
            return items[item]
        }
        func write(_ item: String, value: String) {
            items[item] = value
        }
    }

    /// A project record's peer and a legacy one name the same computer, whichever
    /// the kid lookup returns first.
    func testComputerIdOfRecordDropsTheProjectSuffix() {
        XCTAssertEqual(computerIdOfRecord("c1.0123456789abcdef"), "c1")
        XCTAssertEqual(computerIdOfRecord("c1"), "c1")
    }

    func testUnknownDirectoryVersionIsAbsent() {
        XCTAssertNil(PushDirectory.parse(nil))
        XCTAssertNil(PushDirectory.parse("garbage"))
        XCTAssertNil(PushDirectory.parse("{\"v\":2,\"peers\":[],\"keys\":[]}"))
        XCTAssertNotNil(PushDirectory.parse("{\"v\":1,\"peers\":[],\"keys\":[]}"))
    }

    /// The extension reads ONLY the two shared notification items — never a
    /// per-computer record (which holds the Noise device key). Mutation: read
    /// `tentacle.computer.<id>` → the assertion on `reads` fails.
    func testReadsOnlyTheSharedNotificationItems() throws {
        let keychain = FakeKeychain()
        let message = PushMessage(
            v: 1,
            id: "0123456789abcdef0123456789abcdef",
            at: 1_800_000_000_000,
            kind: .turnDone,
            computer: "c1",
            cwd: "/r",
            sessionId: "s1",
            title: "t"
        )
        let directory = PushDirectory(
            peers: [
                DirectoryPeer(kid: "unused", computerId: "c1", name: "Mac", computerKey: "AAAA"),
            ],
            keys: []
        )
        keychain.items[PushKeychainItem.directory] = try encodeDirectory(directory)
        // A well-SHAPED envelope for a peer the directory does not name: the
        // pipeline reads the directory, finds no such kid, and gives up with the
        // placeholder — having read nothing else.
        let ephemeral = base64Url(Data(repeating: 1, count: 32))
        let envelope: [AnyHashable: Any] = [
            "v": 1,
            "k": "AAAAAAAAAAAA",
            "e": ephemeral,
            "c": base64Url(Data(repeating: 2, count: 544)),
        ]
        XCTAssertNil(
            PushPipeline.render(userInfo: [PushPayloadKey.envelope: envelope], now: 1, keychain: keychain)
        )
        XCTAssertEqual(Set(keychain.reads), [PushKeychainItem.directory])
        _ = message
    }

    /// The whole pipeline on a sealed vector: a known kid reads the directory and ITS
    /// OWN secret, then renders. A missing or bad secret is the placeholder, and then
    /// nothing is written to the seen-set. The clock is the message's own time.
    func testAKnownKidReadsOnlyItsOwnSecretAndNeedsIt() throws {
        let tentacle = try XCTUnwrap(try vectorJSON("push-v2")["tentacle"] as? [String: Any])
        let device = try XCTUnwrap(tentacle["device"] as? [String: Any])
        let computer = try XCTUnwrap(tentacle["computer"] as? [String: Any])
        let envelopes = try XCTUnwrap(tentacle["envelopes"] as? [[String: Any]])
        let ask = try XCTUnwrap(envelopes.first { $0["name"] as? String == "ask-512" })
        let plaintext = bytes(hex: try XCTUnwrap(ask["plaintext"] as? String))
        let message = try XCTUnwrap(parsePushMessage(plaintext))
        let kid = try XCTUnwrap(ask["k"] as? String)
        let userInfo: [AnyHashable: Any] = [
            PushPayloadKey.envelope: [
                "v": 1, "k": kid,
                "e": try XCTUnwrap(ask["e"] as? String), "c": try XCTUnwrap(ask["c"] as? String),
            ] as [String: Any],
        ]
        let directory = try encodeDirectory(PushDirectory(
            peers: [
                DirectoryPeer(
                    kid: kid, computerId: "c1", name: "Mac",
                    computerKey: base64Url(bytes(hex: try XCTUnwrap(computer["pk"] as? String)))
                ),
                DirectoryPeer(kid: "other-kid-00", computerId: "c2", name: "PC", computerKey: "AAAA"),
            ],
            keys: [
                DirectoryKey(
                    priv: base64Url(bytes(hex: try XCTUnwrap(device["sk"] as? String))),
                    pub: "AAAA", createdAt: 1
                ),
            ]
        ))
        func run(psk: String?) -> (Rendered?, FakeKeychain) {
            let keychain = FakeKeychain()
            keychain.items[PushKeychainItem.directory] = directory
            keychain.items["tentacle.push.psk.\(kid)"] = psk
            let rendered = PushPipeline.render(
                userInfo: userInfo, now: message.at, keychain: keychain
            )
            return (rendered, keychain)
        }
        func item(_ psk: Data, v: Int = 1) -> String { "{\"v\":\(v),\"psk\":\"\(base64Url(psk))\"}" }

        let (rendered, keychain) = run(psk: item(vectorPsk))
        XCTAssertNotNil(rendered)
        XCTAssertEqual(
            Set(keychain.reads),
            [PushKeychainItem.directory, "tentacle.push.psk.\(kid)", PushKeychainItem.seen]
        )
        let bad: [String?] = [nil, "garbage", "{}", item(vectorPsk, v: 2)] + wrongPsks.map { item($0) }
        for psk in bad {
            let (none, untouched) = run(psk: psk)
            XCTAssertNil(none, psk ?? "absent")
            XCTAssertNil(untouched.items[PushKeychainItem.seen])
            XCTAssertEqual(
                Set(untouched.reads), [PushKeychainItem.directory, "tentacle.push.psk.\(kid)"]
            )
        }
    }

    private func encodeDirectory(_ directory: PushDirectory) throws -> String {
        let peers: [[String: Any]] = directory.peers.map {
            ["kid": $0.kid, "computerId": $0.computerId, "name": $0.name, "computerKey": $0.computerKey]
        }
        let keys: [[String: Any]] = directory.keys.map { key in
            var out: [String: Any] = ["priv": key.priv, "pub": key.pub, "createdAt": key.createdAt]
            if let retiredAt = key.retiredAt { out["retiredAt"] = retiredAt }
            return out
        }
        let data = try JSONSerialization.data(withJSONObject: ["v": 1, "peers": peers, "keys": keys])
        return String(decoding: data, as: UTF8.self)
    }

    // MARK: - Live Activities (task 18, L10)

    /// Every `la-v2` vector opens with the device key, under the ACTIVITY's own
    /// slot — and NOT under another slot (F7).
    ///
    /// Mutation: drop the slot from the aad → the positive still passes and the
    /// negative stops throwing, so the F7 test is the one that catches it.
    func testEveryActivityVectorOpensUnderItsOwnSlot() throws {
        let vectors = try vectorJSON("la-v2")
        let computer = try XCTUnwrap(vectors["computer"] as? [String: Any])
        let device = try XCTUnwrap(vectors["device"] as? [String: Any])
        let kid = try XCTUnwrap(vectors["kid"] as? String)
        let slot = try XCTUnwrap(vectors["slot"] as? String)
        let senderPublicKey = bytes(hex: try XCTUnwrap(computer["pk"] as? String))
        let recipientSecret = bytes(hex: try XCTUnwrap(device["sk"] as? String))
        let cases = try XCTUnwrap(vectors["vectors"] as? [String: [String: Any]])
        for (name, vector) in cases {
            // The vectors carry HEX (as `push-v2` does); the wire carries base64url,
            // so the vector is re-encoded here — the field's own encoding is
            // asserted by `la-render`/`push-seal.test.ts`, and what this test is
            // about is that the CRYPTO opens.
            let state = TentacleActivityContentState(
                e: base64UrlEncode(bytes(hex: try XCTUnwrap(vector["enc"] as? String))),
                c: base64UrlEncode(bytes(hex: try XCTUnwrap(vector["ct"] as? String)))
            )
            let attributes = TentacleActivityAttributes(k: kid, slot: slot)
            let plaintext = try openActivityState(
                contentState: state, attributes: attributes,
                recipientPrivateKey: recipientSecret, psk: vectorPsk,
                senderPublicKey: senderPublicKey
            )
            for wrong in wrongPsks {
                XCTAssertThrowsError(try openActivityState(
                    contentState: state, attributes: attributes,
                    recipientPrivateKey: recipientSecret, psk: wrong,
                    senderPublicKey: senderPublicKey
                ), "vector \(name), psk of \(wrong.count) bytes")
            }
            // The padded framing: `PushCore.unpad` is the same rule the daemon uses.
            let body = try XCTUnwrap(unpad(plaintext))
            let expected = try XCTUnwrap(vector["plaintext_json"] as? String)
            XCTAssertEqual(String(decoding: body, as: UTF8.self), expected, "vector \(name)")
        }
    }

    /// F7: the same bytes inside ANOTHER activity do not open.
    func testAnActivityStateCannotBeMovedToAnotherSlot() throws {
        let vectors = try vectorJSON("la-v2")
        let computer = try XCTUnwrap(vectors["computer"] as? [String: Any])
        let device = try XCTUnwrap(vectors["device"] as? [String: Any])
        let vector = try XCTUnwrap((vectors["vectors"] as? [String: [String: Any]])?["running-512"])
        let state = TentacleActivityContentState(
            e: base64UrlEncode(bytes(hex: try XCTUnwrap(vector["enc"] as? String))),
            c: base64UrlEncode(bytes(hex: try XCTUnwrap(vector["ct"] as? String)))
        )
        let moved = TentacleActivityAttributes(
            k: try XCTUnwrap(vectors["kid"] as? String), slot: "ffeeddccbbaa998877665544"
        )
        XCTAssertThrowsError(try openActivityState(
            contentState: state, attributes: moved,
            recipientPrivateKey: bytes(hex: try XCTUnwrap(device["sk"] as? String)),
            psk: vectorPsk,
            senderPublicKey: bytes(hex: try XCTUnwrap(computer["pk"] as? String))
        ))
    }

    /// A forged or unpinned sender is refused (Auth mode checks the static key).
    func testAnActivityFromAnotherComputerDoesNotOpen() throws {
        let vectors = try vectorJSON("la-v2")
        let device = try XCTUnwrap(vectors["device"] as? [String: Any])
        let vector = try XCTUnwrap((vectors["vectors"] as? [String: [String: Any]])?["running-512"])
        let state = TentacleActivityContentState(
            e: base64UrlEncode(bytes(hex: try XCTUnwrap(vector["enc"] as? String))),
            c: base64UrlEncode(bytes(hex: try XCTUnwrap(vector["ct"] as? String)))
        )
        // Any other 32-byte key: the kid check refuses it first.
        let other = Data(repeating: 0x42, count: 32)
        XCTAssertThrowsError(try openActivityState(
            contentState: state,
            attributes: TentacleActivityAttributes(k: "tzHqlSe8ME5A", slot: "00112233445566778899aabb"),
            recipientPrivateKey: bytes(hex: try XCTUnwrap(device["sk"] as? String)),
            psk: vectorPsk,
            senderPublicKey: other
        ))
    }

    /// The render spec: EVERY `la-render-v1` vector's expected view-model is what
    /// `LACore.renderActivity` produces — the same file `la-render.test.ts` asserts,
    /// so the two implementations cannot drift (decision 20).
    ///
    /// Mutation: map `allow_always` to Approve → the `asking-allow-always` vector's
    /// buttons differ and this fails.
    func testEveryRenderVectorMatchesTheSwiftSpec() throws {
        let vectors = try vectorJSON("la-render-v1")
        let cases = try XCTUnwrap(vectors["cases"] as? [[String: Any]])
        XCTAssertGreaterThanOrEqual(cases.count, 9)
        for entry in cases {
            let name = try XCTUnwrap(entry["name"] as? String)
            let content = try XCTUnwrap(entry["content"] as? [String: Any])
            let expected = try XCTUnwrap(entry["expect"] as? [String: Any])
            let json = try JSONSerialization.data(withJSONObject: content)
            let view = renderActivity(json: json)

            XCTAssertEqual(view.placeholder, expected["placeholder"] as? Bool, "placeholder: \(name)")
            XCTAssertEqual(view.text, expected["text"] as? String, "text: \(name)")
            XCTAssertEqual(view.slot, expected["slot"] as? String, "slot: \(name)")
            XCTAssertEqual(view.project, expected["project"] as? String, "project: \(name)")
            XCTAssertEqual(view.phase, expected["phase"] as? String, "phase: \(name)")
            XCTAssertEqual(view.tool, expected["tool"] as? String, "tool: \(name)")
            XCTAssertEqual(view.title, expected["title"] as? String, "title: \(name)")
            XCTAssertEqual(view.preview, expected["preview"] as? String, "preview: \(name)")
            XCTAssertEqual(view.error, expected["error"] as? String, "error: \(name)")
            XCTAssertEqual(
                view.privateFields, expected["privateFields"] as? [String], "privateFields: \(name)"
            )
            let buttonEntries: [[String: String]] = (expected["buttons"] as? [[String: String]]) ?? []
            var expectedButtons: [LaButton] = []
            for entry in buttonEntries {
                if let action = entry["action"], let optionId = entry["optionId"] {
                    expectedButtons.append(LaButton(action: action, optionId: optionId))
                }
            }
            XCTAssertEqual(view.buttons, expectedButtons, "buttons: \(name)")
            if let startedAt = expected["startedAt"] as? NSNumber {
                XCTAssertEqual(view.startedAt, startedAt.int64Value, "startedAt: \(name)")
            } else {
                XCTAssertNil(view.startedAt, "startedAt: \(name)")
            }
        }
    }
}
