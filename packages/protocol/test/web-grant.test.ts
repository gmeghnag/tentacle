/**
 * The phone's browser-grant methods (docs/feat/web-grant-pairing.md §1): strip
 * schemas (an unknown field is dropped), every field bounded, the result a
 * tagged union whose refusal `reason` is a bounded STRING so a newer daemon's
 * reason never fails an older phone's parse.
 */
import { describe, expect, test } from "bun:test";
import {
  DeviceWebGrantAutoAcceptParamsSchema,
  DeviceWebGrantAutoAcceptResultSchema,
  DeviceWebGrantParamsSchema,
  DeviceWebGrantResultSchema,
  DeviceWebGrantsResultSchema,
  DeviceWebRevokeParamsSchema,
  Method,
  RequestSchemas,
  WEB_GRANT_REASON_MAX,
  WEB_GRANT_TTL_MAX_MS,
  WebGrantRefusal,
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
  scope: "read" as const,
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

  test("auto-accept: the set method is registered, the field is optional", () => {
    expect(isMethodName(Method.DeviceWebGrantAutoAccept)).toBe(true);
    expect(RequestSchemas[Method.DeviceWebGrantAutoAccept]).toBeDefined();
    expect(DeviceWebGrantParamsSchema.parse({ ...params, autoAccept: true }).autoAccept).toBe(true);
    // Absent, never defaulted: `absent` is the older daemon's echo too.
    expect("autoAccept" in DeviceWebGrantParamsSchema.parse(params)).toBe(false);
    expect(
      DeviceWebGrantResultSchema.parse({
        status: "granted",
        grantId: "g",
        expiresAt: 5,
        autoAccept: true,
      }),
    ).toEqual({ status: "granted", grantId: "g", expiresAt: 5, autoAccept: true });
    expect(DeviceWebGrantsResultSchema.parse({ grants: [{ ...info, autoAccept: true }] })).toEqual({
      grants: [{ ...info, autoAccept: true }],
    });
  });

  test("auto-accept set: both arms, a bounded refusal reason", () => {
    expect(
      DeviceWebGrantAutoAcceptResultSchema.parse({ status: "set", autoAccept: false }),
    ).toEqual({ status: "set", autoAccept: false });
    expect(
      DeviceWebGrantAutoAcceptResultSchema.parse({
        status: "refused",
        reason: WebGrantRefusal.AutoAcceptScope,
      }),
    ).toEqual({ status: "refused", reason: "auto-accept-scope" });
    expect(WebGrantRefusal.AutoAcceptScope).toBe("auto-accept-scope");
    expect(
      DeviceWebGrantAutoAcceptResultSchema.safeParse({
        status: "refused",
        reason: "x".repeat(WEB_GRANT_REASON_MAX + 1),
      }).success,
    ).toBe(false);
    // The switch is not optional: a call with no value is malformed.
    expect(DeviceWebGrantAutoAcceptParamsSchema.safeParse({ grantId: "g" }).success).toBe(false);
    expect(
      DeviceWebGrantAutoAcceptParamsSchema.safeParse({ grantId: "g", autoAccept: true }).success,
    ).toBe(true);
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
