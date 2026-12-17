import { describe, expect, test } from "bun:test";
import {
  BROWSER_ACTION_TOOL,
  autoApproves,
  browserConfigAnswers,
  onceOnlyAsk,
} from "@tentacle/core";
import type { PermissionRequestUpdate } from "@tentacle/protocol";
import { toPermissionRequest } from "../src/permission-router.ts";

// docs/feat/browser-inspect.md B5 (owner Q3): a browser action ask is read off
// the wire tool, and the session's auto-accept never answers it.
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
  test("maps to kind browser_action, which auto-accept refuses and which is once-only", () => {
    const req = toPermissionRequest(update(BROWSER_ACTION_TOOL));
    expect(req.kind).toBe("browser_action");
    expect(autoApproves(req, true)).toBe(false);
    expect(onceOnlyAsk(req)).toBe(true);
  });

  test("B5b: the `browserAuto` slack never comes off the wire, even when planted", () => {
    // Mutation: spread the update into the request in `toPermissionRequest` → the slack survives.
    const planted = {
      ...update(BROWSER_ACTION_TOOL),
      browserAuto: true,
    } as PermissionRequestUpdate;
    const req = toPermissionRequest(planted);
    expect(req.browserAuto).toBeUndefined();
    expect("browserAuto" in req).toBe(false);
    // And a request carrying it is still refused by the session's auto-accept.
    expect(autoApproves({ ...req, browserAuto: true }, true)).toBe(false);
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

// docs/feat/browser-auto-approve.md (load-bearing assumption): the config
// rule's flag is laptop-internal — a pod planting it on the wire gets the
// laptop's prompt, never a config auto-answer.
describe("browserConfigAuto never comes off the wire", () => {
  test("planted by a pod, the rebuilt request lacks it", () => {
    // Mutation: spread the update into the request in `toPermissionRequest` → it survives.
    const planted = {
      ...update(BROWSER_ACTION_TOOL),
      browserConfigAuto: true,
    } as PermissionRequestUpdate;
    const req = toPermissionRequest(planted);
    expect("browserConfigAuto" in req).toBe(false);
    expect(browserConfigAnswers(req)).toBe(false);
  });
});
