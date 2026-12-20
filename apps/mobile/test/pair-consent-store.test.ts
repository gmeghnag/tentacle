/** The stored permission to pair (docs/feat/app-privacy-consent.md). */
import { describe, expect, test } from "bun:test";
import type { SecureKV, SecureSetOptions } from "../src/computer-store.ts";
import { PAIR_CONSENT_KEY, createPairConsent } from "../src/pair-consent-store.ts";

const YES = JSON.stringify({ v: 1, allowed: true });

function memoryKv(initial?: string) {
  const data = new Map<string, string>(initial === undefined ? [] : [[PAIR_CONSENT_KEY, initial]]);
  const options: (SecureSetOptions | undefined)[] = [];
  const kv: SecureKV = {
    get: async (key) => data.get(key) ?? null,
    set: async (key, value, set) => {
      options.push(set);
      data.set(key, value);
    },
    delete: async (key) => {
      data.delete(key);
    },
  };
  return { data, kv, options };
}

/** A new launch over the same Keychain. */
const launch = (kv: SecureKV) => createPairConsent({ kv, keychainAccessible: 7 });

describe("the stored permission", () => {
  test("a fresh phone asks; Continue is stored once and the next launch does not ask", async () => {
    const { data, kv, options } = memoryKv();
    const first = launch(kv);
    expect(await first.allowed()).toBe(false);
    expect(data.size).toBe(0);
    await first.allow();
    expect(data.get(PAIR_CONSENT_KEY)).toBe(YES);
    expect(options).toEqual([{ keychainAccessible: 7 }]);
    expect(await launch(kv).allowed()).toBe(true);
  });

  test("a record that is not exactly a yes asks again, and Continue repairs it", async () => {
    for (const raw of ["", "{", "null", "true", "{}", '{"v":1}', '{"v":1,"allowed":"true"}']) {
      const { data, kv } = memoryKv(raw);
      const consent = launch(kv);
      expect(await consent.allowed()).toBe(false);
      await consent.allow();
      expect(data.get(PAIR_CONSENT_KEY)).toBe(YES);
    }
  });

  test("another version's record asks again and is left as it is", async () => {
    const newer = JSON.stringify({ v: 2, allowed: true });
    const { data, kv } = memoryKv(newer);
    const consent = launch(kv);
    expect(await consent.allowed()).toBe(false);
    await expect(consent.allow()).rejects.toThrow("left untouched");
    expect(data.get(PAIR_CONSENT_KEY)).toBe(newer);
    expect(await consent.allowed()).toBe(true);
  });

  test("a Keychain that cannot be read asks, and never rejects", async () => {
    const { kv } = memoryKv(YES);
    const broken: SecureKV = {
      ...kv,
      get: async () => {
        throw new Error("locked");
      },
    };
    expect(await launch(broken).allowed()).toBe(false);
  });

  test("a yes that could not be stored holds for this run only", async () => {
    const { kv } = memoryKv();
    const full: SecureKV = {
      ...kv,
      set: async () => {
        throw new Error("no space");
      },
    };
    const consent = launch(full);
    await expect(consent.allow()).rejects.toThrow("no space");
    expect(consent.known()).toBe(true);
    expect(await consent.allowed()).toBe(true);
    expect(await launch(full).allowed()).toBe(false);
  });
});
