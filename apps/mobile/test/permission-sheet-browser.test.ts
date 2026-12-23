import { describe, expect, test } from "bun:test";
import { BROWSER_ACTION_TOOL } from "@tentacle/core";
import { offeredBy as sheetOptions } from "./support/ask-view.ts";

// docs/feat/browser-asks-simplify.md D2: the browser tools supply their own options (the
// truth); a browser ask without them (a pod's raw ask) gets the standard set of any tool ask.
describe("sheetOptions for browser_action", () => {
  test("no tool-supplied options: the standard set", () => {
    const ids = sheetOptions({
      kind: "browser_action",
      tool: BROWSER_ACTION_TOOL,
      level: "ask",
      title: "Click “Delete” on example.com",
      input: {},
    }).map((o) => o.optionId);
    expect(ids).toEqual(["allow_once", "allow_always", "reject_once"]);
  });
});
