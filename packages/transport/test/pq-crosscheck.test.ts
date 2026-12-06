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
import android from "./vectors/pq-crosscheck-awslc-android-v1.json";
import cryptokit from "./vectors/pq-crosscheck-cryptokit-v1.json";
import crosscheck from "./vectors/pq-crosscheck-v1.json";

const bytes = (hex: string): Uint8Array => Uint8Array.from(Buffer.from(hex, "hex"));
const hex = (b: Uint8Array): string => Buffer.from(b).toString("hex").toUpperCase();

/** Bun's seed route (not in the DOM typings; `bunPq` deliberately hides it, O1). */
interface SeedRoute {
  importKey(
    format: "raw-seed",
    keyData: BufferSource,
    algorithm: { readonly name: string },
    extractable: boolean,
    usages: readonly string[],
  ): Promise<CryptoKey>;
  decapsulateBits(
    algorithm: { readonly name: string },
    key: CryptoKey,
    ciphertext: BufferSource,
  ): Promise<ArrayBuffer>;
}
const seedRoute = crypto.subtle as unknown as SeedRoute;
const KEM = { name: "ML-KEM-768" } as const;

async function bunDecapsulate(seed: Uint8Array, ct: Uint8Array): Promise<Uint8Array> {
  const key = await seedRoute.importKey("raw-seed", seed, KEM, false, ["decapsulateBits"]);
  return new Uint8Array(await seedRoute.decapsulateBits(KEM, key, ct));
}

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

/**
 * The REVERSE direction (docs/feat/pq-ios-cryptokit.md O8): the iPhone's CryptoKit
 * (`apps/mobile/modules/tentacle-pq/ios/PqCore`, macOS `swift test`) encapsulated
 * to `kem[0].ek` above and signed the same msg/ctx with the ML-DSA seed above; the
 * computer's BoringSSL AND noble must read both.
 */
describe("CryptoKit's fixture reads back on Bun and on noble", () => {
  const ckKem = cryptokit.kem[0];
  const bunKem = crosscheck.kem[0];

  test("it is CryptoKit's own output for Bun's key, not a copy of Bun's", () => {
    if (!ckKem || !bunKem) throw new Error("missing kem rows");
    expect(ckKem.seed).toBe(bunKem.seed);
    expect(ckKem.ek).toBe(bunKem.ek ?? "Bun's kem[0] has no ek");
    expect(ckKem.ct).not.toBe(bunKem.ct);
    expect(cryptokit.mldsa.sig).not.toBe(crosscheck.mldsa.sig);
  });

  test("Bun (BoringSSL) and noble decapsulate CryptoKit's ciphertext to its secret", async () => {
    if (!ckKem) throw new Error("missing kem row");
    const seed = bytes(ckKem.seed);
    const ct = bytes(ckKem.ct);
    expect(hex(await bunDecapsulate(seed, ct))).toBe(ckKem.ss);
    expect(hex(kemDecapsulate(ct, kemKeygen(seed).secretKey))).toBe(ckKem.ss);
  });

  test("Bun and noble verify CryptoKit's ML-DSA signature with its context, and not without", async () => {
    const row = cryptokit.mldsa;
    expect(row.seed).toBe(crosscheck.mldsa.seed);
    expect(hex(ml_dsa65.keygen(bytes(row.seed)).publicKey)).toBe(row.pk);
    const context = new TextEncoder().encode(row.ctx);
    const empty = new Uint8Array(0);
    const [pk, msg, sig] = [bytes(row.pk), bytes(row.msg), bytes(row.sig)];
    expect(await bunPq.sigVerify(pk, msg, sig, context)).toBe(true);
    expect(await bunPq.sigVerify(pk, msg, sig, empty)).toBe(false);
    expect(ml_dsa65.verify(sig, msg, pk, { context })).toBe(true);
    expect(ml_dsa65.verify(sig, msg, pk, { context: empty })).toBe(false);
  });
});

/**
 * Android (docs/feat/pq-native-android.md Tests 4): aws-lc on the emulator
 * (`AwsLcVectorsTest`, the SAME pin and shim as iOS 18–25) encapsulated to Bun's
 * `kem[0].ek` and signed Bun's msg/ctx with Bun's ML-DSA seed; Bun must read both.
 */
describe("the Android aws-lc fixture reads back on Bun", () => {
  const anKem = android.kem[0];
  const bunKem = crosscheck.kem[0];

  test("it is the emulator's own output for Bun's key, not a copy", () => {
    if (!anKem || !bunKem) throw new Error("missing kem rows");
    expect(anKem.seed).toBe(bunKem.seed);
    expect(anKem.ek).toBe(bunKem.ek ?? "Bun's kem[0] has no ek");
    expect(anKem.ct).not.toBe(bunKem.ct);
    expect(android.mldsa.seed).toBe(crosscheck.mldsa.seed);
    expect(android.mldsa.pk).toBe(crosscheck.mldsa.pk);
    expect(android.mldsa.sig).not.toBe(crosscheck.mldsa.sig);
  });

  test("Bun decapsulates aws-lc's ciphertext to its secret", async () => {
    if (!anKem) throw new Error("missing kem row");
    expect(hex(await bunDecapsulate(bytes(anKem.seed), bytes(anKem.ct)))).toBe(anKem.ss);
  });

  test("Bun verifies aws-lc's ML-DSA signature with its context, and not without", async () => {
    const row = android.mldsa;
    const [pk, msg, sig] = [bytes(row.pk), bytes(row.msg), bytes(row.sig)];
    const context = new TextEncoder().encode(row.ctx);
    expect(await bunPq.sigVerify(pk, msg, sig, context)).toBe(true);
    expect(await bunPq.sigVerify(pk, msg, sig, new Uint8Array(0))).toBe(false);
  });
});
