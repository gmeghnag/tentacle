/**
 * docs/feat/desktop-control.md, slice D0: a `desktop_action` ask is read off the
 * wire tool (like `browser_action`), never auto-accepted and once-only.
 * Mutations: drop the spread in `toPermissionRequest` → the kind is `tool` and
 * auto-accept answers a keystroke on the person's desktop → red.
 */
import { describe, expect, test } from "bun:test";
import { DESKTOP_ACTION_TOOL, autoApproves, onceOnlyAsk } from "@tentacle/core";
import type { PermissionRequestUpdate } from "@tentacle/protocol";
import { toPermissionRequest } from "../src/permission-router.ts";

const update = (tool: string): PermissionRequestUpdate => ({
  type: "permission_request",
  requestId: "r1",
  toolCallId: "c1",
  tool,
  title: "Type into “Notes — scratch”",
  options: [
    { optionId: "allow_once", name: "Allow once", kind: "allow_once" },
    { optionId: "reject_once", name: "Deny", kind: "reject_once" },
  ],
});

describe("desktop_action on the client", () => {
  test("maps to kind desktop_action, which auto-accept refuses and which is once-only", () => {
    const req = toPermissionRequest(update(DESKTOP_ACTION_TOOL));
    expect(req.kind).toBe("desktop_action");
    expect(autoApproves(req, true)).toBe(false);
    expect(onceOnlyAsk(req)).toBe(true);
  });

  // A pod must never plant a lease, an extension or an auto-answer slack in the
  // ask (AGENTS §7: `toPermissionRequest` rebuilds from an allowlist).
  test("no lease field comes off the wire, even when planted", () => {
    // Mutation: spread the update into the request → the planted fields survive.
    const planted = {
      ...update(DESKTOP_ACTION_TOOL),
      kind: "tool",
      lease: { window: { app: "Notes", id: "w1", title: "Notes" } },
      extend: true,
    } as unknown as PermissionRequestUpdate;
    const req = toPermissionRequest(planted);
    expect(req.kind).toBe("desktop_action");
    expect("lease" in req).toBe(false);
    expect("extend" in req).toBe(false);
  });

  test("an ordinary tool ask is unchanged", () => {
    const req = toPermissionRequest(update("desktop_look"));
    expect(req.kind).toBeUndefined();
    expect(autoApproves(req, true)).toBe(true);
    expect(onceOnlyAsk(req)).toBe(false);
  });
});
