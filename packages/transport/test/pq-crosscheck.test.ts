/**
 * `vectors/pq-crosscheck-v1.json` is Bun's (BoringSSL) own output — the bytes
 * the app's native backends will have to reproduce (docs/feat/pq-native-computer.md,
 * Tests "Cross-check fixtures"). It proves nothing by itself, so this file
 * checks it against the INDEPENDENT reference: noble derives the same `ek` from
 * each `d ‖ z`, decapsulates each ciphertext to the same secret (including the
 * implicit-rejection row, which no NIST table publishes as a pair), and verifies
 * the ML-DSA signature with its context. Each implementation's correctness comes
 * from the ACVP tables; this pins their INTEROPERABILITY.
 */
import { describe, expect, test } from "bun:test";
import { ml_dsa65 } from "@noble/post-quantum/ml-dsa.js";
import { kemDecapsulate, kemKeygen } from "../src/kem.ts";
import { bunPq } from "../src/pq-bun.ts";
import crosscheck from "./vectors/pq-crosscheck-v1.json";

const bytes = (hex: string): Uint8Array => Uint8Array.from(Buffer.from(hex, "hex"));
const hex = (b: Uint8Array): string => Buffer.from(b).toString("hex").toUpperCase();

describe("the cross-check fixture is Bun's, and the reference reproduces it", () => {
  test("every KEM row's ek is the seed's, and its secret the ciphertext's", () => {
    expect(crosscheck.kem.length).toBe(3);
    for (const row of crosscheck.kem) {
      const seed = bytes(row.seed);
      const keys = kemKeygen(seed);
      if (row.ek !== undefined) expect(hex(keys.publicKey)).toBe(row.ek);
      expect(hex(kemDecapsulate(bytes(row.ct), keys.secretKey))).toBe(row.ss);
    }
  });

  test("the implicit-rejection row is NOT the honest secret (a verifier cannot pass by ignoring ct)", () => {
    const row = crosscheck.kem[2];
    if (!row) throw new Error("no implicit-rejection row");
    const keys = kemKeygen(bytes(row.seed));
    // Its ciphertext belongs to another key: FIPS 203 answers J(z ‖ c).
    expect(row.ek).toBeUndefined();
    expect(hex(kemDecapsulate(bytes(row.ct), keys.secretKey))).toBe(row.ss);
    expect(row.ss).not.toBe(
      hex(kemDecapsulate(bytes(row.ct), kemKeygen(new Uint8Array(64).fill(7)).secretKey)),
    );
  });

  test("noble verifies the ML-DSA row with its context, and not without it", async () => {
    const row = crosscheck.mldsa;
    const keys = ml_dsa65.keygen(bytes(row.seed));
    expect(hex(keys.publicKey)).toBe(row.pk);
    const message = bytes(row.msg);
    const context = new TextEncoder().encode(row.ctx);
    expect(ml_dsa65.verify(bytes(row.sig), message, bytes(row.pk), { context })).toBe(true);
    expect(
      ml_dsa65.verify(bytes(row.sig), message, bytes(row.pk), { context: new Uint8Array(0) }),
    ).toBe(false);
  });

  test("Bun still verifies its own row (the fixture has not gone stale)", async () => {
    const row = crosscheck.mldsa;
    expect(
      await bunPq.sigVerify(
        bytes(row.pk),
        bytes(row.msg),
        bytes(row.sig),
        new TextEncoder().encode(row.ctx),
      ),
    ).toBe(true);
  });
});
