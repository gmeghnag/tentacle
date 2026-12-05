/**
 * QR v3's size (docs/feat/pq-identity.md O4, Tests "QR module count at ECC L
 * recorded"): the `q=` fingerprint adds 46 characters to the line `tentacle
 * pair` prints; the eval measured 59×59 modules at ECC L (`docs/eval/pq-auth.md`
 * :200-205). This pins the measured count for a realistic payload so a later
 * field cannot silently push the code past what a phone camera reads at a glance.
 */
import { describe, expect, test } from "bun:test";
import { PAIRING_PAYLOAD_VERSION, formatPairingPayload } from "@tentacle/protocol";
import { encode } from "uqr";

describe("QR v3 module count (ECC L)", () => {
  test("a LAN + relay payload with a project label is 59×59 modules", () => {
    const line = formatPairingPayload({
      v: PAIRING_PAYLOAD_VERSION,
      key: new Uint8Array(32).fill(0xa5),
      pqId: new Uint8Array(32).fill(0x5a),
      computer: "MacBook-Pro",
      code: "K7M2QX9AB3",
      addresses: ["ws://192.0.2.10:4000/e2e", `wss://relay.example.net/d/${"A".repeat(22)}/e2e`],
      project: "tentacle",
    });
    expect(line).toContain("&q=");
    const { size } = encode(line, { ecc: "L" });
    // Measured 2026-12-05: 59 (version 11), the same as the eval measured.
    expect(size).toBe(59);
  });
});
