/**
 * The hybrid handshake `Noise_IKhfs_25519+MLKEM768_ChaChaPoly_SHA256`
 * (docs/feat/e2e-pq-kex.md, Tests 2–7): our `IkHfs*` against the independent
 * reference (`support/ik-reference.ts`, Bun's own ML-KEM), the pinned transcript
 * of fixed inputs, the KEM secret's role, exact message lengths, and both
 * tamper and bad-key paths.
 */
import { describe, expect, test } from "bun:test";
import {
  KEM_CIPHERTEXT_BYTES,
  KEM_MESSAGE_BYTES,
  KEM_PUBLIC_KEY_BYTES,
  KEM_SEED_BYTES,
} from "../src/kem.ts";
import {
  DHLEN,
  IKHFS_MESSAGE_1_BYTES,
  IKHFS_MESSAGE_2_BYTES,
  IkHfsInitiator,
  IkHfsResponder,
  NoiseError,
  PROTOCOL_NAME,
  STATUS_PAYLOAD_BYTES,
} from "../src/noise.ts";
import {
  REF_NAME_IKHFS,
  RefInitiator,
  type RefKem,
  RefResponder,
  bunKem,
  refPublicKey,
} from "./support/ik-reference.ts";
import pinned from "./vectors/noise-ikhfs-v3.json";

const PROLOGUE = new TextEncoder().encode("tentacle-e2e/3");
const EMPTY = new Uint8Array(0);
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
  const initiator = new IkHfsInitiator({
    staticKey: SI,
    ephemeralKey: EI,
    remoteStatic: refPublicKey(SR),
    kemSeed: overrides.seed ?? SEED,
    prologue: PROLOGUE,
  });
  const responder = new IkHfsResponder({
    staticKey: SR,
    ephemeralKey: ER,
    kemMessage: overrides.message ?? MESSAGE,
    prologue: PROLOGUE,
  });
  return { initiator, responder };
}

/** Both roles of one handshake, run to split. */
function run(
  initiator: IkHfsInitiator,
  responder: IkHfsResponder,
): {
  m1: Uint8Array;
  m2: Uint8Array;
  a: ReturnType<IkHfsInitiator["split"]>;
  b: ReturnType<IkHfsResponder["split"]>;
} {
  const m1 = initiator.writeMessage1(EMPTY);
  responder.readMessage1(m1);
  const m2 = responder.writeMessage2(ALLOW);
  initiator.readMessage2(m2);
  return { m1, m2, a: initiator.split(), b: responder.split() };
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
    // e ‖ ek ‖ s ‖ tag, then e ‖ ct ‖ status ‖ tag — the plan's table (1296/1153, 1297/1154 on the wire).
    expect(IKHFS_MESSAGE_1_BYTES).toBe(1_296);
    expect(IKHFS_MESSAGE_2_BYTES).toBe(1_153);
    expect(IKHFS_MESSAGE_1_BYTES - 1).toBe(1_295);
  });

  test("our two roles agree, and each message is exactly its size", () => {
    const { initiator, responder } = ours();
    const { m1, m2, a, b } = run(initiator, responder);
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
    const m1 = await ref.writeMessage1(EMPTY);
    expect(m1.length).toBe(IKHFS_MESSAGE_1_BYTES);
    responder.readMessage1(m1);
    const m2 = responder.writeMessage2(ALLOW);
    expect(await ref.readMessage2(m2)).toEqual(ALLOW);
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
    const m1 = initiator.writeMessage1(EMPTY);
    await ref.readMessage1(m1);
    expect(hex(ref.remoteStatic)).toBe(hex(refPublicKey(SI)));
    const m2 = await ref.writeMessage2(ALLOW);
    expect(m2.length).toBe(IKHFS_MESSAGE_2_BYTES);
    expect(initiator.readMessage2(m2)).toEqual(ALLOW);
    const a = initiator.split();
    const b = ref.split();
    expect(hex(a.handshakeHash)).toBe(hex(b.handshakeHash));
    bothWays(a, b);
  });
});

describe("the pinned transcript (vectors/noise-ikhfs-v3.json)", () => {
  test("fixed inputs give the recorded messages, hash and transport messages", () => {
    expect(pinned.protocol_name).toBe(PROTOCOL_NAME);
    expect(pinned.prologue).toBe("tentacle-e2e/3");
    // The inputs are the ones the test uses, so the vector cannot drift.
    expect(pinned.init_static).toBe(hex(SI));
    expect(pinned.init_ephemeral).toBe(hex(EI));
    expect(pinned.resp_static).toBe(hex(SR));
    expect(pinned.resp_ephemeral).toBe(hex(ER));
    expect(pinned.kem_seed).toBe(hex(SEED));
    expect(pinned.kem_message).toBe(hex(MESSAGE));
    expect(pinned.init_remote_static).toBe(hex(refPublicKey(SR)));

    const { initiator, responder } = ours();
    const m1 = initiator.writeMessage1(EMPTY);
    responder.readMessage1(m1);
    const m2 = responder.writeMessage2(ALLOW);
    initiator.readMessage2(m2);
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
    const m1 = initiator.writeMessage1(EMPTY);
    expect(await responder.readMessage1(m1)).toEqual(EMPTY);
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
    initiator.writeMessage1(EMPTY);
    expect(() => initiator.readMessage2(oldMessage2)).toThrow(NoiseError);
  });
});

describe("the KEM secret is load-bearing", () => {
  test("the same X25519 keys with another kemMessage (32 B) give other transport keys", () => {
    const one = ours();
    const other = ours({ message: OTHER_MESSAGE });
    const x = run(one.initiator, one.responder);
    const y = run(other.initiator, other.responder);
    expect(hex(x.a.handshakeHash)).not.toBe(hex(y.a.handshakeHash));
    expect(transport(x.a, x.b)).not.toBe(transport(y.a, y.b));
  });

  test("the same X25519 keys with another kemSeed (64 B) give another transcript", () => {
    const one = ours();
    const other = ours({ seed: OTHER_SEED });
    expect(hex(run(one.initiator, one.responder).a.handshakeHash)).not.toBe(
      hex(run(other.initiator, other.responder).a.handshakeHash),
    );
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
      responder.readMessage1(initiator.writeMessage1(EMPTY));
      const error = thrown(() => initiator.readMessage2(sized(IKHFS_MESSAGE_2_BYTES, delta)));
      expect(error.kind).toBe("handshake-failed");
      expect(error.message).toContain(`${IKHFS_MESSAGE_2_BYTES} bytes`);
    });
  }

  test("a message 1 with a payload is refused when written (its size is fixed)", () => {
    const { initiator } = ours();
    expect(kindOf(() => initiator.writeMessage1(Uint8Array.of(1, 2, 3)))).toBe("handshake-failed");
  });

  test("a status that is not one byte is refused when written", () => {
    const { initiator, responder } = ours();
    responder.readMessage1(initiator.writeMessage1(EMPTY));
    expect(kindOf(() => responder.writeMessage2(Uint8Array.of(0, 0)))).toBe("handshake-failed");
    expect(kindOf(() => responder.writeMessage2(EMPTY))).toBe("handshake-failed");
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
      const m1 = Uint8Array.from(initiator.writeMessage1(EMPTY));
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
      responder.readMessage1(initiator.writeMessage1(EMPTY));
      const m2 = Uint8Array.from(responder.writeMessage2(ALLOW));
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
  test("an ek with a coefficient ≥ q → no message 2, handshake-failed", async () => {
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
    const m1 = await ref.writeMessage1(EMPTY);
    // The tag is valid, so message 1 reads (and the initiator is authenticated)…
    responder.readMessage1(m1);
    // …and the encapsulation key check is what refuses, as handshake-failed.
    expect(kindOf(() => responder.writeMessage2(ALLOW))).toBe("handshake-failed");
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
    await ref.readMessage1(initiator.writeMessage1(EMPTY));
    const m2 = await ref.writeMessage2(ALLOW);
    expect(kindOf(() => initiator.readMessage2(m2))).toBe("handshake-failed");
  });
});
