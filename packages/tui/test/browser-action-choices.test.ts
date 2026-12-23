import { describe, expect, test } from "bun:test";
import { BROWSER_ACTION_TOOL } from "@tentacle/core";
import { permissionCaption } from "../src/permission-ui.ts";
import { choicesFor as buildPermissionChoices, menuFor } from "./support-ask-menu.ts";

// docs/feat/browser-ask-switch.md D3 + docs/feat/browser-asks-simplify.md S4: a
// browser ask's choices, and the hard ask's one caption (it names the auto-accept).
const ask = (extra: Record<string, unknown> = {}) => ({
  kind: "browser_action" as const,
  tool: BROWSER_ACTION_TOOL,
  level: "ask" as const,
  title: "Click “Pay now” on shop.test",
  detail: "payment",
  input: {},
  ...extra,
});

// docs/feat/browser-asks-simplify.md D2: the browser tools supply their own options (the
// truth); a browser ask WITHOUT them (a pod's raw ask) gets the standard set of any tool ask.
describe("buildPermissionChoices for browser_action", () => {
  test("no tool-supplied options: the standard set, as any tool ask", () => {
    const choices = buildPermissionChoices(ask());
    expect(choices.map((c) => c.response.allowed)).toEqual([true, true, false]);
  });

  test("the tool's own options are served as they are", () => {
    const options = [
      {
        id: "allow_site",
        label: "Allow on shop.test for this session",
        role: "allow",
        lasting: true,
        response: { allowed: true, scope: "once", choice: "site" },
      },
      {
        id: "allow_once",
        label: "Only this time",
        role: "allow",
        quick: true,
        response: { allowed: true, scope: "once" },
      },
      { id: "reject_once", label: "Deny", role: "deny", quick: true, response: { allowed: false } },
    ];
    const choices = buildPermissionChoices(ask({ options }));
    expect(choices.map((c) => c.label)).toEqual([
      "Allow on shop.test for this session",
      "Only this time",
      "Deny",
    ]);
  });
});

describe("permissionCaption: a hard browser ask", () => {
  const caption = (req: ReturnType<typeof ask>) => permissionCaption(req, menuFor(req));

  test("names the reason and says the auto-accept cannot answer it", () => {
    expect(caption(ask({ browserHard: "payment" }))).toBe(
      "always asks: payment — auto-accept never answers it",
    );
    expect(caption(ask({ browserHard: "secret" }))).toBe(
      "always asks: password or card — auto-accept never answers it",
    );
  });

  test("an unknown reason is said in words; an eligible ask adds no row", () => {
    expect(caption(ask({ browserHard: "a future gate" }))).toBe(
      "always asks: a sensitive action — auto-accept never answers it",
    );
    expect(caption(ask())).toBeNull();
  });
});
