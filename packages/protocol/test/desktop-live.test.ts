/**
 * The live-view wire (docs/feat/live-lv1c.md): two device-only methods and an
 * optional `live` field on the lease view. All additive: an older client strips
 * `live`, an older daemon answers `MethodNotFound`.
 */
import { describe, expect, test } from "bun:test";
import type { z } from "zod";
import * as P from "../src/index.ts";

const LEASE = {
  leaseId: "L1",
  holder: "proj · notes",
  app: "Notes",
  title: "Shopping",
  windowId: "w7",
  expiresInMs: 540_000,
  extensions: 0,
};

const schemas = P.RequestSchemas as Record<string, { params: z.ZodTypeAny; result: z.ZodTypeAny }>;

describe("live view wire", () => {
  test("the two methods are named and have schemas", () => {
    expect(P.Method.DesktopLiveStart).toBe("session/desktop_live_start");
    expect(P.Method.DesktopLiveStop).toBe("session/desktop_live_stop");
    expect(schemas["session/desktop_live_start"]).toBeDefined();
    expect(schemas["session/desktop_live_stop"]).toBeDefined();
  });

  test("start params: a lease id and an offer of 1..16384 chars, never a window", () => {
    const start = schemas["session/desktop_live_start"];
    expect(start).toBeDefined();
    if (!start) return;
    const ok = { sessionId: "s", leaseId: "L1", offer: "v=0\r\n" };
    expect(start.params.safeParse(ok).success).toBe(true);
    expect(start.params.safeParse({ ...ok, offer: "" }).success).toBe(false);
    expect(start.params.safeParse({ ...ok, offer: "x".repeat(16_384) }).success).toBe(true);
    expect(start.params.safeParse({ ...ok, offer: "x".repeat(16_385) }).success).toBe(false);
    expect(start.params.safeParse({ ...ok, leaseId: "x".repeat(129) }).success).toBe(false);
    // A window param is stripped: the window always comes from the lease.
    const parsed = start.params.safeParse({ ...ok, windowId: "w9" });
    expect(parsed.success && "windowId" in (parsed.data as object)).toBe(false);
  });

  test("start result: answer capped, reason from the fixed set", () => {
    const start = schemas["session/desktop_live_start"];
    if (!start) throw new Error("no schema");
    expect(start.result.safeParse({ ok: true, answer: "v=0" }).success).toBe(true);
    expect(start.result.safeParse({ ok: true, answer: "x".repeat(16_385) }).success).toBe(false);
    for (const reason of ["disabled", "gone", "unsupported", "busy", "failed"]) {
      expect(start.result.safeParse({ ok: false, reason }).success).toBe(true);
    }
    expect(start.result.safeParse({ ok: false, reason: "nope" }).success).toBe(false);
  });

  test("stop: params name a lease, result is {ok}", () => {
    const stop = schemas["session/desktop_live_stop"];
    if (!stop) throw new Error("no schema");
    expect(stop.params.safeParse({ sessionId: "s", leaseId: "L1" }).success).toBe(true);
    expect(stop.params.safeParse({ sessionId: "s" }).success).toBe(false);
    expect(stop.result.safeParse({ ok: true }).success).toBe(true);
  });

  test("the lease view carries an optional `live`; absent is today's view", () => {
    expect(P.DesktopLeaseViewSchema.parse(LEASE)).toEqual(LEASE);
    const live = { available: true as const, state: "hidden" as const, reason: "window-hidden" };
    expect(P.DesktopLeaseViewSchema.parse({ ...LEASE, live }).live).toEqual(live);
    expect(P.DesktopLeaseViewSchema.parse({ ...LEASE, live: { available: true } }).live).toEqual({
      available: true,
    });
    expect(
      P.DesktopLeaseViewSchema.safeParse({ ...LEASE, live: { available: false } }).success,
    ).toBe(false);
    expect(
      P.DesktopLeaseViewSchema.safeParse({ ...LEASE, live: { available: true, state: "stopped" } })
        .success,
    ).toBe(false);
    expect(
      P.DesktopLeaseViewSchema.safeParse({
        ...LEASE,
        live: { available: true, reason: "x".repeat(65) },
      }).success,
    ).toBe(false);
  });
});
