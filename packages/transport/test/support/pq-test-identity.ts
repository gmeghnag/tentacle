import { bunPq } from "../../src/pq-bun.ts";
/**
 * Deterministic ML-DSA-65 identities for tests (E2E v4, docs/feat/pq-identity.md).
 * `TEST_PQ` is ONE key usable by both roles — spread into an initiator AND a
 * responder's options when the test is about something else than identity.
 * Tests ABOUT identity build distinct keys with `pqTestIdentity(seedByte)`.
 */
import { pqIdOf } from "../../src/pq-identity.ts";

export interface PqTestIdentity {
  readonly seed: Uint8Array;
  readonly publicKey: Uint8Array;
  readonly pqId: Uint8Array;
  readonly identity: {
    readonly publicKey: Uint8Array;
    sign(message: Uint8Array, context: Uint8Array): Promise<Uint8Array>;
  };
}

export async function pqTestIdentity(seedByte: number): Promise<PqTestIdentity> {
  const seed = new Uint8Array(32).fill(seedByte);
  const publicKey = await bunPq.sigPublicKey(seed);
  return {
    seed,
    publicKey,
    pqId: pqIdOf(publicKey),
    identity: { publicKey, sign: (message, context) => bunPq.sigSign(seed, message, context) },
  };
}

const shared = await pqTestIdentity(0x5a);

/** Spread into either role: `identity`, `verify`, and (read by an initiator) `remotePqId`. */
export const TEST_PQ = {
  identity: shared.identity,
  verify: bunPq.sigVerify,
  remotePqId: shared.pqId,
} as const;

export const TEST_PQ_SEED: Uint8Array = shared.seed;
export const TEST_PQ_ID: Uint8Array = shared.pqId;
