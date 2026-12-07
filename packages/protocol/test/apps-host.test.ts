import { describe, expect, test } from "bun:test";
import {
  APPS_API_VERSION,
  APPS_ED25519_SIGNATURE_BYTES,
  APPS_HEADERS,
  APPS_KEY_BYTES,
  APPS_OWNER_KEY_LABEL,
  APPS_PQ_CONTEXT,
  APPS_PQ_KEY_BYTES,
  APPS_PQ_SIGNATURE_BYTES,
  APPS_SIGNATURE_BYTES,
  APP_ID_LENGTH,
  AppsErrorSchema,
  AppsLeaseResultSchema,
  appsOwnerKeyMaterial,
  appsSigningPayload,
  isAppId,
} from "../src/apps-host.ts";

const BASE = {
  method: "POST",
  domain: "apps.example",
  path: "/v1/apps",
  date: "1790000000000",
  nonce: "AAAAAAAAAAAAAAAAAAAAAA",
  bodySha256Hex: "ab".repeat(32),
} as const;

describe("apps-host contract", () => {
  test("constants: its own version, 16-char ids, the five header names", () => {
    expect(APPS_API_VERSION).toBe(2);
    expect(APP_ID_LENGTH).toBe(16);
    expect(APPS_HEADERS).toEqual({
      key: "Tentacle-Key",
      keyPq: "Tentacle-Key-PQ",
      date: "Tentacle-Date",
      nonce: "Tentacle-Nonce",
      signature: "Tentacle-Signature",
    });
  });

  test("the signing payload is a pinned golden string", () => {
    expect(appsSigningPayload(BASE)).toBe(
      `tentacle-apps/2\nPOST\napps.example\n/v1/apps\n1790000000000\nAAAAAAAAAAAAAAAAAAAAAA\n${"ab".repeat(32)}`,
    );
  });

  test("the composite sizes and the ML-DSA context are pinned", () => {
    expect(APPS_KEY_BYTES).toBe(32);
    expect(APPS_PQ_KEY_BYTES).toBe(1952);
    expect(APPS_ED25519_SIGNATURE_BYTES).toBe(64);
    expect(APPS_PQ_SIGNATURE_BYTES).toBe(3309);
    expect(APPS_SIGNATURE_BYTES).toBe(64 + 3309);
    expect(APPS_PQ_CONTEXT).toBe("tentacle-apps/2");
    expect(APPS_OWNER_KEY_LABEL).toBe("tentacle-apps-key/2");
  });

  test("the owner-key material is label ‖ Ed25519 key ‖ ML-DSA key, length-checked", () => {
    const ed = new Uint8Array(APPS_KEY_BYTES).fill(1);
    const pq = new Uint8Array(APPS_PQ_KEY_BYTES).fill(2);
    const material = appsOwnerKeyMaterial(ed, pq);
    const label = new TextEncoder().encode("tentacle-apps-key/2");
    expect(material.length).toBe(label.length + 32 + 1952);
    expect(Array.from(material.subarray(0, label.length))).toEqual(Array.from(label));
    expect(material.subarray(label.length, label.length + 32).every((b) => b === 1)).toBe(true);
    expect(material.subarray(label.length + 32).every((b) => b === 2)).toBe(true);
    expect(() => appsOwnerKeyMaterial(new Uint8Array(31), pq)).toThrow();
    expect(() => appsOwnerKeyMaterial(ed, new Uint8Array(1953))).toThrow();
  });

  test("the method is upper-cased", () => {
    expect(appsSigningPayload({ ...BASE, method: "post" })).toBe(appsSigningPayload(BASE));
  });

  test("changing any part changes the payload", () => {
    const variants = [
      { method: "PUT" },
      { domain: "apps.other" },
      { path: "/v1/apps/abc" },
      { date: "1790000000001" },
      { nonce: "AAAAAAAAAAAAAAAAAAAAAB" },
      { bodySha256Hex: "cd".repeat(32) },
    ];
    const seen = new Set([appsSigningPayload(BASE)]);
    for (const variant of variants) {
      seen.add(appsSigningPayload({ ...BASE, ...variant }));
    }
    expect(seen.size).toBe(variants.length + 1);
  });

  test("isAppId accepts exactly 16 lowercase base32 characters", () => {
    expect(isAppId("abcdefghijklmnop")).toBe(true);
    expect(isAppId("a2b3c4d5e6f7abcd")).toBe(true);
    for (const bad of [
      "",
      "abcdefghijklmno",
      "abcdefghijklmnopq",
      "abcdefghijklmno1",
      "abcdefghijklmno0",
      "abcdefghijklmno8",
      "Abcdefghijklmnop",
      "abcdefghijklmno-",
      "abcdefghijklmnop\n",
    ]) {
      expect(isAppId(bad)).toBe(false);
    }
  });

  test("the lease result strips unknown fields and validates the id", () => {
    const value = {
      id: "abcdefghijklmnop",
      url: "https://abcdefghijklmnop.apps.example/",
      leaseExpiresAt: 1790000300000,
      leaseMs: 300000,
      renewAfterMs: 60000,
    };
    expect(AppsLeaseResultSchema.parse({ ...value, extra: 1 })).toEqual(value);
    expect(AppsLeaseResultSchema.safeParse({ ...value, id: "short" }).success).toBe(false);
  });

  test("errors strip unknown fields and refuse an unknown code", () => {
    const value = {
      error: "clock_skew" as const,
      message: "clock",
      serverTime: 5,
      retryAfterMs: 1,
      reason: "r",
    };
    expect(AppsErrorSchema.parse({ ...value, extra: true })).toEqual(value);
    expect(AppsErrorSchema.safeParse({ error: "nope", message: "x" }).success).toBe(false);
    for (const code of [
      "bad_request",
      "bad_signature",
      "clock_skew",
      "replay",
      "not_found",
      "forbidden",
      "blocked",
      "taken_down",
      "expired",
      "deleted",
      "too_large",
      "unsupported_media",
      "malformed",
      "rate_limited",
      "cap_reached",
      "conflict",
      "storage_full",
      "killed",
      "busy",
      "internal",
    ]) {
      expect(AppsErrorSchema.safeParse({ error: code, message: "m" }).success).toBe(true);
    }
  });
});
