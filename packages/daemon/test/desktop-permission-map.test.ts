import { describe, expect, test } from "bun:test";
import { DESKTOP_ACTION_TOOL } from "@tentacle/core";
import { permissionOptions } from "../src/permission-map.ts";

// docs/feat/desktop-control.md, slice D0: a desktop action is allow-once or deny
// — never a lasting answer (it acts on the machine the person is sitting at).
// Mutation: drop `desktop_action` from core's `onceOnlyAsk` → this offers
// `allow_always` → red.
describe("permissionOptions for desktop_action", () => {
  test("offers no allow_always", () => {
    const kinds = permissionOptions({
      kind: "desktop_action",
      tool: DESKTOP_ACTION_TOOL,
      level: "ask",
      title: "Type into “Notes — scratch”",
      input: {},
    }).map((o) => o.kind);
    expect(kinds).toEqual(["allow_once", "reject_once"]);
  });
});
