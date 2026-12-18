import { describe, expect, test } from "bun:test";
import * as P from "../src/index.ts";

// feat/desktop-live-view-manual: the person's view-only live view, additive.
describe("desktop view protocol", () => {
  test("two device methods, registered with their schemas", () => {
    expect(P.Method.DesktopWindows).toBe("session/desktop_windows");
    expect(P.Method.DesktopViewOpen).toBe("session/desktop_view_open");
    const schemas = P.RequestSchemas as Record<string, { params: unknown; result: unknown }>;
    expect(schemas[P.Method.DesktopWindows]).toBeDefined();
    expect(schemas[P.Method.DesktopViewOpen]).toBeDefined();
  });

  test("phoneView carries no title, even if a sender puts one in", () => {
    const parsed = P.DesktopLeaseStateSchema.parse({
      phoneView: {
        available: true,
        view: {
          viewId: "v1",
          device: "iPhone",
          app: "Mail",
          expiresInMs: 1,
          extensions: 0,
          title: "secret",
        },
      },
    });
    expect(JSON.stringify(parsed)).not.toContain("secret");
    expect(parsed.phoneView?.view?.app).toBe("Mail");
  });

  test("a malformed phoneView reads as absent, never as a failed lease state", () => {
    const parsed = P.DesktopLeaseStateSchema.parse({
      ended: "expired",
      phoneView: { available: "yes" },
    });
    expect(parsed.phoneView).toBeUndefined();
    expect(parsed.ended).toBe("expired");
  });

  test("an unknown reason from a newer daemon parses (an open string)", () => {
    expect(P.DesktopViewOpenResultSchema.parse({ ok: false, reason: "newer-reason" }).reason).toBe(
      "newer-reason",
    );
    expect(P.DesktopWindowsResultSchema.parse({ ok: false, reason: "disabled" }).reason).toBe(
      "disabled",
    );
  });
});
