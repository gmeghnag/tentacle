/**
 * E2E v4's hybrid authentication (docs/feat/pq-identity.md O1/O2): each end
 * proves an ML-DSA-65 key whose fingerprint the other pinned, by a signature
 * over the transcript hash. Real `bunPq`, distinct keys per role.
 */
import { describe, expect, test } from "bun:test";
import { type ByteCarrier, type CarrierFrame, createByteCarrierPair } from "../src/channel.ts";
import {
  type PqIdentity,
  type PqVerify,
  type SecureChannel,
  noiseInitiator,
  noiseResponder,
  publicKeyOf,
} from "../src/noise-channel.ts";
import {
  IKHFS_MESSAGE_1_BYTES,
  IKHFS_MESSAGE_2_BYTES,
  MESSAGE_1_PAYLOAD_BYTES,
  MESSAGE_2_PAYLOAD_BYTES,
  NoiseError,
} from "../src/noise.ts";
import { bunPq } from "../src/pq-bun.ts";
import { CTX_INITIATOR, CTX_INITIATOR_BYTES, PQ_ID_PREFIX, pqIdOf } from "../src/pq-identity.ts";
import { MLDSA_SIGNATURE_BYTES } from "../src/pq-native.ts";
import { pqTestIdentity } from "./support/pq-test-identity.ts";

const DEVICE_PQ = await pqTestIdentity(0x11);
const COMPUTER_PQ = await pqTestIdentity(0x22);
const STRANGER_PQ = await pqTestIdentity(0x33);
const key = (n: number): Uint8Array => new Uint8Array(32).fill(n);
const DAEMON = key(1);
const DAEMON_PUB = publicKeyOf(DAEMON);
const DEVICE = key(2);
const DEVICE_PUB = publicKeyOf(DEVICE);

function rng(seed = 100): (n: number) => Uint8Array {
  let next = seed;
  return (n) => new Uint8Array(n).fill(next++ & 0xff);
}

/** A carrier that counts what this end sent. */
function counting(raw: ByteCarrier): { ch: ByteCarrier; sent: CarrierFrame[] } {
  const sent: CarrierFrame[] = [];
  const ch: ByteCarrier = {
    send: (d: CarrierFrame) => {
      sent.push(d);
      raw.send(d as Uint8Array);
    },
    close: () => raw.close(),
    setOnMessage: (h) => raw.setOnMessage(h),
    setOnClose: (h) => raw.setOnClose(h),
  } as ByteCarrier;
  return { ch, sent };
}

function countingVerify(): { verify: PqVerify; calls: () => number } {
  let calls = 0;
  return {
    verify: (pk, m, s, c) => {
      calls += 1;
      return bunPq.sigVerify(pk, m, s, c);
    },
    calls: () => calls,
  };
}

type Settled<T> = { ok: true; value: T } | { ok: false; error: unknown };
const settle = <T>(p: Promise<T>): Promise<Settled<T>> =>
  p.then(
    (value) => ({ ok: true as const, value }),
    (error: unknown) => ({ ok: false as const, error }),
  );
const kind = (s: Settled<unknown>): string | undefined =>
  !s.ok && s.error instanceof NoiseError ? s.error.kind : undefined;

interface RunOptions {
  initiatorIdentity?: PqIdentity;
  responderIdentity?: PqIdentity;
  pinned?: Uint8Array;
  allow?: boolean;
  initiatorVerify?: PqVerify;
  responderVerify?: PqVerify;
  onAuthorize?: (remoteStatic: Uint8Array, remotePqId: Uint8Array) => void;
}

async function run(o: RunOptions = {}) {
  const [a, b] = createByteCarrierPair();
  const ia = counting(a);
  const rb = counting(b);
  const [ini, res] = await Promise.all([
    settle(
      noiseInitiator(ia.ch, {
        kem: bunPq,
        identity: o.initiatorIdentity ?? DEVICE_PQ.identity,
        verify: o.initiatorVerify ?? bunPq.sigVerify,
        remotePqId: o.pinned ?? COMPUTER_PQ.pqId,
        staticKey: DEVICE,
        remoteStatic: DAEMON_PUB,
        random: rng(),
        handshakeTimeoutMs: 2_000,
      }),
    ),
    settle(
      noiseResponder(rb.ch, {
        kem: bunPq,
        identity: o.responderIdentity ?? COMPUTER_PQ.identity,
        verify: o.responderVerify ?? bunPq.sigVerify,
        staticKey: DAEMON,
        authorize: (k, id) => {
          o.onAuthorize?.(k, id);
          return o.allow ?? true;
        },
        random: rng(60),
        handshakeTimeoutMs: 2_000,
      }),
    ),
  ]);
  return { ini, res, initiatorSent: ia.sent, responderSent: rb.sent };
}

const same = (x: Uint8Array, y: Uint8Array): boolean =>
  x.length === y.length && x.every((v, i) => v === y[i]);

describe("E2E v4 identity: wire shape", () => {
  test("payload and message lengths are fixed: 6557 / 6414 (+1 version byte)", () => {
    expect(MESSAGE_1_PAYLOAD_BYTES).toBe(1952 + 3309);
    expect(MESSAGE_2_PAYLOAD_BYTES).toBe(1 + 1952 + 3309);
    expect(IKHFS_MESSAGE_1_BYTES).toBe(6557);
    expect(IKHFS_MESSAGE_2_BYTES).toBe(6414);
  });

  test("the fingerprint is SHA-256 over the prefix and the key", () => {
    expect(PQ_ID_PREFIX).toBe("tentacle-pq-id/1");
    const id = pqIdOf(DEVICE_PQ.publicKey);
    expect(id.length).toBe(32);
    expect(same(id, pqIdOf(COMPUTER_PQ.publicKey))).toBe(false);
    expect(() => pqIdOf(new Uint8Array(32))).toThrow();
  });
});

describe("E2E v4 identity: both ends prove their ML-DSA key", () => {
  test("a real round trip: each side learns the other's static key AND fingerprint", async () => {
    let seenPqId: Uint8Array | undefined;
    const r = await run({
      onAuthorize: (_k, id) => {
        seenPqId = id;
      },
    });
    if (!r.ini.ok || !r.res.ok) throw new Error("handshake failed");
    const c: SecureChannel = r.ini.value;
    const d: SecureChannel = r.res.value;
    expect(same(c.remotePqId, COMPUTER_PQ.pqId)).toBe(true);
    expect(same(d.remotePqId, DEVICE_PQ.pqId)).toBe(true);
    expect(same(d.remoteStatic, DEVICE_PUB)).toBe(true);
    expect(seenPqId && same(seenPqId, DEVICE_PQ.pqId)).toBe(true);
    expect(r.initiatorSent.map((f) => (f as Uint8Array).length).slice(0, 1)).toEqual([6558]);
    expect(r.responderSent.map((f) => (f as Uint8Array).length).slice(0, 1)).toEqual([6415]);
  });

  test("the responder's key is not the pinned one → handshake-failed, its signature never verified", async () => {
    const v = countingVerify();
    const r = await run({ pinned: STRANGER_PQ.pqId, initiatorVerify: v.verify });
    expect(kind(r.ini)).toBe("handshake-failed");
    expect((r.ini as { error: Error }).error.message).toContain("pinned");
    expect(v.calls()).toBe(0);
  });

  test("a responder whose key matches the pin but signs with the other role's ctx → handshake-failed", async () => {
    const r = await run({
      responderIdentity: {
        publicKey: COMPUTER_PQ.publicKey,
        sign: (m) => bunPq.sigSign(COMPUTER_PQ.seed, m, CTX_INITIATOR_BYTES),
      },
    });
    expect(kind(r.ini)).toBe("handshake-failed");
    expect(CTX_INITIATOR).toBe("tentacle-e2e/4 initiator");
  });

  test("a responder that signs another hash (wrong h) → handshake-failed", async () => {
    const r = await run({
      responderIdentity: {
        publicKey: COMPUTER_PQ.publicKey,
        sign: (_m, ctx) => bunPq.sigSign(COMPUTER_PQ.seed, new Uint8Array(32), ctx),
      },
    });
    expect(kind(r.ini)).toBe("handshake-failed");
  });

  test("a forged deny (garbage signature) is handshake-failed, never `denied`", async () => {
    const r = await run({
      allow: false,
      responderIdentity: {
        publicKey: COMPUTER_PQ.publicKey,
        sign: async () => new Uint8Array(MLDSA_SIGNATURE_BYTES),
      },
    });
    expect(kind(r.ini)).toBe("handshake-failed");
  });

  test("a genuine signed deny is `denied`", async () => {
    const r = await run({ allow: false });
    expect(kind(r.ini)).toBe("denied");
  });

  test("an allowed initiator with a bad signature → handshake-failed, no message 2", async () => {
    const r = await run({
      initiatorIdentity: {
        publicKey: DEVICE_PQ.publicKey,
        sign: (_m, ctx) => bunPq.sigSign(DEVICE_PQ.seed, new Uint8Array(32), ctx),
      },
    });
    expect(kind(r.res)).toBe("handshake-failed");
    expect(r.responderSent).toEqual([]);
  });

  test("an initiator presenting someone else's key cannot sign for it → handshake-failed", async () => {
    const r = await run({
      initiatorIdentity: { publicKey: STRANGER_PQ.publicKey, sign: DEVICE_PQ.identity.sign },
    });
    expect(kind(r.res)).toBe("handshake-failed");
    expect(r.responderSent).toEqual([]);
  });

  test("a denied stranger costs no verify: the responder's verify count stays 0", async () => {
    const v = countingVerify();
    const r = await run({ allow: false, responderVerify: v.verify });
    expect(kind(r.ini)).toBe("denied");
    expect(v.calls()).toBe(0);
  });

  test("a verifier that throws is a failed check, not an allow", async () => {
    const r = await run({
      responderVerify: async () => {
        throw new Error("boom");
      },
    });
    expect(kind(r.res)).toBe("handshake-failed");
  });
});

describe("E2E v4 identity: the signer fails", () => {
  test("the initiator's signer throws → handshake-failed, nothing sent, no key material", async () => {
    const r = await run({
      initiatorIdentity: {
        publicKey: DEVICE_PQ.publicKey,
        sign: async () => {
          throw new Error("secret-seed-bytes");
        },
      },
    });
    expect(kind(r.ini)).toBe("handshake-failed");
    expect((r.ini as { error: Error }).error.message).not.toContain("secret");
    expect(r.initiatorSent).toEqual([]);
  });

  test("the responder's signer throws → handshake-failed, no message 2", async () => {
    const r = await run({
      responderIdentity: {
        publicKey: COMPUTER_PQ.publicKey,
        sign: async () => {
          throw new Error("x");
        },
      },
    });
    expect(kind(r.res)).toBe("handshake-failed");
    expect(r.responderSent).toEqual([]);
  });

  test("a close while the initiator signs → closed, message 1 never sent", async () => {
    const [a] = createByteCarrierPair();
    const ia = counting(a);
    let release: (() => void) | undefined;
    const p = settle(
      noiseInitiator(ia.ch, {
        kem: bunPq,
        identity: {
          publicKey: DEVICE_PQ.publicKey,
          sign: (m, c) =>
            new Promise<void>((r) => {
              release = r;
            }).then(() => bunPq.sigSign(DEVICE_PQ.seed, m, c)),
        },
        verify: bunPq.sigVerify,
        remotePqId: COMPUTER_PQ.pqId,
        staticKey: DEVICE,
        remoteStatic: DAEMON_PUB,
        random: rng(),
      }),
    );
    const deadline = Date.now() + 2_000;
    while (!release) {
      if (Date.now() > deadline) throw new Error("signer never called");
      await new Promise((r) => setTimeout(r, 1));
    }
    a.close();
    release();
    const s = await p;
    expect(kind(s)).toBe("closed");
    await new Promise((r) => setTimeout(r, 20));
    expect(ia.sent).toEqual([]);
  });

  test("a hanging responder signer → the handshake timer fails it, no message 2", async () => {
    const [a, b] = createByteCarrierPair();
    const rb = counting(b);
    const res = settle(
      noiseResponder(rb.ch, {
        kem: bunPq,
        identity: { publicKey: COMPUTER_PQ.publicKey, sign: () => new Promise(() => {}) },
        verify: bunPq.sigVerify,
        staticKey: DAEMON,
        authorize: () => true,
        random: rng(60),
        handshakeTimeoutMs: 300,
      }),
    );
    void settle(
      noiseInitiator(a, {
        kem: bunPq,
        ...DEVICE_PQ,
        verify: bunPq.sigVerify,
        remotePqId: COMPUTER_PQ.pqId,
        staticKey: DEVICE,
        remoteStatic: DAEMON_PUB,
        random: rng(),
        handshakeTimeoutMs: 300,
      }),
    );
    expect(kind(await res)).toBe("timeout");
    expect(rb.sent).toEqual([]);
  });
});
