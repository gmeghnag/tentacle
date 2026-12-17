/**
 * The desktop-control wire (docs/feat/desktop-control-d4.md): the display
 * update `desktop_lease`, the snapshot field, three methods and the ask's
 * preview marker. All additive.
 */
import { describe, expect, test } from "bun:test";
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

describe("desktop control wire", () => {
  test("`desktop_lease` is a display update, never blocking", () => {
    for (const update of [
      { type: "desktop_lease", lease: LEASE },
      { type: "desktop_lease", ended: "stop" },
    ]) {
      expect(P.SessionUpdateSchema.safeParse(update).success).toBe(true);
    }
    expect(
      P.SessionUpdateSchema.safeParse({ type: "desktop_lease", lease: { leaseId: "x" } }).success,
    ).toBe(false);
    expect(P.UPDATE_CLASS.desktop_lease).toBe("display");
    expect(P.KNOWN_UPDATE_TYPES).toContain("desktop_lease");
    expect(P.BLOCKING_UPDATE_TYPES.has("desktop_lease")).toBe(false);
  });

  test("the snapshot carries `desktopLease` (absent = not reported)", () => {
    const base = { messages: [], seq: 0, epoch: "e" };
    expect(P.SnapshotResultSchema.parse(base).desktopLease).toBeUndefined();
    expect(
      P.SnapshotResultSchema.parse({ ...base, desktopLease: { lease: LEASE } }).desktopLease,
    ).toEqual({ lease: LEASE });
  });

  test("the thumbnail names a lease or an ask: a `window` is stripped, never passed", () => {
    const parsed = P.DesktopThumbnailParamsSchema.parse({
      sessionId: "s",
      of: { kind: "lease", id: "L1", window: "w9" },
      window: "w9",
    });
    expect(parsed).toEqual({ sessionId: "s", of: { kind: "lease", id: "L1" } });
    expect(
      P.DesktopThumbnailParamsSchema.safeParse({
        sessionId: "s",
        of: { kind: "window", id: "w9" },
      }).success,
    ).toBe(false);
  });

  test("extend carries `seen`; a forged deviceId is stripped", () => {
    expect(
      P.DesktopLeaseExtendParamsSchema.parse({
        sessionId: "s",
        leaseId: "L1",
        seen: 2,
        deviceId: "forged",
      }),
    ).toEqual({ sessionId: "s", leaseId: "L1", seen: 2 });
    expect(
      P.DesktopLeaseExtendParamsSchema.safeParse({ sessionId: "s", leaseId: "L1" }).success,
    ).toBe(false);
  });

  test("the three methods are wired", () => {
    expect([
      P.Method.DesktopLeaseStop,
      P.Method.DesktopLeaseExtend,
      P.Method.DesktopThumbnail,
    ]).toEqual([
      "session/desktop_lease_stop",
      "session/desktop_lease_extend",
      "session/desktop_thumbnail",
    ]);
  });

  test("a permission_request's preview is a marker: bytes are stripped", () => {
    const parsed = P.PermissionRequestUpdateSchema.parse({
      type: "permission_request",
      requestId: "r1",
      toolCallId: "t1",
      tool: "desktop_action",
      title: "Click",
      options: [{ optionId: "allow_once", name: "Allow", role: "allow", quick: true }],
      preview: { width: 320, height: 200, data: "AAAA" },
    });
    expect(parsed.preview).toEqual({ width: 320, height: 200 });
  });
});

/**
 * docs/feat/desktop-control-d4c.md: the person's chosen duration rides the two
 * answers. Free fields by themselves, but a silent drop would grant ten minutes
 * instead of the minutes they typed — hence `protocol.d/desktop-control-d4c.md`.
 */
describe("the chosen lease duration on the wire (d4c)", () => {
  const resolve = (value?: unknown) => ({
    sessionId: "s",
    requestId: "r1",
    optionId: "desktop_lease",
    ...(value !== undefined ? { value } : {}),
  });

  // The 1..240 bound moved to the lease option's `field`, checked by the daemon
  // against the option it offered (generic-ask-wire); the wire only types it.
  test("session/resolve_permission carries a numeric value and refuses anything else", () => {
    expect(P.ResolvePermissionParamsSchema.parse(resolve(60)).value).toBe(60);
    expect(P.ResolvePermissionParamsSchema.parse(resolve()).value).toBeUndefined();
    for (const bad of ["60", Number.NaN, null]) {
      expect([bad, P.ResolvePermissionParamsSchema.safeParse(resolve(bad)).success]).toEqual([
        bad,
        false,
      ]);
    }
  });

  test("session/desktop_lease_extend keeps 1..240 and refuses anything else", () => {
    const extend = (minutes?: unknown) => ({
      sessionId: "s",
      leaseId: "L1",
      seen: 0,
      ...(minutes !== undefined ? { minutes } : {}),
    });
    expect(P.DesktopLeaseExtendParamsSchema.parse(extend(30)).minutes).toBe(30);
    expect(P.DesktopLeaseExtendParamsSchema.parse(extend()).minutes).toBeUndefined();
    for (const bad of [0, 241, 1.5, "30", Number.NaN]) {
      expect([bad, P.DesktopLeaseExtendParamsSchema.safeParse(extend(bad)).success]).toEqual([
        bad,
        false,
      ]);
    }
  });
});
