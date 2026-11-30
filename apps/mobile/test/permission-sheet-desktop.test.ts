import { describe, expect, test } from "bun:test";
import { DESKTOP_ACTION_TOOL } from "@tentacle/core";
import { sheetOptions } from "../src/permission-sheet.ts";

// docs/feat/desktop-control.md, slice D0: the daemon offers a desktop action
// allow-once / deny only — a lasting "always" would let a later keystroke run
// unasked on the person's machine.
describe("sheetOptions for desktop_action", () => {
  test("offers no allow_always", () => {
    const ids = sheetOptions({
      kind: "desktop_action",
      tool: DESKTOP_ACTION_TOOL,
      level: "ask",
      title: "Type into “Notes — scratch”",
      input: {},
    }).map((o) => o.optionId);
    expect(ids).toEqual(["allow_once", "reject_once"]);
  });
});
