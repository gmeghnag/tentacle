/**
 * The hybrid handshake `Noise_IKhfs_25519+MLKEM768_ChaChaPoly_SHA256`
 * (docs/feat/e2e-pq-kex.md, Tests 2–7): our `IkHfs*` against the independent
 * reference (`support/ik-reference.ts`, Bun's own ML-KEM), the pinned transcript
 * of fixed inputs, the KEM secret's role, exact message lengths, and both
 * tamper and bad-key paths.
 */
import { describe, expect, test } from "bun:test";
import {
  DHLEN,
  IKHFS_MESSAGE_1_BYTES,
  IKHFS_MESSAGE_2_BYTES,
  IkHfsInitiator,
  IkHfsResponder,
  MESSAGE_1_PAYLOAD_BYTES,
  MESSAGE_2_PAYLOAD_BYTES,
  NoiseError,
  PROTOCOL_NAME,
  STATUS_PAYLOAD_BYTES,
} from "../src/noise.ts";
import { MLDSA_PUBLIC_KEY_BYTES, MLDSA_SIGNATURE_BYTES } from "../src/pq-native.ts";
import {
  KEM_CIPHERTEXT_BYTES,
  KEM_MESSAGE_BYTES,
  KEM_PUBLIC_KEY_BYTES,
  KEM_SEED_BYTES,
  KEM_SHARED_SECRET_BYTES,
  KemError,
  kemDecapsulate,
  kemEncapsulate,
  kemKeygen,
} from "./support/fixed-kem.ts";
import {
  REF_NAME_IKHFS,
  RefInitiator,
  type RefKem,
  RefResponder,
  bunKem,
  refPublicKey,
} from "./support/ik-reference.ts";
import pinned from "./vectors/noise-ikhfs-v4.json";

const PROLOGUE = new TextEncoder().encode("tentacle-e2e/4");
const EMPTY = new Uint8Array(0);
/**
 * The injected deterministic "signer" (E2E v4): the payload is opaque to
 * `noise.ts`, so a fixed public key and a signature that is a pure function of
 * the transcript hash pin `h1`/`h2` into the recorded messages.
 */
const sigOver = (h: Uint8Array, tag: number): Uint8Array =>
  Uint8Array.from({ length: MLDSA_SIGNATURE_BYTES }, (_, i) => (h[i % h.length] ?? 0) ^ tag);
const payload1 = (h1: Uint8Array): Uint8Array =>
  Uint8Array.from([...fill(MLDSA_PUBLIC_KEY_BYTES, 0x41), ...sigOver(h1, 0x11)]);
const payload2 = (statusByte: number, h2: Uint8Array): Uint8Array =>
  Uint8Array.from([statusByte, ...fill(MLDSA_PUBLIC_KEY_BYTES, 0x42), ...sigOver(h2, 0x22)]);
/** Fixed payloads for the reference implementation (it does not expose `h`). */
const refP1 = (): Uint8Array => fill(MESSAGE_1_PAYLOAD_BYTES, 0x61);
const refP2 = (): Uint8Array => Uint8Array.from([0, ...fill(MESSAGE_2_PAYLOAD_BYTES - 1, 0x62)]);
const hex = (b: Uint8Array): string => Buffer.from(b).toString("hex");
const bytes = (h: string): Uint8Array => Uint8Array.from(Buffer.from(h, "hex"));
/** Fixed, distinct inputs; the same ones the Context's prototype used. */
const fill = (n: number, byte: number): Uint8Array => new Uint8Array(n).fill(byte);
const SI = fill(32, 2);
const SR = fill(32, 1);
const EI = fill(32, 9);
const ER = fill(32, 8);
const SEED = fill(KEM_SEED_BYTES, 7);
const MESSAGE = fill(KEM_MESSAGE_BYTES, 6);
/** Same X25519 keys, another KEM input: the KEM secret must be load-bearing. */
const OTHER_SEED = fill(KEM_SEED_BYTES, 0x2a);
const OTHER_MESSAGE = fill(KEM_MESSAGE_BYTES, 0x2b);
const ALLOW = Uint8Array.of(0);
const status = (n: number): Uint8Array => new Uint8Array(n).fill(0x5a);

function ours(overrides: { seed?: Uint8Array; message?: Uint8Array } = {}) {
  // The two KEM halves the caller would compute asynchronously, injected here so
  // this test stays sync and byte-exact: the seed gives the encapsulation key,
  // and the responder encapsulates to exactly that key.
  const keys = kemKeygen(overrides.seed ?? SEED);
  const message = overrides.message ?? MESSAGE;
  const initiator = new IkHfsInitiator({
    staticKey: SI,
    ephemeralKey: EI,
    remoteStatic: refPublicKey(SR),
    prologue: PROLOGUE,
  });
  const responder = new IkHfsResponder({
    staticKey: SR,
    ephemeralKey: ER,
    prologue: PROLOGUE,
  });
  return { initiator, responder, keys, message };
}

/** Both roles of one handshake, run to split — the KEM on both sides of the seam. */
function run(parts: ReturnType<typeof ours>): {
  m1: Uint8Array;
  m2: Uint8Array;
  a: ReturnType<IkHfsInitiator["split"]>;
  b: ReturnType<IkHfsResponder["split"]>;
} {
  const { initiator, responder, keys, message } = parts;
  const m1 = message1(initiator, keys.publicKey);
  const read = responder.readMessage1(m1);
  // Both ends see the same `h1`, and the payload signed over it arrives intact.
  expect(hex(read.payload)).toBe(hex(payload1(read.h1)));
  // The responder's `kemEncaps` input is what message 1 carried.
  expect(hex(responder.encapsulationKey)).toBe(hex(keys.publicKey));
  const sent = kemEncapsulate(responder.encapsulationKey, message);
  const m2 = write2(responder, 0, { ct: sent.cipherText, ss: sent.sharedSecret });
  // The initiator's `kemDecaps` input is what message 2 carried, and its secret
  // is the one the responder mixed in: the seam's contract, both sides.
  const ct = initiator.readMessage2(m2);
  const shared = kemDecapsulate(ct, keys.secretKey);
  expect(hex(shared)).toBe(hex(sent.sharedSecret));
  const done = initiator.finishMessage2(shared);
  expect(hex(done.payload)).toBe(hex(payload2(0, done.h2)));
  return { m1, m2, a: initiator.split(), b: responder.split() };
}

/** Message 2 with the deterministic signed payload over this responder's `h2`. */
function write2(
  responder: IkHfsResponder,
  statusByte: number,
  pair: { ct: Uint8Array; ss: Uint8Array },
): Uint8Array {
  const h2 = responder.beginMessage2(pair);
  return responder.finishMessage2(payload2(statusByte, h2));
}

/** The pinned keypair: the seed's encapsulation key and its decapsulation key. */
const PINNED_KEYS = kemKeygen(SEED);

/** Our message 1, carrying the pinned encapsulation key unless a test injects another. */
function message1(initiator: IkHfsInitiator, ek: Uint8Array = PINNED_KEYS.publicKey): Uint8Array {
  const h1 = initiator.beginMessage1(ek);
  return initiator.finishMessage1(payload1(h1));
}

/** The ciphertext/secret pair for a responder that already read message 1. */
function pairFor(
  responder: IkHfsResponder,
  message: Uint8Array = MESSAGE,
): { ct: Uint8Array; ss: Uint8Array } {
  const sent = kemEncapsulate(responder.encapsulationKey, message);
  return { ct: sent.cipherText, ss: sent.sharedSecret };
}

/** Our message 2: allow, encapsulated to the key message 1 carried. */
function allow(responder: IkHfsResponder, message: Uint8Array = MESSAGE): Uint8Array {
  return write2(responder, 0, pairFor(responder, message));
}

/** Message 2 in, its ciphertext decapsulated, the rest of the transcript: its status byte. */
function accept(
  initiator: IkHfsInitiator,
  flight: Uint8Array,
  secretKey: Uint8Array = PINNED_KEYS.secretKey,
): Uint8Array {
  const done = initiator.finishMessage2(kemDecapsulate(initiator.readMessage2(flight), secretKey));
  return done.payload.subarray(0, STATUS_PAYLOAD_BYTES);
}

/** `accept` for a ciphertext no fixture can hold (a random Bun encapsulation): Bun decapsulates. */
async function acceptNative(initiator: IkHfsInitiator, flight: Uint8Array): Promise<Uint8Array> {
  const { secretKey } = await bunKem.keygen(SEED);
  const shared = await bunKem.decapsulate(initiator.readMessage2(flight), secretKey);
  return initiator.finishMessage2(shared).payload.subarray(0, STATUS_PAYLOAD_BYTES);
}

const kindOf = (fn: () => unknown): string | undefined => {
  try {
    fn();
    return undefined;
  } catch (error) {
    return error instanceof NoiseError ? error.kind : `not-a-NoiseError: ${String(error)}`;
  }
};

/** The error a call throws, for an assertion on its message as well as its kind. */
const thrown = (fn: () => unknown): NoiseError => {
  try {
    fn();
  } catch (error) {
    if (error instanceof NoiseError) return error;
    throw error;
  }
  throw new Error("expected a NoiseError, nothing was thrown");
};

/** One transport message, encrypted by `from` and read by `to`: it decrypts only if the keys match. */
function transport(
  from: { send: { encryptWithAd(ad: Uint8Array, p: Uint8Array): Uint8Array } },
  to: { recv: { decryptWithAd(ad: Uint8Array, c: Uint8Array): Uint8Array } },
): string {
  const ct = from.send.encryptWithAd(EMPTY, status(5));
  expect(hex(to.recv.decryptWithAd(EMPTY, ct))).toBe(hex(status(5)));
  return hex(ct);
}

/** Both directions must work, and they are different keys. */
function bothWays(
  a: Parameters<typeof transport>[0] & Parameters<typeof transport>[1],
  b: Parameters<typeof transport>[0] & Parameters<typeof transport>[1],
): void {
  expect(transport(a, b)).not.toBe(transport(b, a));
}

describe("the hybrid protocol", () => {
  test("name, and the exact on-the-wire message sizes", () => {
    expect(PROTOCOL_NAME).toBe("Noise_IKhfs_25519+MLKEM768_ChaChaPoly_SHA256");
    expect(PROTOCOL_NAME).toBe(REF_NAME_IKHFS);
    // e ‖ ek ‖ s ‖ (pk ‖ sig) ‖ tag, then e ‖ ct ‖ (status ‖ pk ‖ sig) ‖ tag (6558/6415 on the wire).
    expect(IKHFS_MESSAGE_1_BYTES).toBe(6_557);
    expect(IKHFS_MESSAGE_2_BYTES).toBe(6_414);
    expect(IKHFS_MESSAGE_1_BYTES - 1).toBe(6_556);
  });

  test("our two roles agree, and each message is exactly its size", () => {
    const parts = ours();
    const { m1, m2, a, b } = run(parts);
    expect(m1.length).toBe(IKHFS_MESSAGE_1_BYTES);
    expect(m2.length).toBe(IKHFS_MESSAGE_2_BYTES);
    expect(hex(a.handshakeHash)).toBe(hex(b.handshakeHash));
    bothWays(a, b);
  });

  test("the reference initiator (Bun ML-KEM) and our responder agree", async () => {
    const ref = new RefInitiator({
      staticKey: SI,
      ephemeralKey: EI,
      remoteStatic: refPublicKey(SR),
      prologue: PROLOGUE,
      kem: { seed: SEED },
      kemOps: bunKem,
    });
    const { responder } = ours();
    const m1 = await ref.writeMessage1(refP1());
    expect(m1.length).toBe(IKHFS_MESSAGE_1_BYTES);
    responder.readMessage1(m1);
    const m2 = allow(responder);
    expect((await ref.readMessage2(m2)).subarray(0, 1)).toEqual(ALLOW);
    const b = responder.split();
    const a = ref.split();
    expect(hex(a.handshakeHash)).toBe(hex(b.handshakeHash));
    bothWays(a, b);
  });

  test("our initiator and the reference responder (Bun ML-KEM) agree", async () => {
    const ref = new RefResponder({
      staticKey: SR,
      ephemeralKey: ER,
      prologue: PROLOGUE,
      kem: { ops: bunKem },
    });
    const { initiator } = ours();
    const m1 = message1(initiator);
    await ref.readMessage1(m1);
    expect(hex(ref.remoteStatic)).toBe(hex(refPublicKey(SI)));
    const m2 = await ref.writeMessage2(refP2());
    expect(m2.length).toBe(IKHFS_MESSAGE_2_BYTES);
    expect(await acceptNative(initiator, m2)).toEqual(ALLOW);
    const a = initiator.split();
    const b = ref.split();
    expect(hex(a.handshakeHash)).toBe(hex(b.handshakeHash));
    bothWays(a, b);
  });
});

describe("the pinned transcript (vectors/noise-ikhfs-v4.json)", () => {
  test("fixed inputs give the recorded messages, hash and transport messages", () => {
    expect(pinned.protocol_name).toBe(PROTOCOL_NAME);
    expect(pinned.prologue).toBe("tentacle-e2e/4");
    // The inputs are the ones the test uses, so the vector cannot drift.
    expect(pinned.init_static).toBe(hex(SI));
    expect(pinned.init_ephemeral).toBe(hex(EI));
    expect(pinned.resp_static).toBe(hex(SR));
    expect(pinned.resp_ephemeral).toBe(hex(ER));
    expect(pinned.kem_seed).toBe(hex(SEED));
    expect(pinned.kem_message).toBe(hex(MESSAGE));
    expect(pinned.init_remote_static).toBe(hex(refPublicKey(SR)));

    const { initiator, responder } = ours();
    const m1 = message1(initiator);
    responder.readMessage1(m1);
    const m2 = allow(responder);
    expect(accept(initiator, m2)).toEqual(ALLOW);
    const a = initiator.split();
    const b = responder.split();
    const [one, two] = pinned.messages;
    if (!one || !two) throw new Error("the vector needs both handshake messages");
    expect(hex(m1)).toBe(one.ciphertext);
    expect(hex(m2)).toBe(two.ciphertext);
    expect(hex(a.handshakeHash)).toBe(pinned.handshake_hash);
    // Two transport messages each way, alternating (initiator first).
    pinned.transport.forEach((m, i) => {
      const [from, to] = i % 2 === 0 ? [a.send, b.recv] : [b.send, a.recv];
      const ct = from.encryptWithAd(EMPTY, bytes(m.plaintext));
      expect(hex(ct)).toBe(m.ciphertext);
      expect(hex(to.decryptWithAd(EMPTY, ct))).toBe(m.plaintext);
    });
  });
});

describe("no fallback", () => {
  test("a v2 reference responder refuses our message 1 (other name, other prologue)", async () => {
    const { initiator, responder } = ours();
    const m1 = message1(initiator);
    expect(responder.readMessage1(m1).payload.length).toBe(MESSAGE_1_PAYLOAD_BYTES);
    const old = new RefResponder({
      staticKey: SR,
      ephemeralKey: ER,
      prologue: new TextEncoder().encode("tentacle-e2e/2"),
    });
    await expect(old.readMessage1(m1)).rejects.toThrow();
  });

  test("our initiator cannot read a classical v2 message 2 either", async () => {
    const prologue2 = new TextEncoder().encode("tentacle-e2e/2");
    const oldInitiator = new RefInitiator({
      staticKey: SI,
      ephemeralKey: EI,
      remoteStatic: refPublicKey(SR),
      prologue: prologue2,
    });
    const oldResponder = new RefResponder({ staticKey: SR, ephemeralKey: ER, prologue: prologue2 });
    await oldResponder.readMessage1(await oldInitiator.writeMessage1(EMPTY));
    const oldMessage2 = await oldResponder.writeMessage2(ALLOW);
    const { initiator } = ours();
    message1(initiator);
    expect(() => initiator.readMessage2(oldMessage2)).toThrow(NoiseError);
  });
});

describe("the KEM secret is load-bearing", () => {
  test("the same X25519 keys with another kemMessage (32 B) give other transport keys", () => {
    const one = ours();
    const other = ours({ message: OTHER_MESSAGE });
    const x = run(one);
    const y = run(other);
    expect(hex(x.a.handshakeHash)).not.toBe(hex(y.a.handshakeHash));
    expect(transport(x.a, x.b)).not.toBe(transport(y.a, y.b));
  });

  test("the same X25519 keys with another kemSeed (64 B) give another transcript", () => {
    const one = ours();
    const other = ours({ seed: OTHER_SEED });
    expect(hex(run(one).a.handshakeHash)).not.toBe(hex(run(other).a.handshakeHash));
  });
});

describe("exact lengths, checked before any DH", () => {
  const wrong = [
    ["one byte short", -1],
    ["one byte long", 1],
    ["empty", 0],
    ["the v2 size", 96],
  ] as const;

  // An all-zero ephemeral is a low-order point: if the length check were not
  // FIRST, the DH would complain instead (`low-order`), which names the ordering.
  const sized = (length: number, delta: number): Uint8Array => {
    const m = new Uint8Array(delta === 0 ? 0 : delta === 96 ? 96 : length + delta);
    m.fill(0xaa);
    m.fill(0x00, 0, DHLEN);
    return m;
  };

  for (const [what, delta] of wrong) {
    test(`message 1, ${what} → the length check, before any DH`, () => {
      const { responder } = ours();
      const error = thrown(() => responder.readMessage1(sized(IKHFS_MESSAGE_1_BYTES, delta)));
      expect(error.kind).toBe("handshake-failed");
      expect(error.message).toContain(`${IKHFS_MESSAGE_1_BYTES} bytes`);
    });

    test(`message 2, ${what} → the length check, before any DH`, () => {
      const { initiator, responder } = ours();
      responder.readMessage1(message1(initiator));
      const error = thrown(() => initiator.readMessage2(sized(IKHFS_MESSAGE_2_BYTES, delta)));
      expect(error.kind).toBe("handshake-failed");
      expect(error.message).toContain(`${IKHFS_MESSAGE_2_BYTES} bytes`);
    });
  }

  for (const delta of [-1, 1]) {
    test(`a message 1 payload ${delta} byte off its fixed size is refused when written`, () => {
      const { initiator } = ours();
      initiator.beginMessage1(PINNED_KEYS.publicKey);
      const error = thrown(() =>
        initiator.finishMessage1(new Uint8Array(MESSAGE_1_PAYLOAD_BYTES + delta)),
      );
      expect(error.message).toContain(`${MESSAGE_1_PAYLOAD_BYTES} bytes`);
    });

    test(`a message 2 payload ${delta} byte off its fixed size is refused when written`, () => {
      const { initiator, responder } = ours();
      responder.readMessage1(message1(initiator));
      responder.beginMessage2(pairFor(responder));
      const error = thrown(() =>
        responder.finishMessage2(new Uint8Array(MESSAGE_2_PAYLOAD_BYTES + delta)),
      );
      expect(error.message).toContain(`${MESSAGE_2_PAYLOAD_BYTES} bytes`);
    });
  }

  test("the payload cannot be written before the transcript hash it is signed over", () => {
    const { initiator, responder } = ours();
    expect(kindOf(() => initiator.finishMessage1(payload1(new Uint8Array(32))))).toBe(
      "handshake-failed",
    );
    expect(kindOf(() => responder.finishMessage2(payload2(0, new Uint8Array(32))))).toBe(
      "handshake-failed",
    );
  });

  test("injected KEM values are length-checked before any mixKey", () => {
    const one = ours();
    const shortEk = PINNED_KEYS.publicKey.subarray(1);
    const ekError = thrown(() => message1(one.initiator, shortEk));
    expect(ekError.kind).toBe("handshake-failed");
    expect(ekError.message).toContain(`${KEM_PUBLIC_KEY_BYTES} bytes`);

    for (const [field, value] of [
      ["ct", new Uint8Array(KEM_CIPHERTEXT_BYTES - 1)],
      ["ct", new Uint8Array(KEM_CIPHERTEXT_BYTES + 1)],
      ["ss", new Uint8Array(KEM_SHARED_SECRET_BYTES - 1)],
      ["ss", new Uint8Array(64)],
    ] as const) {
      // A fresh responder per case: a refused write still advances the step.
      const case_ = ours();
      case_.responder.readMessage1(message1(case_.initiator));
      const valid = pairFor(case_.responder);
      const broken = {
        ct: field === "ct" ? value : valid.ct,
        ss: field === "ss" ? value : valid.ss,
      };
      const error = thrown(() => case_.responder.beginMessage2(broken));
      expect(error.kind).toBe("handshake-failed");
      expect(error.message).toContain("ML-KEM");
    }
  });

  test("finishMessage2 before readMessage2, or with a short secret, is refused", () => {
    const one = ours();
    const outOfOrder = thrown(() => one.initiator.finishMessage2(PINNED_KEYS.secretKey));
    expect(outOfOrder.kind).toBe("handshake-failed");
    expect(outOfOrder.message).toContain("out of order");

    const { initiator, responder } = ours();
    responder.readMessage1(message1(initiator));
    initiator.readMessage2(allow(responder));
    const short = thrown(() => initiator.finishMessage2(new Uint8Array(31)));
    expect(short.kind).toBe("handshake-failed");
    expect(short.message).toContain("shared secret must be 32 bytes");
  });
});

describe("tampering with the KEM fields", () => {
  const E1_START = 32;
  const E1_END = 32 + KEM_PUBLIC_KEY_BYTES + 16;
  const EKEM1_START = 32;
  const EKEM1_END = 32 + KEM_CIPHERTEXT_BYTES + 16;

  for (const [name, at] of [
    ["first", 0],
    ["middle", "mid"],
    ["last", -1],
  ] as const) {
    test(`e1, ${name} byte flipped → the responder refuses it (AEAD)`, () => {
      const { initiator, responder } = ours();
      const m1 = Uint8Array.from(message1(initiator));
      const i =
        at === "mid"
          ? E1_START + Math.floor((E1_END - E1_START) / 2)
          : at < 0
            ? E1_END - 1
            : E1_START + at;
      m1[i] = (m1[i] ?? 0) ^ 0x01;
      expect(kindOf(() => responder.readMessage1(m1))).toBe("handshake-failed");
    });

    test(`ekem1, ${name} byte flipped → the initiator refuses it (AEAD)`, () => {
      const { initiator, responder } = ours();
      responder.readMessage1(message1(initiator));
      const m2 = Uint8Array.from(allow(responder));
      const i =
        at === "mid"
          ? EKEM1_START + Math.floor((EKEM1_END - EKEM1_START) / 2)
          : at < 0
            ? EKEM1_END - 1
            : EKEM1_START + at;
      m2[i] = (m2[i] ?? 0) ^ 0x01;
      expect(kindOf(() => initiator.readMessage2(m2))).toBe("handshake-failed");
    });
  }
});

describe("bad keys under a valid tag (built with the reference)", () => {
  test("an ek with a coefficient ≥ q → no message 2, the encapsulation refuses it", async () => {
    const crafted = Uint8Array.from((await bunKem.keygen(SEED)).publicKey);
    // FIPS 203 packs e_k in 12-bit values; 0xff 0xff 0xff decodes to 4095 ≥ q = 3329.
    crafted.set([0xff, 0xff, 0xff], KEM_PUBLIC_KEY_BYTES - 35);
    const ref = new RefInitiator({
      staticKey: SI,
      ephemeralKey: EI,
      remoteStatic: refPublicKey(SR),
      prologue: PROLOGUE,
      kem: { publicKey: crafted },
      kemOps: bunKem,
    });
    const { responder } = ours();
    const m1 = await ref.writeMessage1(refP1());
    // The tag is valid, so message 1 reads (and the initiator is authenticated)…
    responder.readMessage1(m1);
    // …and the encapsulation key check is the backend's, which never guesses:
    // the key reaches `encapsulationKey` as sent, and encapsulating to it throws.
    expect(hex(responder.encapsulationKey)).toBe(hex(crafted));
    expect(() => allow(responder)).toThrow(KemError);
  });

  test("a well-formed ct for another key → handshake-failed, never `denied`", async () => {
    const elsewhere: RefKem = {
      keygen: bunKem.keygen,
      decapsulate: bunKem.decapsulate,
      async encapsulate() {
        const other = await bunKem.keygen(fill(KEM_SEED_BYTES, 0x44));
        return bunKem.encapsulate(other.publicKey);
      },
    };
    const ref = new RefResponder({
      staticKey: SR,
      ephemeralKey: ER,
      prologue: PROLOGUE,
      kem: { ops: elsewhere },
    });
    const { initiator } = ours();
    await ref.readMessage1(message1(initiator));
    const m2 = await ref.writeMessage2(refP2());
    // The ciphertext decrypts (its tag is the responder's own), but the secret it
    // decapsulates to is not the responder's: the status tag is what refuses.
    const ct = initiator.readMessage2(m2);
    const wrong = await bunKem.decapsulate(ct, (await bunKem.keygen(SEED)).secretKey);
    expect(kindOf(() => initiator.finishMessage2(wrong))).toBe("handshake-failed");
  });
});
