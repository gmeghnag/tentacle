import { describe, expect, test } from "bun:test";
import { DESKTOP_ACTION_TOOL } from "@tentacle/core";
import { buildPermissionChoices } from "../src/permission-ui.ts";

// docs/feat/desktop-control.md, slice D0: the daemon offers a desktop action
// allow-once / deny only, so an "always" choice here would be refused as
// "option not offered".
describe("buildPermissionChoices for desktop_action", () => {
  test("offers no session-wide choice", () => {
    const choices = buildPermissionChoices({
      kind: "desktop_action",
      tool: DESKTOP_ACTION_TOOL,
      level: "ask",
      title: "Type into “Notes — scratch”",
      input: {},
    });
    expect(choices.some((c) => c.response.scope === "session")).toBe(false);
    expect(choices.map((c) => c.response.allowed)).toEqual([true, false]);
  });
});
