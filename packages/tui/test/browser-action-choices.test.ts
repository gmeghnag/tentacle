import { describe, expect, test } from "bun:test";
import { BROWSER_ACTION_TOOL } from "@tentacle/core";
import { permissionCaption } from "../src/permission-ui.ts";
import { choicesFor as buildPermissionChoices, menuFor } from "./support-ask-menu.ts";

// docs/feat/browser-ask-switch.md D3: a browser ask's third row, and the hard
// ask's one caption. Mutation: offer the row for a HARD ask (`browserHard` set)
// or without `browserSwitch` → the negative rows below fail.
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

describe("buildPermissionChoices: the browser switch row", () => {
  test("absent by default (a surface that cannot set the switch)", () => {
    const choices = buildPermissionChoices(ask());
    expect(choices.map((c) => c.label)).toEqual([
      "Allow once",
      "Allow for the rest of this session",
      "Deny",
    ]);
    expect(choices.some((c) => c.browserAuto === true)).toBe(false);
  });

  test("an eligible ask and a settable switch: one more row, allow-once, marked", () => {
    const choices = buildPermissionChoices(ask(), "", true);
    expect(choices.map((c) => c.label)).toEqual([
      "Allow once",
      "Allow for the rest of this session",
      "Deny",
      "Allow once, and act without asking in this session's browser",
    ]);
    expect(choices[3]?.response).toEqual({ allowed: true, scope: "once" });
    expect(choices[3]?.browserAuto).toBe(true);
  });

  test("a HARD ask never gets it, even where the switch is settable", () => {
    const choices = buildPermissionChoices(ask({ browserHard: "payment" }), "", true);
    expect(choices.map((c) => c.label)).toEqual([
      "Allow once",
      "Allow for the rest of this session",
      "Deny",
    ]);
    expect(choices.some((c) => c.browserAuto === true)).toBe(false);
  });

  test("another once-only ask is unchanged by the flag", () => {
    const choices = buildPermissionChoices(
      { ...ask(), kind: "workflow_approve", tool: "workflow_run" },
      "",
      true,
    );
    expect(choices.map((c) => c.label)).toEqual(["Allow once", "Deny"]);
  });
});

describe("permissionCaption: a hard browser ask", () => {
  const caption = (req: ReturnType<typeof ask>) => permissionCaption(req, menuFor(req));

  test("names the reason and says the switch cannot answer it", () => {
    expect(caption(ask({ browserHard: "payment" }))).toBe(
      "always asks: payment — the browser switch never answers it",
    );
    expect(caption(ask({ browserHard: "secret" }))).toBe(
      "always asks: password or card — the browser switch never answers it",
    );
  });

  test("an unknown reason is said in words; an eligible ask adds no row", () => {
    expect(caption(ask({ browserHard: "a future gate" }))).toBe(
      "always asks: a sensitive action — the browser switch never answers it",
    );
    expect(caption(ask())).toBeNull();
  });
});
