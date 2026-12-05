/**
 * The TURN REST credential (docs/feat/live-lv4.md tests §1). The expected
 * values are FIXED vectors, never recomputed with the implementation's call:
 * RFC 2202 test case 2 for the HMAC itself, and one coturn-style vector
 * computed out of band (node:crypto in a scratch script, recorded in the task
 * doc's Execution).
 */
import { describe, expect, test } from "bun:test";
import {
  type TurnConfig,
  mintTurnGrant,
  turnCredentialOf,
  turnReservationBytes,
  turnUrlsOf,
} from "../src/turn-credentials.ts";

const CONFIG: TurnConfig = {
  host: "turn.example.test",
  secret: "test-turn-secret-0123456789abcdef",
  ttlSeconds: 600,
  maxAllocateLifetimeSeconds: 300,
  maxBps: 1_250_000,
  userQuota: 3,
};

describe("turn credentials", () => {
  test("HMAC-SHA1 matches RFC 2202 test case 2", () => {
    // hex effcdf6ae5eb2fa2d27416d5f184df9c259a7c79
    expect(turnCredentialOf("Jefe", "what do ya want for nothing?")).toBe(
      "7/zfauXrL6LSdBbV8YTfnCWafHk=",
    );
  });

  test("username is <now+ttl>:<id> and the credential is the fixed vector", () => {
    const grant = mintTurnGrant(CONFIG, "abcdefghijklmnopqrstuv", 1_700_000_000_400);
    expect(grant.username).toBe("1700000600:abcdefghijklmnopqrstuv");
    expect(grant.credential).toBe("jNkgJQijszeu/Ebpbd/ed8EDZ/g=");
    expect(grant.ttl).toBe(600);
  });

  test("urls are exactly the three for the configured host, nothing else", () => {
    const grant = mintTurnGrant(CONFIG, "abcdefghijklmnopqrstuv", 0);
    expect(grant.urls).toEqual([
      "stun:turn.example.test:3478",
      "turn:turn.example.test:3478?transport=udp",
      "turns:turn.example.test:443?transport=tcp",
    ]);
    expect(turnUrlsOf("h").every((url) => url.includes(":h:"))).toBe(true);
    expect(grant.urls.some((url) => /google|twilio|l\.google/.test(url))).toBe(false);
  });

  test("reservation = (ttl + allocate lifetime) × max-bps × user-quota", () => {
    expect(turnReservationBytes(CONFIG)).toBe(900 * 1_250_000 * 3);
  });
});
