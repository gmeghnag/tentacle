/**
 * The LV4 wire (docs/feat/live-lv4.md): one device-only method for the live
 * view's ICE servers, and the relay's feature-gated `turn` / `turn-result`.
 */
import { describe, expect, test } from "bun:test";
import type { z } from "zod";
import * as P from "../src/index.ts";

const schemas = P.RequestSchemas as Record<string, { params: z.ZodTypeAny; result: z.ZodTypeAny }>;

describe("desktop_live_ice wire", () => {
  test("the method is named and has schemas", () => {
    expect(P.Method.DesktopLiveIce).toBe("session/desktop_live_ice");
    const ice = schemas["session/desktop_live_ice"];
    if (!ice) throw new Error("no schema");
    expect(ice.params.safeParse({ sessionId: "s", leaseId: "L1" }).success).toBe(true);
    expect(ice.params.safeParse({ sessionId: "s" }).success).toBe(false);
  });

  test("result: only stun/turn/turns URLs, at most 4 per server and 4 servers", () => {
    const ice = schemas["session/desktop_live_ice"];
    if (!ice) throw new Error("no schema");
    const server = {
      urls: ["stun:h:3478", "turns:h:443?transport=tcp"],
      username: "u",
      credential: "c",
    };
    expect(ice.result.safeParse({ ok: true, servers: [server], turn: "on" }).success).toBe(true);
    expect(ice.result.safeParse({ ok: true, servers: [], turn: "budget" }).success).toBe(true);
    expect(ice.result.safeParse({ ok: true, servers: [{ urls: ["https://h"] }] }).success).toBe(
      false,
    );
    expect(
      ice.result.safeParse({ ok: true, servers: [{ urls: Array(5).fill("stun:h") }] }).success,
    ).toBe(false);
    expect(ice.result.safeParse({ ok: true, turn: "nope" }).success).toBe(false);
    expect(ice.result.safeParse({ ok: false, reason: "gone" }).success).toBe(true);
  });
});

describe("relay turn frames", () => {
  test("`turn` is a known feature and both frames parse in their unions", () => {
    expect(P.isRelayFeature("turn")).toBe(true);
    expect(P.RelayDaemonFrameSchema.safeParse({ t: "turn", n: 1 }).success).toBe(true);
    const result = {
      t: "turn-result",
      n: 1,
      status: "ok",
      username: "1:abc",
      credential: "x",
      ttl: 600,
      urls: ["stun:h:3478"],
    };
    expect(P.RelayToDaemonFrameSchema.safeParse(result).success).toBe(true);
    expect(P.RelayControlFrameSchema.safeParse(result).success).toBe(true);
    // An unknown status is a VALUE the daemon refuses, never a malformed frame.
    expect(
      P.RelayToDaemonFrameSchema.safeParse({ t: "turn-result", n: 2, status: "newword" }).success,
    ).toBe(true);
  });
});
