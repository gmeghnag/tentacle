/**
 * The phone's browser-grant methods (docs/feat/web-grant-pairing.md §1): strip
 * schemas (an unknown field is dropped), every field bounded, the result a
 * tagged union whose refusal `reason` is a bounded STRING so a newer daemon's
 * reason never fails an older phone's parse.
 */
import { describe, expect, test } from "bun:test";
import {
  DeviceWebGrantParamsSchema,
  DeviceWebGrantResultSchema,
  DeviceWebGrantsResultSchema,
  DeviceWebRevokeParamsSchema,
  Method,
  RequestSchemas,
  WEB_GRANT_TTL_MAX_MS,
  encodeBase64Url,
  isMethodName,
} from "../src/index.ts";

const key = encodeBase64Url(new Uint8Array(32).fill(7));
const params = {
  browserKey: key,
  browserPqId: key,
  label: "Firefox on the Windows test PC",
  origin: "https://web.tentacle.so",
  sessionId: "s1",
  scope: "chat",
  ttlMs: 8 * 60 * 60 * 1000,
};

const info = {
  grantId: "g1",
  label: "Firefox",
  origin: "https://web.tentacle.so",
  sessionId: "s1",
  scope: "read",
  issuedAt: 1,
  expiresAt: 2,
  connected: false,
  mine: true,
};

describe("device/web_* schemas", () => {
  test("the three methods are registered", () => {
    for (const m of [Method.DeviceWebGrant, Method.DeviceWebRevoke, Method.DeviceWebGrants]) {
      expect(isMethodName(m)).toBe(true);
      expect(RequestSchemas[m]).toBeDefined();
    }
  });

  test("strip: an unknown field (a forged issuer) is dropped", () => {
    const parsed = DeviceWebGrantParamsSchema.parse({ ...params, issuerDeviceId: "evil" });
    expect("issuerDeviceId" in parsed).toBe(false);
    expect(parsed.sessionId).toBe("s1");
  });

  test("caps: label 65, origin 201, ttl 0 and 24 h + 1, a 31-byte key", () => {
    const bad = [
      { label: "x".repeat(65) },
      { origin: `https://${"a".repeat(193)}` },
      { ttlMs: 0 },
      { ttlMs: WEB_GRANT_TTL_MAX_MS + 1 },
      { browserKey: encodeBase64Url(new Uint8Array(31)) },
      { label: "a\u0007b" },
      { scope: "admin" },
    ];
    for (const patch of bad) {
      expect(DeviceWebGrantParamsSchema.safeParse({ ...params, ...patch }).success).toBe(false);
    }
    expect(DeviceWebGrantParamsSchema.safeParse({ ...params, label: "x".repeat(64) }).success).toBe(
      true,
    );
    expect(
      DeviceWebGrantParamsSchema.safeParse({ ...params, ttlMs: WEB_GRANT_TTL_MAX_MS }).success,
    ).toBe(true);
  });

  test("result: both arms, and an unknown reason string is accepted", () => {
    expect(
      DeviceWebGrantResultSchema.parse({ status: "granted", grantId: "g", expiresAt: 5 }),
    ).toEqual({ status: "granted", grantId: "g", expiresAt: 5 });
    expect(
      DeviceWebGrantResultSchema.parse({ status: "refused", reason: "a-future-reason" }),
    ).toEqual({ status: "refused", reason: "a-future-reason" });
    expect(
      DeviceWebGrantResultSchema.safeParse({ status: "refused", reason: "x".repeat(41) }).success,
    ).toBe(false);
    expect(DeviceWebGrantResultSchema.safeParse({ status: "granted" }).success).toBe(false);
  });

  test("list: at most 64 rows; revoke needs a grant id", () => {
    expect(DeviceWebGrantsResultSchema.safeParse({ grants: [info] }).success).toBe(true);
    const many = Array.from({ length: 65 }, (_, i) => ({ ...info, grantId: `g${i}` }));
    expect(DeviceWebGrantsResultSchema.safeParse({ grants: many }).success).toBe(false);
    expect(DeviceWebRevokeParamsSchema.safeParse({}).success).toBe(false);
  });
});
