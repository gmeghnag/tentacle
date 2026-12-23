import { describe, expect, test } from "bun:test";
import { BROWSER_ACTION_TOOL } from "@tentacle/core";
import { permissionOptions } from "../src/permission-map.ts";
import { legacyOptionKind } from "./support/legacy-kind.ts";

// docs/feat/browser-inspect.md B5, then docs/feat/browser-asks-simplify.md D2: the browser
// tools supply their own options (served as they are); a browser ask WITHOUT them (a pod's
// raw ask, whose effect stays in the pod) is any tool ask.
describe("permissionOptions for browser_action", () => {
  test("the tool's own options are served; none → the standard set", () => {
    const own = permissionOptions({
      kind: "browser_action",
      tool: BROWSER_ACTION_TOOL,
      level: "ask",
      title: "Click “Pay” on shop.example",
      input: {},
      options: [
        {
          id: "allow_site",
          label: "Allow on shop.example for this session",
          role: "allow",
          lasting: true,
          response: { allowed: true, scope: "once", choice: "site" },
        },
        {
          id: "reject_once",
          label: "Deny",
          role: "deny",
          quick: true,
          response: { allowed: false },
        },
      ],
    }).map((o) => o.optionId);
    expect(own).toEqual(["allow_site", "reject_once"]);
    const kinds = permissionOptions({
      kind: "browser_action",
      tool: BROWSER_ACTION_TOOL,
      level: "ask",
      title: "Click “Pay” on shop.example",
      input: {},
    }).flatMap((o) => legacyOptionKind(o) ?? []);
    expect(kinds).toEqual(["allow_once", "allow_always", "reject_once"]);
  });
});
