/**
 * `kem.ts` against the NIST ACVP-Server ML-KEM-768 vectors (FIPS 203 final):
 * key generation, encapsulation, decapsulation and the two key checks, byte for
 * byte. Provenance: vectors/README.md. The counts are pinned so an empty or
 * truncated JSON cannot pass.
 */
import { describe, expect, test } from "bun:test";
import { KEM_SEED_BYTES, KemError, kemDecapsulate, kemEncapsulate, kemKeygen } from "../src/kem.ts";
import vectors from "./vectors/mlkem768-acvp.json";

const bytes = (hex: string): Uint8Array => Uint8Array.from(Buffer.from(hex, "hex"));
const hex = (b: Uint8Array): string => Buffer.from(b).toString("hex").toUpperCase();

describe("ACVP ML-KEM-768", () => {
  test("the committed vector counts", () => {
    expect(vectors.keyGen.length).toBe(25);
    expect(vectors.encapsulation.length).toBe(25);
    expect(vectors.decapsulation.length).toBe(10);
    expect(vectors.encapsulationKeyCheck.length).toBe(10);
    expect(vectors.decapsulationKeyCheck.length).toBe(10);
  });

  test("keyGen: d ‖ z gives the published ek and dk", () => {
    for (const v of vectors.keyGen) {
      const seed = new Uint8Array(KEM_SEED_BYTES);
      seed.set(bytes(v.d), 0);
      seed.set(bytes(v.z), 32);
      const keys = kemKeygen(seed);
      expect(hex(keys.publicKey)).toBe(v.ek);
      expect(hex(keys.secretKey)).toBe(v.dk);
    }
  });

  test("encapsulation: ek, m give the published c and k", () => {
    for (const v of vectors.encapsulation) {
      const sent = kemEncapsulate(bytes(v.ek), bytes(v.m));
      expect(hex(sent.cipherText)).toBe(v.c);
      expect(hex(sent.sharedSecret)).toBe(v.k);
    }
  });

  test("decapsulation: dk, c give the published k", () => {
    for (const v of vectors.decapsulation) {
      expect(hex(kemDecapsulate(bytes(v.c), bytes(v.dk)))).toBe(v.k);
    }
  });

  test("encapsulation key check: the verdict matches, and a failing key is a KemError", () => {
    for (const v of vectors.encapsulationKeyCheck) {
      const run = () => kemEncapsulate(bytes(v.ek), new Uint8Array(32));
      if (v.testPassed) expect(run).not.toThrow();
      else expect(run).toThrow(KemError);
    }
    expect(vectors.encapsulationKeyCheck.some((v) => !v.testPassed)).toBe(true);
  });

  test("decapsulation key check: the verdict matches, and a failing key is a KemError", () => {
    const cipherText = new Uint8Array(1088);
    for (const v of vectors.decapsulationKeyCheck) {
      const run = () => kemDecapsulate(cipherText, bytes(v.dk));
      if (v.testPassed) expect(run).not.toThrow();
      else expect(run).toThrow(KemError);
    }
    expect(vectors.decapsulationKeyCheck.some((v) => !v.testPassed)).toBe(true);
  });

  test("the comparison is not vacuous: one flipped byte fails", () => {
    const v = vectors.encapsulation[0];
    if (!v) throw new Error("no vector");
    const sent = kemEncapsulate(bytes(v.ek), bytes(v.m));
    const wrong = new Uint8Array(sent.sharedSecret);
    wrong[0] = (wrong[0] ?? 0) ^ 1;
    expect(hex(wrong)).not.toBe(v.k);
  });
});
