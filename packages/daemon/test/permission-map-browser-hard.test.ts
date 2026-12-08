import { describe, expect, test } from "bun:test";
import { BROWSER_ACTION_TOOL, type PermissionRequest } from "@tentacle/core";
import { toPermissionRequestUpdate } from "../src/permission-map.ts";

// docs/feat/browser-ask-switch.md D1: the reason a browser ask is `hard` reaches
// the client as a display-only string (`browserHard`), and the laptop-internal
// eligibility slack (`browserAuto`) still never does. Each test names its
// mutation.

const ask = (extra: Partial<PermissionRequest> = {}): PermissionRequest => ({
  kind: "browser_action",
  tool: BROWSER_ACTION_TOOL,
  level: "ask",
  title: "Click “Pay now” on shop.test",
  detail: "payment",
  input: {},
  ...extra,
});

const wire = (req: PermissionRequest) => toPermissionRequestUpdate("r1", "c1", req);

describe("browserHard on the wire", () => {
  test("a hard browser ask carries the reason, field by field", () => {
    // Mutation: drop `browserHard` from `toPermissionRequestUpdate` → undefined.
    expect(wire(ask({ browserHard: "payment" })).browserHard).toBe("payment");
    expect(wire(ask({ browserHard: "secret" })).browserHard).toBe("secret");
    // An unknown reason (a newer gate) rides through untouched.
    expect(wire(ask({ browserHard: "a newer reason" })).browserHard).toBe("a newer reason");
  });

  test("an eligible browser ask carries NO reason and still no slack", () => {
    // Mutation: emit `browserAuto` → `"browserAuto" in wire` turns true (AGENTS §7).
    const eligible = wire(ask({ browserAuto: true }));
    expect(eligible.browserHard).toBeUndefined();
    expect("browserAuto" in eligible).toBe(false);
    expect("browserHard" in wire(ask())).toBe(false);
  });

  test("never for another kind, even when the request carries the field", () => {
    // A pod daemon could build any request; only a browser ask may carry it.
    const plain = wire({ ...ask({ browserHard: "payment" }), kind: "tool" });
    expect("browserHard" in plain).toBe(false);
  });
});
