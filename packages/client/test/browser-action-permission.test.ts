import { describe, expect, test } from "bun:test";
import { BROWSER_ACTION_TOOL, autoApproves, onceOnlyAsk } from "@tentacle/core";
import type { PermissionRequestUpdate } from "@tentacle/protocol";
import { toPermissionRequest } from "../src/permission-router.ts";

// docs/feat/browser-inspect.md B5: a browser action ask is read off the wire tool. Since
// docs/feat/browser-asks-simplify.md the session's auto-accept answers it unless it is `human`.
const update = (tool: string): PermissionRequestUpdate => ({
  type: "permission_request",
  requestId: "r1",
  toolCallId: "c1",
  tool,
  title: "Click “Delete” on example.com",
  options: [
    { optionId: "allow_once", name: "Allow once", role: "allow", quick: true },
    { optionId: "reject_once", name: "Deny", role: "deny", quick: true },
  ],
});

describe("browser_action on the client", () => {
  test("maps to kind browser_action, which auto-accept answers unless human; not once-only", () => {
    const req = toPermissionRequest(update(BROWSER_ACTION_TOOL));
    expect(req.kind).toBe("browser_action");
    expect(autoApproves(req, true)).toBe(true);
    expect(onceOnlyAsk(req)).toBe(false);
    // The hard set travels as `human`: the auto-accept never answers it.
    const hard = toPermissionRequest({ ...update(BROWSER_ACTION_TOOL), human: true });
    expect(hard.human).toBe(true);
    expect(autoApproves(hard, true)).toBe(false);
  });

  test("the laptop-internal `scopeAllowed` never comes off the wire, even when planted", () => {
    // Mutation: spread the update into the request in `toPermissionRequest` → it survives.
    const planted = {
      ...update(BROWSER_ACTION_TOOL),
      scopeAllowed: true,
    } as PermissionRequestUpdate;
    const req = toPermissionRequest(planted);
    expect("scopeAllowed" in req).toBe(false);
  });

  test("D1: browserHard is rebuilt only for a browser action, and only as a string", () => {
    // Mutation: copy the field onto every rebuilt request → the foreign row fails.
    const hard = { ...update(BROWSER_ACTION_TOOL), browserHard: "payment" };
    expect(toPermissionRequest(hard).browserHard).toBe("payment");
    // A non-browser tool carrying it drops it (a pod cannot label an ordinary ask).
    const foreign = { ...update("browser_read"), browserHard: "payment" };
    expect("browserHard" in toPermissionRequest(foreign)).toBe(false);
    // Absent (an older daemon) or not a string → none; the request still builds.
    expect("browserHard" in toPermissionRequest(update(BROWSER_ACTION_TOOL))).toBe(false);
    expect(
      "browserHard" in
        toPermissionRequest({ ...update(BROWSER_ACTION_TOOL), browserHard: 7 as never }),
    ).toBe(false);
  });

  test("an ordinary tool ask is unchanged", () => {
    const req = toPermissionRequest(update("browser_read"));
    expect(req.kind).toBeUndefined();
    expect(autoApproves(req, true)).toBe(true);
    expect(onceOnlyAsk(req)).toBe(false);
  });
});
