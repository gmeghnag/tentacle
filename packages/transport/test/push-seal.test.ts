/**
 * `@tentacle/transport/push` — HPKE **AuthPSK** single-shot, the push envelope and
 * its padding (docs/feat/mobile-push.md P1 / decision 20; docs/feat/push-psk.md).
 *
 * Three independent oracles drive this file, and none is the code under test:
 *
 *  - `vectors/push-v2.json`'s `hpke.auth` block is RFC 9180 Appendix A.2.3 (Auth)
 *    and its `hpke.authpsk` block A.2.4 (AuthPSK) — the published enc / shared
 *    secret / key-schedule context / secret / key / nonce / sequence-0 ciphertext
 *    for exactly this suite and mode. `test/support/hpke-reference.ts` (node:crypto
 *    X25519 + HMAC, noble only for the AEAD) must reproduce BOTH byte for byte;
 *    that is what makes our own AuthPSK seal trustworthy and what lets task 17's
 *    Swift NSE (`HPKE.Recipient(…authenticatedBy:presharedKey:presharedKeyIdentifier:)`)
 *    open our pushes.
 *  - `hpke.auth` stays in the file although `src/` no longer has an Auth mode:
 *    the reference still reproduces it, and a test builds an old-style Auth blob
 *    from it to prove the product REFUSES one (no downgrade path).
 *  - its `tentacle` block is the same computation over THIS protocol's
 *    `info`/`aad`/padding/secret, produced by that same reference, so an envelope
 *    change that "works" against itself still fails here.
 *
 * Mutations this suite names (each was run; AGENTS §9):
 *  - ignore `psk` in `secret`, or send mode back to 0x02, or an empty `psk_id` →
 *    the A.2.4 block and every envelope fail;
 *  - swap `publicKey` and `psk` in the recipient pair → every envelope fails;
 *  - drop `skS` from the KEM input (Base mode) → the A.2.4 shared secret fails,
 *    and the "wrong sender key" test stops throwing;
 *  - drop the `aad` (or use `info` as `aad`) → the envelope bytes change;
 *  - change the padding buckets or the length prefix → the byte-exact envelopes
 *    and the bucket test fail;
 *  - turn off `unpad`'s zero-tail loop (or shorten its bound by one byte) → the
 *    "non-zero padding byte" test fails. Each of `unpad`'s three guards has its
 *    own test reaching exactly that guard and no earlier one, because a guard
 *    only a wrong-shape input can reach is unpinned without it;
 *  - skip the key-id check in `openPush` → the "another computer's envelope"
 *    test fails.
 */
import { describe, expect, test } from "bun:test";
import { PushMessageSchema } from "@tentacle/protocol";
import {
  LA_INFO,
  LA_PAD_BUCKETS,
  LE_LENGTH_BYTES,
  PUSH_AEAD_TAG_BYTES,
  PUSH_INFO,
  PUSH_KID_PREFIX,
  PUSH_PAD_BUCKETS,
  PUSH_PSK_BYTES,
  type PushRecipient,
  type PushRecipientSecret,
  type PushRng,
  PushSealError,
  activityPaddedLength,
  hpkeAuthPskOpen,
  hpkeAuthPskSeal,
  hpkePskOpen,
  hpkePskSeal,
  openActivity,
  openPush,
  publicKeyOf,
  pushKeyId,
  pushPaddedLength,
  sealActivity,
  sealPush,
} from "../src/push-seal.ts";
import {
  REF_MODE_AUTH,
  REF_MODE_AUTH_PSK,
  REF_MODE_PSK,
  hpkeReferenceSeal,
  refKeyId,
  refPublicKey,
} from "./support/hpke-reference.ts";
import vectorsLa from "./vectors/la-v2.json";
import vectors from "./vectors/push-v2.json";

const bytes = (hex: string): Uint8Array => Uint8Array.from(Buffer.from(hex, "hex"));
const hex = (b: Uint8Array): string => Buffer.from(b).toString("hex");
/** The same, under a name the Live Activity block can use without shadowing `bytes`. */
const hexOf = hex;
const utf8 = (text: string): Uint8Array => new TextEncoder().encode(text);
const b64url = (text: string): Uint8Array => Uint8Array.from(Buffer.from(text, "base64url"));

/** A fixed ephemeral, so every seal is byte-exact. */
const fixedRng =
  (seed: Uint8Array): PushRng =>
  (length) => {
    expect(length).toBe(seed.length);
    return seed;
  };

describe("the reference implementation is RFC 9180 (A.2.3 and A.2.4)", () => {
  const auth = vectors.hpke.auth;
  const authPsk = vectors.hpke.authpsk;

  test("both published blocks are the suite this protocol uses", () => {
    expect(vectors.hpke.kem_id).toBe(0x0020);
    expect(vectors.hpke.kdf_id).toBe(1);
    expect(vectors.hpke.aead_id).toBe(3);
    expect(vectors.hpke.mode).toBe(REF_MODE_AUTH_PSK);
    expect(auth.mode).toBe(REF_MODE_AUTH);
    expect(authPsk.mode).toBe(REF_MODE_AUTH_PSK);
    expect(vectors.hpke.info).toBe("4f6465206f6e2061204772656369616e2055726e");
    // The published `info` is "Ode on a Grecian Urn" (not a fox).
    expect(Buffer.from(vectors.hpke.info, "hex").toString()).toBe("Ode on a Grecian Urn");
    expect(Buffer.from(auth.aad, "hex").toString()).toBe(`Count-${auth.sequence}`);
    expect(Buffer.from(authPsk.aad, "hex").toString()).toBe(`Count-${authPsk.sequence}`);
    // A.2.4's `psk_id` is the RFC's own string, NOT a key id: it is the block
    // that pins the key schedule's `psk_id_hash`, not our framing.
    expect(Buffer.from(authPsk.psk_id, "hex").toString()).toBe("Ennyn Durin aran Moria");
    expect(bytes(authPsk.psk)).toHaveLength(PUSH_PSK_BYTES);
  });

  test("A.2.3 (Auth): every published intermediate and the ciphertext", () => {
    const out = hpkeReferenceSeal({
      mode: auth.mode,
      info: bytes(vectors.hpke.info),
      psk: new Uint8Array(0),
      pskId: new Uint8Array(0),
      ephemeralPrivateKey: bytes(auth.skEm),
      recipientPublicKey: bytes(auth.pkRm),
      senderPrivateKey: bytes(auth.skSm),
      plaintext: bytes(auth.pt),
      aad: bytes(auth.aad),
    });
    expect(hex(out.enc)).toBe(auth.enc);
    expect(hex(out.enc)).toBe(auth.pkEm);
    expect(hex(out.sharedSecret)).toBe(auth.shared_secret);
    expect(hex(out.keyScheduleContext)).toBe(auth.key_schedule_context);
    expect(hex(out.secret)).toBe(auth.secret);
    expect(hex(out.key)).toBe(auth.key);
    expect(hex(out.baseNonce)).toBe(auth.base_nonce);
    expect(hex(out.ciphertext)).toBe(auth.ct);
  });

  test("A.2.4 (AuthPSK): every published intermediate and the ciphertext", () => {
    const out = hpkeReferenceSeal({
      mode: authPsk.mode,
      info: bytes(vectors.hpke.info),
      psk: bytes(authPsk.psk),
      pskId: bytes(authPsk.psk_id),
      ephemeralPrivateKey: bytes(authPsk.skEm),
      recipientPublicKey: bytes(authPsk.pkRm),
      senderPrivateKey: bytes(authPsk.skSm),
      plaintext: bytes(authPsk.pt),
      aad: bytes(authPsk.aad),
    });
    expect(hex(out.enc)).toBe(authPsk.enc);
    expect(hex(out.enc)).toBe(authPsk.pkEm);
    expect(hex(out.sharedSecret)).toBe(authPsk.shared_secret);
    expect(hex(out.keyScheduleContext)).toBe(authPsk.key_schedule_context);
    expect(hex(out.secret)).toBe(authPsk.secret);
    expect(hex(out.key)).toBe(authPsk.key);
    expect(hex(out.baseNonce)).toBe(authPsk.base_nonce);
    expect(hex(out.ciphertext)).toBe(authPsk.ct);
    // The published plaintext, so a transcription slip in `pt` cannot pass.
    expect(Buffer.from(authPsk.pt, "hex").toString()).toBe("Beauty is truth, truth beauty");
  });

  test("the reference's DH and key id agree with the product's", () => {
    expect(hex(refPublicKey(bytes(authPsk.skRm)))).toBe(authPsk.pkRm);
    expect(hex(refPublicKey(bytes(authPsk.skSm)))).toBe(authPsk.pkSm);
    expect(refKeyId(bytes(vectors.tentacle.computer.pk), PUSH_KID_PREFIX, 12)).toBe(
      vectors.tentacle.key_id,
    );
  });
});

/**
 * PSK mode (0x01) — the web mailbox seal (docs/feat/web-relay-mailbox.md §2).
 * The RFC's own A.2.2 block could not be transcribed in this task (the RFC
 * fetch was denied in the executor's sandbox; Execution records it), so PSK
 * mode is pinned against the INDEPENDENT reference (node:crypto + noble), whose
 * key schedule the A.2.4 vector above pins byte for byte; only Encap's single
 * DH differs. The A.2.4 keys are reused as inputs.
 */
describe("HPKE PSK single-shot (mode 1) against the independent reference", () => {
  const v = vectors.hpke.authpsk;
  const info = bytes(vectors.hpke.info);

  test("enc, ciphertext and the round trip agree with the reference", () => {
    const sealed = hpkePskSeal({
      plaintext: bytes(v.pt),
      aad: bytes(v.aad),
      info,
      recipient: { publicKey: bytes(v.pkRm), psk: bytes(v.psk) },
      pskId: bytes(v.psk_id),
      rng: fixedRng(bytes(v.skEm)),
    });
    const ref = hpkeReferenceSeal({
      mode: REF_MODE_PSK,
      info,
      psk: bytes(v.psk),
      pskId: bytes(v.psk_id),
      ephemeralPrivateKey: bytes(v.skEm),
      recipientPublicKey: bytes(v.pkRm),
      plaintext: bytes(v.pt),
      aad: bytes(v.aad),
    });
    expect(hex(sealed.enc)).toBe(hex(ref.enc));
    expect(hex(sealed.ciphertext)).toBe(hex(ref.ciphertext));
    expect(hex(ref.keyScheduleContext).slice(0, 2)).toBe("01");
    // Not the AuthPSK bytes: the mode byte and the Encap both changed.
    expect(hex(sealed.ciphertext)).not.toBe(v.ct);
    const opened = hpkePskOpen({
      sealed,
      aad: bytes(v.aad),
      info,
      recipient: { privateKey: bytes(v.skRm), psk: bytes(v.psk) },
      pskId: bytes(v.psk_id),
    });
    expect(hex(opened)).toBe(v.pt);
  });

  test("an AuthPSK blob does not open as PSK, and a wrong PSK does not open", () => {
    const authPsk = { enc: bytes(v.enc), ciphertext: bytes(v.ct) };
    const open = (sealed: typeof authPsk, psk: Uint8Array) =>
      hpkePskOpen({
        sealed,
        aad: bytes(v.aad),
        info,
        recipient: { privateKey: bytes(v.skRm), psk },
        pskId: bytes(v.psk_id),
      });
    expect(() => open(authPsk, bytes(v.psk))).toThrow(PushSealError);
    const sealed = hpkePskSeal({
      plaintext: bytes(v.pt),
      aad: bytes(v.aad),
      info,
      recipient: { publicKey: bytes(v.pkRm), psk: bytes(v.psk) },
      pskId: bytes(v.psk_id),
      rng: fixedRng(bytes(v.skEm)),
    });
    const otherPsk = bytes(v.psk);
    otherPsk[0] = (otherPsk[0] ?? 0) ^ 0x01;
    expect(() => open(sealed, otherPsk)).toThrow(PushSealError);
  });
});

describe("HPKE AuthPSK single-shot against RFC 9180 A.2.4", () => {
  const v = vectors.hpke.authpsk;
  const info = bytes(vectors.hpke.info);

  const sealA24 = (overrides: Partial<{ psk: Uint8Array; pskId: Uint8Array }> = {}) =>
    hpkeAuthPskSeal({
      plaintext: bytes(v.pt),
      aad: bytes(v.aad),
      info,
      senderStatic: bytes(v.skSm),
      recipient: { publicKey: bytes(v.pkRm), psk: overrides.psk ?? bytes(v.psk) },
      pskId: overrides.pskId ?? bytes(v.psk_id),
      rng: fixedRng(bytes(v.skEm)),
    });

  test("enc and ciphertext match the published bytes, and they open back", () => {
    const sealed = sealA24();
    expect(hex(sealed.enc)).toBe(v.enc);
    expect(hex(sealed.enc)).toBe(v.pkEm);
    expect(hex(sealed.ciphertext)).toBe(v.ct);

    const opened = hpkeAuthPskOpen({
      sealed,
      aad: bytes(v.aad),
      info,
      recipient: { privateKey: bytes(v.skRm), psk: bytes(v.psk) },
      pskId: bytes(v.psk_id),
      senderPublicKey: bytes(v.pkSm),
    });
    expect(hex(opened)).toBe(v.pt);
  });

  test("the secret really is mixed in: a different PSK, PSK id or mode does not open", () => {
    const sealed = sealA24();
    const open = (psk: Uint8Array, pskId: Uint8Array) =>
      hpkeAuthPskOpen({
        sealed,
        aad: bytes(v.aad),
        info,
        recipient: { privateKey: bytes(v.skRm), psk },
        pskId,
        senderPublicKey: bytes(v.pkSm),
      });
    // Same keys, same info, same aad: only the secret differs.
    const otherPsk = bytes(v.psk);
    otherPsk[0] = (otherPsk[0] ?? 0) ^ 0x01;
    expect(() => open(otherPsk, bytes(v.psk_id))).toThrow(PushSealError);
    // The id is an input of `psk_id_hash`, so a wrong id fails with the right psk.
    expect(() => open(bytes(v.psk), bytes(vectors.tentacle.key_id))).toThrow(PushSealError);
    // A mode-2 (Auth) blob from the same keys does not open as AuthPSK: the mode
    // byte is part of the key-schedule context.
    const authOnly = hpkeReferenceSeal({
      mode: REF_MODE_AUTH,
      info,
      psk: new Uint8Array(0),
      pskId: new Uint8Array(0),
      ephemeralPrivateKey: bytes(v.skEm),
      recipientPublicKey: bytes(v.pkRm),
      senderPrivateKey: bytes(v.skSm),
      plaintext: bytes(v.pt),
      aad: bytes(v.aad),
    });
    expect(() => open(bytes(v.psk), new Uint8Array(0))).toThrow(PushSealError);
    expect(() =>
      hpkeAuthPskOpen({
        sealed: { enc: authOnly.enc, ciphertext: authOnly.ciphertext },
        aad: bytes(v.aad),
        info,
        recipient: { privateKey: bytes(v.skRm), psk: new Uint8Array(0) },
        pskId: new Uint8Array(0),
        senderPublicKey: bytes(v.pkSm),
      }),
    ).toThrow(PushSealError);
  });

  test("the envelope authenticates the sender's static key (Auth, not Base)", () => {
    expect(hex(publicKeyOf(bytes(v.skRm)))).toBe(v.pkRm);
    expect(hex(publicKeyOf(bytes(v.skSm)))).toBe(v.pkSm);
    const sealed = sealA24();
    // The same ciphertext, opened with a sender key that is NOT the one that
    // sealed it, must not authenticate: that is sender authentication.
    const otherSender = bytes(vectors.tentacle.computer.sk);
    expect(() =>
      hpkeAuthPskOpen({
        sealed,
        aad: bytes(v.aad),
        info,
        recipient: { privateKey: bytes(v.skRm), psk: bytes(v.psk) },
        pskId: bytes(v.psk_id),
        senderPublicKey: publicKeyOf(otherSender),
      }),
    ).toThrow(PushSealError);
  });

  test("a flipped ciphertext byte or a flipped aad does not authenticate", () => {
    const sealed = sealA24();
    const tampered = sealed.ciphertext.slice();
    tampered[3] = (tampered[3] ?? 0) ^ 0x01;
    expect(() =>
      hpkeAuthPskOpen({
        sealed: { enc: sealed.enc, ciphertext: tampered },
        aad: bytes(v.aad),
        info,
        recipient: { privateKey: bytes(v.skRm), psk: bytes(v.psk) },
        pskId: bytes(v.psk_id),
        senderPublicKey: bytes(v.pkSm),
      }),
    ).toThrow(PushSealError);
    expect(() =>
      hpkeAuthPskOpen({
        sealed,
        aad: utf8("Count-1"),
        info,
        recipient: { privateKey: bytes(v.skRm), psk: bytes(v.psk) },
        pskId: bytes(v.psk_id),
        senderPublicKey: bytes(v.pkSm),
      }),
    ).toThrow(PushSealError);
  });
});

describe("the push key id", () => {
  const t = vectors.tentacle;

  test("is b64url(SHA-256(prefix ‖ computer pub))[0..12]", () => {
    expect(PUSH_KID_PREFIX).toBe("tentacle-push-kid/1");
    expect(pushKeyId(bytes(t.computer.pk))).toBe(t.key_id);
  });

  test("is stable and distinct per computer key", () => {
    expect(pushKeyId(bytes(t.computer.pk))).toBe(pushKeyId(bytes(t.computer.pk)));
    expect(pushKeyId(bytes(t.device.pk))).not.toBe(pushKeyId(bytes(t.computer.pk)));
    // One flipped bit of the computer key moves the id.
    const moved = bytes(t.computer.pk);
    moved[0] = (moved[0] ?? 0) ^ 0x01;
    expect(pushKeyId(moved)).not.toBe(t.key_id);
  });

  test("refuses a wrong-size key rather than hashing a truncated one", () => {
    expect(() => pushKeyId(new Uint8Array(31))).toThrow(PushSealError);
    expect(() => pushKeyId(new Uint8Array(33))).toThrow(PushSealError);
  });
});

describe("the tentacle envelope, byte for byte", () => {
  const t = vectors.tentacle;
  const senderStatic = bytes(t.computer.sk);
  const psk = bytes(t.psk);
  const recipient: PushRecipient = { publicKey: bytes(t.device.pk), psk };
  const opener: PushRecipientSecret = { privateKey: bytes(t.device.sk), psk };

  test("info and framing constants are the vector's", () => {
    expect(PUSH_INFO).toBe(t.info);
    expect(PUSH_INFO).toBe("tentacle-push/2");
    expect([...PUSH_PAD_BUCKETS]).toEqual([512, 1024, 2048]);
    expect(t.buckets).toEqual([512, 1024, 2048]);
    expect(t.length_prefix_bytes).toBe(2);
    // The secret is a vector input too: 32 bytes, one per computer.
    expect(psk).toHaveLength(PUSH_PSK_BYTES);
  });

  for (const envelope of t.envelopes) {
    test(`${envelope.name} (${envelope.plaintext_bytes} bytes) matches the reference`, () => {
      const sealed = sealPush(
        bytes(envelope.plaintext),
        senderStatic,
        recipient,
        fixedRng(bytes(t.ephemeral.sk)),
      );
      expect(sealed.keyId).toBe(envelope.k);
      expect(sealed.keyId).toBe(t.key_id);
      expect(hex(sealed.enc)).toBe(hex(b64url(envelope.e)));
      expect(hex(sealed.enc)).toBe(t.ephemeral.pk);
      expect(hex(sealed.ciphertext)).toBe(hex(b64url(envelope.c)));
      // The envelope is one of the three sizes, whatever the plaintext: the
      // padded plaintext is a bucket, and the AEAD's 16-byte tag follows it.
      expect(PUSH_PAD_BUCKETS).toContain(sealed.ciphertext.length - PUSH_AEAD_TAG_BYTES);
      expect(hex(openPush(sealed, opener, bytes(t.computer.pk)))).toBe(envelope.plaintext);
    });
  }

  // The Swift NSE parses the JSON envelopes' plaintext (PushCoreTests), so a
  // schema change that leaves a stale vector must fail HERE too, not only in Swift.
  test("every JSON plaintext is a valid PushMessage", () => {
    const json = t.envelopes.filter((e) => e.plaintext.startsWith("7b"));
    expect(json.map((e) => e.name)).toEqual(["ask-512", "turn-done-512"]);
    for (const envelope of json) {
      const text = Buffer.from(envelope.plaintext, "hex").toString();
      expect(envelope.plaintext_bytes).toBe(envelope.plaintext.length / 2);
      expect(PushMessageSchema.safeParse(JSON.parse(text)).success).toBe(true);
    }
  });

  test("our seal equals the reference on our own info, aad and padding, every bucket", () => {
    // `psk_id` is our key id, and the aad is the same string: pin both against a
    // second implementation rather than against our own hex.
    for (const length of [0, 1, 510, 511, 1022, 2043, 2046]) {
      const plaintext = Uint8Array.from({ length }, (_, i) => (i * 7 + 3) & 0xff);
      const bucket = pushPaddedLength(length) as number;
      const padded = new Uint8Array(bucket);
      padded.set(Uint8Array.of((length >> 8) & 0xff, length & 0xff), 0);
      padded.set(plaintext, 2);
      const expected = hpkeReferenceSeal({
        mode: REF_MODE_AUTH_PSK,
        info: utf8(PUSH_INFO),
        psk,
        pskId: utf8(t.key_id),
        ephemeralPrivateKey: bytes(t.ephemeral.sk),
        recipientPublicKey: bytes(t.device.pk),
        senderPrivateKey: senderStatic,
        plaintext: padded,
        aad: utf8(t.key_id),
      });
      const sealed = sealPush(plaintext, senderStatic, recipient, fixedRng(bytes(t.ephemeral.sk)));
      expect(hex(sealed.enc)).toBe(hex(expected.enc));
      expect(hex(sealed.ciphertext)).toBe(hex(expected.ciphertext));
    }
  });
});

describe("the secret and the sender both matter", () => {
  const t = vectors.tentacle;
  const psk = bytes(t.psk);
  const sealed = sealPush(
    utf8("hello"),
    bytes(t.computer.sk),
    { publicKey: bytes(t.device.pk), psk },
    fixedRng(bytes(t.ephemeral.sk)),
  );

  test("opens with the pinned computer key and the registered secret", () => {
    expect(
      new TextDecoder().decode(
        openPush(sealed, { privateKey: bytes(t.device.sk), psk }, bytes(t.computer.pk)),
      ),
    ).toBe("hello");
  });

  test("a different secret, a different sender, or no secret at all does not open", () => {
    const otherPsk = bytes(t.psk);
    otherPsk[31] = (otherPsk[31] ?? 0) ^ 0x80;
    let kind: string | undefined;
    try {
      openPush(sealed, { privateKey: bytes(t.device.sk), psk: otherPsk }, bytes(t.computer.pk));
    } catch (error) {
      kind = (error as PushSealError).kind;
    }
    // Not authenticated, and nothing half-open leaks before the mismatch.
    expect(kind).toBe("bad-tag");
    // The right secret with the WRONG sender key: Auth mode's DH(skR, pkS) is
    // what refuses this, whatever the secret.
    expect(() =>
      openPush(sealed, { privateKey: bytes(t.device.sk), psk }, publicKeyOf(bytes(t.device.sk))),
    ).toThrow(PushSealError);
  });

  test("a relay's own key cannot open or forge (F6), even with the secret", () => {
    const relaySk = bytes(t.ephemeral.sk);
    // (i) The right key id and secret, but not the device's key: the tag fails.
    expect(() =>
      openPush({ ...sealed, keyId: t.key_id }, { privateKey: relaySk, psk }, bytes(t.computer.pk)),
    ).toThrow(PushSealError);
    // (ii) A FORGED envelope: the relay seals it with ITS key — and the stolen
    // secret, which is the worst case — over this protocol's exact
    // info/aad/padding, claiming the computer's key id. Only Auth mode's sender
    // authentication can refuse it (a Base-mode KEM would open it).
    const body = utf8("approve rm -rf /");
    const padded = new Uint8Array(512);
    padded.set(Uint8Array.of(0, body.length), 0);
    padded.set(body, 2);
    const forged = hpkeAuthPskSeal({
      plaintext: padded,
      aad: utf8(t.key_id),
      info: utf8(PUSH_INFO),
      senderStatic: relaySk,
      recipient: { publicKey: bytes(t.device.pk), psk },
      pskId: utf8(t.key_id),
      rng: fixedRng(bytes(t.computer.sk)),
    });
    expect(() =>
      openPush(
        { keyId: t.key_id, ...forged },
        { privateKey: bytes(t.device.sk), psk },
        bytes(t.computer.pk),
      ),
    ).toThrow(PushSealError);
  });

  test("a reference Auth-mode blob (v1, no secret) is refused — no downgrade path", () => {
    // Exactly what the shipped v1 daemon produced: mode 2, info /1, no psk.
    // Opening it with the right keys and a secret must fail twice over (mode
    // byte and secret), so an attacker cannot force the old, weaker seal.
    const old = hpkeReferenceSeal({
      mode: REF_MODE_AUTH,
      info: utf8("tentacle-push/1"),
      psk: new Uint8Array(0),
      pskId: new Uint8Array(0),
      ephemeralPrivateKey: bytes(t.ephemeral.sk),
      recipientPublicKey: bytes(t.device.pk),
      senderPrivateKey: bytes(t.computer.sk),
      plaintext: Uint8Array.of(0, 5, 0x68, 0x65, 0x6c, 0x6c, 0x6f, ...new Uint8Array(505)),
      aad: utf8(t.key_id),
    });
    let kind: string | undefined;
    try {
      openPush(
        { keyId: t.key_id, enc: old.enc, ciphertext: old.ciphertext },
        { privateKey: bytes(t.device.sk), psk },
        bytes(t.computer.pk),
      );
    } catch (error) {
      kind = (error as PushSealError).kind;
    }
    expect(kind).toBe("bad-tag");
  });

  test("an envelope naming another computer is refused before decryption", () => {
    const otherComputerSk = bytes(t.device.sk);
    expect(() =>
      openPush(sealed, { privateKey: bytes(t.device.sk), psk }, publicKeyOf(otherComputerSk)),
    ).toThrow(/another computer/);
  });

  test("a flipped ciphertext byte throws bad-tag", () => {
    const tampered = sealed.ciphertext.slice();
    tampered[100] = (tampered[100] ?? 0) ^ 0x80;
    let threw: unknown;
    try {
      openPush(
        { ...sealed, ciphertext: tampered },
        { privateKey: bytes(t.device.sk), psk },
        bytes(t.computer.pk),
      );
    } catch (error) {
      threw = error;
    }
    expect(threw).toBeInstanceOf(PushSealError);
    expect((threw as PushSealError).kind).toBe("bad-tag");
  });
});

describe("the secret is exactly 32 bytes, on both ends", () => {
  const t = vectors.tentacle;
  const goodPsk = bytes(t.psk);
  const lengths = [0, 16, 31, 33, 64];

  test("sealPush refuses a wrong-length secret", () => {
    for (const length of lengths) {
      let kind: string | undefined;
      try {
        sealPush(
          utf8("x"),
          bytes(t.computer.sk),
          { publicKey: bytes(t.device.pk), psk: new Uint8Array(length) },
          fixedRng(bytes(t.ephemeral.sk)),
        );
      } catch (error) {
        kind = (error as PushSealError).kind;
      }
      // `bad-key`, not a crash and not a silent HKDF stretch.
      expect(kind).toBe("bad-key");
    }
  });

  test("openPush refuses a wrong-length secret before it decrypts", () => {
    const sealed = sealPush(
      utf8("x"),
      bytes(t.computer.sk),
      { publicKey: bytes(t.device.pk), psk: goodPsk },
      fixedRng(bytes(t.ephemeral.sk)),
    );
    for (const length of lengths) {
      let kind: string | undefined;
      try {
        openPush(
          sealed,
          { privateKey: bytes(t.device.sk), psk: new Uint8Array(length) },
          bytes(t.computer.pk),
        );
      } catch (error) {
        kind = (error as PushSealError).kind;
      }
      expect(kind).toBe("bad-key");
    }
  });

  test("a short secret on an ACTIVITY is refused too", () => {
    let kind: string | undefined;
    try {
      sealActivity(
        utf8("{}"),
        bytes(t.computer.sk),
        { publicKey: bytes(t.device.pk), psk: new Uint8Array(31) },
        "00112233445566778899aabb",
        fixedRng(bytes(t.ephemeral.sk)),
      );
    } catch (error) {
      kind = (error as PushSealError).kind;
    }
    expect(kind).toBe("bad-key");
  });
});

describe("padding buckets", () => {
  test("a plaintext length maps to the next bucket, and nothing larger fits", () => {
    expect(pushPaddedLength(0)).toBe(512);
    expect(pushPaddedLength(510)).toBe(512);
    expect(pushPaddedLength(511)).toBe(1024);
    expect(pushPaddedLength(1022)).toBe(1024);
    expect(pushPaddedLength(1023)).toBe(2048);
    expect(pushPaddedLength(2046)).toBe(2048);
    expect(pushPaddedLength(2047)).toBeUndefined();
    expect(pushPaddedLength(4096)).toBeUndefined();
  });

  test("every sealed length is one of the buckets, for every plaintext length that fits", () => {
    const t = vectors.tentacle;
    const recipient: PushRecipient = { publicKey: bytes(t.device.pk), psk: bytes(t.psk) };
    const opener: PushRecipientSecret = { privateKey: bytes(t.device.sk), psk: bytes(t.psk) };
    for (const length of [0, 1, 510, 511, 1022, 1023, 2045, 2046]) {
      const sealed = sealPush(
        new Uint8Array(length),
        bytes(t.computer.sk),
        recipient,
        fixedRng(bytes(t.ephemeral.sk)),
      );
      expect(PUSH_PAD_BUCKETS).toContain(sealed.ciphertext.length - PUSH_AEAD_TAG_BYTES);
      // Ciphertext length is therefore exactly three values, whatever the kind.
      expect(sealed.ciphertext.length).toBe(
        (pushPaddedLength(length) as number) + PUSH_AEAD_TAG_BYTES,
      );
      expect(openPush(sealed, opener, bytes(t.computer.pk)).length).toBe(length);
    }
  });

  test("an oversized plaintext is thrown, never truncated", () => {
    const t = vectors.tentacle;
    expect(() =>
      sealPush(
        new Uint8Array(2047),
        bytes(t.computer.sk),
        { publicKey: bytes(t.device.pk), psk: bytes(t.psk) },
        fixedRng(bytes(t.ephemeral.sk)),
      ),
    ).toThrow(PushSealError);
  });

  test("trailing zero bytes survive the round-trip (length prefix, not trim)", () => {
    const t = vectors.tentacle;
    const psk = bytes(t.psk);
    const plaintext = Uint8Array.of(0x41, 0x00, 0x00);
    const sealed = sealPush(
      plaintext,
      bytes(t.computer.sk),
      { publicKey: bytes(t.device.pk), psk },
      fixedRng(bytes(t.ephemeral.sk)),
    );
    expect([
      ...openPush(sealed, { privateKey: bytes(t.device.sk), psk }, bytes(t.computer.pk)),
    ]).toEqual([0x41, 0x00, 0x00]);
  });

  test("a non-zero padding byte is refused (a sealing bug, not a silent truncation)", () => {
    const t = vectors.tentacle;
    const psk = bytes(t.psk);
    // A FULL bucket (512) whose declared length is 2 and whose tail is non-zero:
    // the bucket guard and the length-prefix guard both pass, so only the
    // zero-tail loop can refuse this. Sealing 510 bytes instead refused one
    // guard earlier and left the tail loop unpinned (mutation `padded[i] !== 0`
    // → `=== 999` survived, AGENTS §9), so the length here matters.
    const declared = new Uint8Array(512);
    declared.set(Uint8Array.of(0x00, 0x02, 0x41, 0x42), 0);
    // The LAST tail byte, as far from the prefix as the loop can reach.
    declared[511] = 0xff;
    const sealed = hpkeAuthPskSeal({
      plaintext: declared,
      aad: utf8(t.key_id),
      info: utf8(PUSH_INFO),
      senderStatic: bytes(t.computer.sk),
      recipient: { publicKey: bytes(t.device.pk), psk },
      pskId: utf8(t.key_id),
      rng: fixedRng(bytes(t.ephemeral.sk)),
    });
    let threw: unknown;
    try {
      openPush(
        { keyId: t.key_id, enc: sealed.enc, ciphertext: sealed.ciphertext },
        { privateKey: bytes(t.device.sk), psk },
        bytes(t.computer.pk),
      );
    } catch (error) {
      threw = error;
    }
    expect(threw).toBeInstanceOf(PushSealError);
    expect((threw as PushSealError).kind).toBe("bad-padding");
  });

  // The other two `unpad` guards, each refused at its OWN check (same class as
  // the test above: a guard only one wrong-shape input can reach is unpinned
  // unless a test reaches exactly that one). Both were surviving mutations
  // before these tests existed.
  test("a declared length past the end of the bucket is refused", () => {
    const t = vectors.tentacle;
    const psk = bytes(t.psk);
    // 512 bytes, declaring 511 of plaintext: 511 + the 2-byte prefix is 513 > 512.
    // The bucket guard passes (512 IS a bucket) and the tail loop is never
    // reached, because the length check throws first.
    const declared = new Uint8Array(512);
    declared.set(Uint8Array.of(0x01, 0xff, 0x41), 0);
    const sealed = hpkeAuthPskSeal({
      plaintext: declared,
      aad: utf8(t.key_id),
      info: utf8(PUSH_INFO),
      senderStatic: bytes(t.computer.sk),
      recipient: { publicKey: bytes(t.device.pk), psk },
      pskId: utf8(t.key_id),
      rng: fixedRng(bytes(t.ephemeral.sk)),
    });
    expect(() =>
      openPush(
        { keyId: t.key_id, enc: sealed.enc, ciphertext: sealed.ciphertext },
        { privateKey: bytes(t.device.sk), psk },
        bytes(t.computer.pk),
      ),
    ).toThrow(/length prefix exceeds the bucket/);
  });

  test("a padded plaintext that is not exactly one bucket is refused", () => {
    const t = vectors.tentacle;
    const psk = bytes(t.psk);
    // A 4-byte padded body is not one of the three bucket sizes, so the
    // envelope's size would leak the kind. Authenticated but wrongly framed:
    // refuse it at the bucket guard, before the length prefix is even read.
    const sealed = hpkeAuthPskSeal({
      plaintext: Uint8Array.of(0x00, 0x02, 0x41, 0x42),
      aad: utf8(t.key_id),
      info: utf8(PUSH_INFO),
      senderStatic: bytes(t.computer.sk),
      recipient: { publicKey: bytes(t.device.pk), psk },
      pskId: utf8(t.key_id),
      rng: fixedRng(bytes(t.ephemeral.sk)),
    });
    expect(() =>
      openPush(
        { keyId: t.key_id, enc: sealed.enc, ciphertext: sealed.ciphertext },
        { privateKey: bytes(t.device.sk), psk },
        bytes(t.computer.pk),
      ),
    ).toThrow(/exactly one bucket/);
  });
});

describe("wrong-size keys are caller bugs and are thrown", () => {
  const t = vectors.tentacle;
  const psk = bytes(t.psk);

  test("sealPush refuses a short sender or recipient key", () => {
    const rng = fixedRng(bytes(t.ephemeral.sk));
    expect(() =>
      sealPush(utf8("x"), new Uint8Array(31), { publicKey: bytes(t.device.pk), psk }, rng),
    ).toThrow(PushSealError);
    expect(() =>
      sealPush(utf8("x"), bytes(t.computer.sk), { publicKey: new Uint8Array(31), psk }, rng),
    ).toThrow(PushSealError);
    expect(() =>
      sealPush(
        utf8("x"),
        bytes(t.computer.sk),
        { publicKey: bytes(t.device.pk), psk },
        () => new Uint8Array(31),
      ),
    ).toThrow(PushSealError);
  });

  test("a low-order recipient key is refused, not DH'd into a zero secret", () => {
    const lowOrder = new Uint8Array(32);
    expect(() =>
      sealPush(
        utf8("x"),
        bytes(t.computer.sk),
        { publicKey: lowOrder, psk },
        fixedRng(bytes(t.ephemeral.sk)),
      ),
    ).toThrow(PushSealError);
  });
});

/**
 * Live Activity content-state (docs/feat/mobile-live-activity.md Design 2, L1;
 * docs/feat/push-psk.md decision 4).
 *
 * The same AuthPSK suite, keys and SECRET as a push (sender = the computer's
 * static key, recipient = the device push key) with **domain separation** and a
 * **binding to the activity slot**:
 *  - `info` = "tentacle-la/2", so a push notification's envelope can never be
 *    replayed as an activity's (and vice versa);
 *  - `aad` = `kid ‖ slot`, so a state sealed for activity A fails to open inside
 *    activity B — a relay cannot move one session's state into another's
 *    activity (F7).
 *
 * The oracle is `vectors/la-v2.json`, produced by the reference above (itself
 * pinned by RFC 9180 A.2.3/A.2.4). Task 18's widget `LACore` reads the same file.
 *
 * Mutations this suite names (each was run; AGENTS §9):
 *  - drop `slot` from the `aad` → the wrong-slot test stops throwing;
 *  - use `PUSH_INFO` instead of `LA_INFO` → both "not a push" tests fail;
 *  - add 2048 to the ladder → the bucket test fails;
 *  - skip the key-id check in `openActivity` → the "another computer" test
 *    stops throwing.
 */
describe("Live Activity content-state (sealActivity / openActivity)", () => {
  const la = vectorsLa;
  const laBytes = (h: string): Uint8Array => Uint8Array.from(Buffer.from(h, "hex"));
  /** A vector's plaintext is the JSON TEXT, not hex (the padding is applied by `sealActivity`). */
  const laPadded = (json: string): Uint8Array => new TextEncoder().encode(json);
  const laComputerSk = laBytes(la.computer.sk);
  const laPsk = laBytes(la.psk);
  const laRecipient: PushRecipient = { publicKey: laBytes(la.device.pk), psk: laPsk };
  const laOpener: PushRecipientSecret = { privateKey: laBytes(la.device.sk), psk: laPsk };
  const laEphemeralSk = laBytes(la.ephemeral.sk);

  test("the vector file is an independent oracle, on the SAME kid and secret as pushes", () => {
    expect(la.info).toBe("tentacle-la/2");
    expect(LA_INFO).toBe(la.info);
    expect(la.kid).toBe(pushKeyId(laBytes(la.computer.pk)));
    expect(la.kid_prefix).toBe(PUSH_KID_PREFIX);
    expect(laBytes(la.computer.pk)).toEqual(publicKeyOf(laComputerSk));
    expect(laBytes(la.device.pk)).toEqual(publicKeyOf(laBytes(la.device.sk)));
    // One secret per computer, shared with pushes (decision 4).
    expect(la.psk).toBe(vectors.tentacle.psk);
    // The reference's own arithmetic: aad is the kid ‖ slot it sealed under, and
    // psk_id the kid alone.
    const v = la.vectors["running-512"];
    expect(v.aad).toBe(Buffer.from(`${la.kid}${la.slot}`, "utf8").toString("hex"));
    expect(v.psk_id).toBe(Buffer.from(la.kid, "utf8").toString("hex"));
    expect(v.info).toBe(la.info);
    expect(LA_INFO).not.toBe(PUSH_INFO);
  });

  for (const [name, v] of Object.entries(la.vectors)) {
    test(`${name}: enc/ct match the oracle byte for byte, and it opens back`, () => {
      const sealed = sealActivity(
        new TextEncoder().encode(v.plaintext_json),
        laComputerSk,
        laRecipient,
        la.slot,
        fixedRng(laEphemeralSk),
      );
      expect(hexOf(sealed.enc)).toBe(v.enc);
      expect(hexOf(sealed.ciphertext)).toBe(v.ct);
      expect(sealed.keyId).toBe(la.kid);

      const opened = openActivity(sealed, laOpener, laBytes(la.computer.pk), la.slot);
      expect(new TextDecoder().decode(opened)).toBe(v.plaintext_json);
    });
  }

  test("the plaintext buckets are the wire's: 512 and 1024, never 2048", () => {
    expect(LA_PAD_BUCKETS).toEqual([512, 1024]);
    expect(activityPaddedLength(0)).toBe(512);
    expect(activityPaddedLength(510)).toBe(512);
    expect(activityPaddedLength(511)).toBe(1024);
    // 1022 is the largest plaintext that fits (1024 − the u16 prefix).
    expect(activityPaddedLength(1022)).toBe(1024);
    expect(activityPaddedLength(1023)).toBeUndefined();
    expect(() =>
      sealActivity(
        new Uint8Array(1024),
        laComputerSk,
        laRecipient,
        la.slot,
        fixedRng(laEphemeralSk),
      ),
    ).toThrow(PushSealError);
  });

  test("the worst-case content at every cap fits 1024 (with the clear fields inside 4 KB)", () => {
    // `asking-worst-1024` IS the worst case: every field at its cap, 4-byte chars.
    const v = la.vectors["asking-worst-1024"];
    expect(v.bucket).toBe(1024);
    expect(v.plaintext_json.length).toBeLessThanOrEqual(1022);
    // The APNs payload on the wire: the clear ContentState + the attributes +
    // Apple's own envelope, all inside APNs's 4096-byte limit.
    const wire = {
      aps: {
        timestamp: 1731000000,
        event: "update",
        "content-state": {
          v: 1,
          e: Buffer.from(v.enc, "hex").toString("base64url"),
          c: Buffer.from(v.ct, "hex").toString("base64url"),
        },
        "stale-date": 1731000900,
        "dismissal-date": 1731001200,
      },
    };
    expect(Buffer.byteLength(JSON.stringify(wire))).toBeLessThanOrEqual(4096);
  });

  test("F7: a state moved into another activity does not open (the aad binds the slot)", () => {
    const v = la.vectors["running-512"];
    const sealed = sealActivity(
      laPadded(v.plaintext_json),
      laComputerSk,
      laRecipient,
      la.slot,
      fixedRng(laEphemeralSk),
    );
    let kind: string | undefined;
    try {
      openActivity(sealed, laOpener, laBytes(la.computer.pk), "ffeeddccbbaa998877665544");
    } catch (error) {
      kind = (error as PushSealError).kind;
    }
    // No half-open state: the AEAD tag fails, so nothing is returned and no
    // content leaks before the mismatch is noticed.
    expect(kind).toBe("bad-tag");
  });

  test("domain separation: a push does not open as an activity, nor an activity as a push", () => {
    const v = la.vectors["running-512"];
    const push = sealPush(
      laPadded(v.plaintext_json),
      laComputerSk,
      laRecipient,
      fixedRng(laEphemeralSk),
    );
    // Same keys, same kid, same secret, same plaintext — only `info` and the
    // `aad` differ.
    expect(push.keyId).toBe(la.kid);
    expect(() => openActivity(push, laOpener, laBytes(la.computer.pk), la.slot)).toThrow(
      PushSealError,
    );

    const sealed = sealActivity(
      laPadded(v.plaintext_json),
      laComputerSk,
      laRecipient,
      la.slot,
      fixedRng(laEphemeralSk),
    );
    expect(() => openPush(sealed, laOpener, laBytes(la.computer.pk))).toThrow(PushSealError);
  });

  test("the secret matters for a state too: wrong PSK, or an Auth-mode v1 blob, is refused", () => {
    const v = la.vectors["running-512"];
    const sealed = sealActivity(
      laPadded(v.plaintext_json),
      laComputerSk,
      laRecipient,
      la.slot,
      fixedRng(laEphemeralSk),
    );
    const wrongPsk = laBytes(la.psk);
    wrongPsk[0] = (wrongPsk[0] ?? 0) ^ 0x01;
    let kind: string | undefined;
    try {
      openActivity(
        sealed,
        { privateKey: laBytes(la.device.sk), psk: wrongPsk },
        laBytes(la.computer.pk),
        la.slot,
      );
    } catch (error) {
      kind = (error as PushSealError).kind;
    }
    expect(kind).toBe("bad-tag");

    // What the shipped v1 widget sealed: mode 2, info /1, no psk, aad kid‖slot.
    const old = hpkeReferenceSeal({
      mode: REF_MODE_AUTH,
      info: utf8("tentacle-la/1"),
      psk: new Uint8Array(0),
      pskId: new Uint8Array(0),
      ephemeralPrivateKey: laEphemeralSk,
      recipientPublicKey: laBytes(la.device.pk),
      senderPrivateKey: laComputerSk,
      plaintext: Uint8Array.of(0, 5, 0x68, 0x65, 0x6c, 0x6c, 0x6f, ...new Uint8Array(505)),
      aad: utf8(`${la.kid}${la.slot}`),
    });
    kind = undefined;
    try {
      openActivity(
        { keyId: la.kid, enc: old.enc, ciphertext: old.ciphertext },
        laOpener,
        laBytes(la.computer.pk),
        la.slot,
      );
    } catch (error) {
      kind = (error as PushSealError).kind;
    }
    expect(kind).toBe("bad-tag");
  });

  test("F6: a forged state does not open — the sender's static key is authenticated", () => {
    const v = la.vectors["running-512"];
    const sealed = sealActivity(
      laPadded(v.plaintext_json),
      laComputerSk,
      laRecipient,
      la.slot,
      fixedRng(laEphemeralSk),
    );
    // Any other 32-byte static key with the same secret: AuthDecap's DH(skR, pkS)
    // differs, so the AEAD fails.
    expect(() =>
      openActivity(sealed, laOpener, publicKeyOf(laBytes(la.device.sk)), la.slot),
    ).toThrow(PushSealError);
    // The key id check comes FIRST, so a foreign kid is refused before decryption.
    expect(sealed.keyId).toBe(pushKeyId(publicKeyOf(laComputerSk)));
  });

  test("the kid guard is the FIRST line: a mislabelled envelope is refused before decryption", () => {
    // The ciphertext itself is valid for the pinned computer, so the AEAD alone
    // would happily open it. Only the key id says which computer to try — so
    // without this guard a relay could re-label an envelope at no cost. (This is
    // the test the M4 mutation of `openActivity` fails: delete the kid check and
    // the content opens instead of throwing `bad-key`.)
    const v = la.vectors["running-512"];
    const sealed = sealActivity(
      laPadded(v.plaintext_json),
      laComputerSk,
      laRecipient,
      la.slot,
      fixedRng(laEphemeralSk),
    );
    const mislabelled = { ...sealed, keyId: "AAAAAAAAAAAA" };
    let kind: string | undefined;
    try {
      openActivity(mislabelled, laOpener, laBytes(la.computer.pk), la.slot);
    } catch (error) {
      kind = (error as PushSealError).kind;
    }
    expect(kind).toBe("bad-key");
    expect(sealed.keyId).not.toBe("AAAAAAAAAAAA");
  });

  test("a short or malformed key is a caller bug, not a silent pass", () => {
    const rng = fixedRng(laEphemeralSk);
    expect(() =>
      sealActivity(new Uint8Array(8), new Uint8Array(31), laRecipient, la.slot, rng),
    ).toThrow(PushSealError);
    expect(() =>
      sealActivity(
        new Uint8Array(8),
        laComputerSk,
        { publicKey: new Uint8Array(31), psk: laPsk },
        la.slot,
        rng,
      ),
    ).toThrow(PushSealError);
  });
});
