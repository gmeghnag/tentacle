/**
 * `vectors/pq-crosscheck-v1.json` is Bun's (BoringSSL) own output — the bytes
 * the app's native backends will have to reproduce (docs/feat/pq-native-computer.md,
 * Tests "Cross-check fixtures"). It proves nothing by itself: the INDEPENDENT
 * readers are the phone's backends, which derive, decapsulate (including the
 * implicit-rejection row, which no NIST table publishes as a pair) and verify it
 * in their own suites — CryptoKit and aws-lc in Swift `test:swift`, aws-lc on
 * Android in `AwsLcVectorsTest` (docs/feat/pq-native-android.md Design 4) — and
 * whose own outputs Bun reads back below. Here Bun checks its fixture has not
 * gone stale. Each implementation's correctness comes from the ACVP tables; this
 * pins their INTEROPERABILITY.
 */
import { describe, expect, test } from "bun:test";
import { bunPq } from "../src/pq-bun.ts";
import { bunKem as bunRef } from "./support/ik-reference.ts";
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

describe("the cross-check fixture is Bun's, and has not gone stale", () => {
  test("every KEM row's ek is the seed's, and its secret the ciphertext's", async () => {
    expect(crosscheck.kem.length).toBe(3);
    for (const row of crosscheck.kem) {
      const seed = bytes(row.seed);
      const keys = await bunRef.keygen(seed);
      if (row.ek !== undefined) expect(hex(keys.publicKey)).toBe(row.ek);
      expect(hex(await bunDecapsulate(seed, bytes(row.ct)))).toBe(row.ss);
    }
  });

  test("the implicit-rejection row is NOT the honest secret (a verifier cannot pass by ignoring ct)", async () => {
    const row = crosscheck.kem[2];
    if (!row) throw new Error("no implicit-rejection row");
    // Its ciphertext belongs to another key: FIPS 203 answers J(z ‖ c).
    expect(row.ek).toBeUndefined();
    expect(hex(await bunDecapsulate(bytes(row.seed), bytes(row.ct)))).toBe(row.ss);
    expect(row.ss).not.toBe(hex(await bunDecapsulate(new Uint8Array(64).fill(7), bytes(row.ct))));
  });

  test("Bun still verifies its own ML-DSA row with its context, and not without it", async () => {
    const row = crosscheck.mldsa;
    const [pk, msg, sig] = [bytes(row.pk), bytes(row.msg), bytes(row.sig)];
    expect(await bunPq.sigVerify(pk, msg, sig, new TextEncoder().encode(row.ctx))).toBe(true);
    expect(await bunPq.sigVerify(pk, msg, sig, new Uint8Array(0))).toBe(false);
  });
});

/**
 * The REVERSE direction (docs/feat/pq-ios-cryptokit.md O8): the iPhone's CryptoKit
 * (`apps/mobile/modules/tentacle-pq/ios/PqCore`, macOS `swift test`) encapsulated
 * to `kem[0].ek` above and signed the same msg/ctx with the ML-DSA seed above; the
 * computer's BoringSSL must read both.
 */
describe("CryptoKit's fixture reads back on Bun", () => {
  const ckKem = cryptokit.kem[0];
  const bunKem = crosscheck.kem[0];

  test("it is CryptoKit's own output for Bun's key, not a copy of Bun's", () => {
    if (!ckKem || !bunKem) throw new Error("missing kem rows");
    expect(ckKem.seed).toBe(bunKem.seed);
    expect(ckKem.ek).toBe(bunKem.ek ?? "Bun's kem[0] has no ek");
    expect(ckKem.ct).not.toBe(bunKem.ct);
    expect(cryptokit.mldsa.sig).not.toBe(crosscheck.mldsa.sig);
  });

  test("Bun (BoringSSL) decapsulates CryptoKit's ciphertext to its secret", async () => {
    if (!ckKem) throw new Error("missing kem row");
    const seed = bytes(ckKem.seed);
    const ct = bytes(ckKem.ct);
    expect(hex(await bunDecapsulate(seed, ct))).toBe(ckKem.ss);
  });

  test("Bun verifies CryptoKit's ML-DSA signature with its context, and not without", async () => {
    const row = cryptokit.mldsa;
    expect(row.seed).toBe(crosscheck.mldsa.seed);
    expect(row.pk).toBe(crosscheck.mldsa.pk);
    const context = new TextEncoder().encode(row.ctx);
    const empty = new Uint8Array(0);
    const [pk, msg, sig] = [bytes(row.pk), bytes(row.msg), bytes(row.sig)];
    expect(await bunPq.sigVerify(pk, msg, sig, context)).toBe(true);
    expect(await bunPq.sigVerify(pk, msg, sig, empty)).toBe(false);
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
