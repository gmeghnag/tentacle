/**
 * E2E v4 test identities for the daemon's tests (docs/feat/pq-identity.md): a
 * device dialling a real `acceptDevice` signs with `TEST_PQ` (registered as
 * `TEST_PQ_ID`) and pins THIS computer's fingerprint, derived from the seed
 * `identity-pq.json` holds — exactly what the QR's `q=` carries.
 */
import { TEST_PQ, TEST_PQ_ID } from "../../../transport/test/support/pq-test-identity.ts";
import { computerPq } from "../../src/device-accept.ts";
import { type DeviceIdentity, readIdentity } from "../../src/device-store.ts";

export { TEST_PQ, TEST_PQ_ID };

/**
 * The fingerprints a test spreads into `claimPairing` when it plays the daemon
 * without a channel: the device's is `TEST_PQ_ID` (what it registers with); the
 * computer's only feeds the claim's SAS.
 */
export const PQ_CLAIM = {
  devicePqId: TEST_PQ_ID,
  computerPqId: new Uint8Array(32).fill(0x70),
} as const;

/** The computer's ML-DSA-65 fingerprint for `configDir` (its identity must exist). */
export async function computerPqIdOf(configDir: string): Promise<Uint8Array> {
  const identity = readIdentity(configDir);
  if (!identity.ok) throw new Error(identity.reason);
  return (await computerPq(identity.identity.pqSeed)).pqId;
}

/**
 * What a device's initiator options need to dial a daemon: its config dir, its
 * `DeviceIdentity`, or the computer's ML-DSA seed itself.
 */
export async function devicePq(computer: string | DeviceIdentity | Uint8Array) {
  const remotePqId =
    typeof computer === "string"
      ? await computerPqIdOf(computer)
      : (await computerPq(computer instanceof Uint8Array ? computer : computer.pqSeed)).pqId;
  return { identity: TEST_PQ.identity, verify: TEST_PQ.verify, remotePqId };
}
