/**
 * docs/feat/browser-asks-simplify.md D1/R1-2: one switch. The session's
 * auto-accept answers a browser act unless the browser scope marked it `human`
 * (its hard set: K2, K3); a browser scope's own «Allow on <site> for this
 * session» is a lasting `choice: "site"`, a word in the generic validator.
 */
import { describe, expect, test } from "bun:test";
import { type AskChoice, validateAskChoices } from "../src/ask-choices.ts";
import { BROWSER_ACTION_TOOL, type PermissionRequest, autoApproves } from "../src/permission.ts";

const act: PermissionRequest = {
  kind: "browser_action",
  tool: BROWSER_ACTION_TOOL,
  level: "ask",
  title: "Click “Red shoes” on https://shop.example",
  input: {},
};

describe("autoApproves covers the browser (D1)", () => {
  test("a non-hard browser act is answered by the session's auto-accept", () => {
    // Mutation: exclude `browser_action` again → red.
    expect(autoApproves(act, true)).toBe(true);
  });

  test("never a hard one (`human`), never a foreign turn's", () => {
    expect(autoApproves({ ...act, human: true, browserHard: "payment" }, true)).toBe(false);
    expect(autoApproves({ ...act, human: true, browserHard: "secret" }, true)).toBe(false);
    expect(autoApproves(act, false)).toBe(false);
  });

  test("the desktop's acts stay out (separate scopes: each decides its own)", () => {
    expect(autoApproves({ ...act, kind: "desktop_action" }, true)).toBe(false);
  });
});

describe("the `site` choice is a lasting allow (R1-2)", () => {
  const allowSite: AskChoice = {
    id: "allow_site",
    label: "Allow on shop.example for this session",
    role: "allow",
    lasting: true,
    response: { allowed: true, scope: "once", choice: "site" },
  };
  const once: AskChoice = {
    id: "allow_once",
    label: "Only this time",
    role: "allow",
    quick: true,
    response: { allowed: true, scope: "once" },
  };
  const deny: AskChoice = {
    id: "reject_once",
    label: "Deny",
    role: "deny",
    quick: true,
    response: { allowed: false },
  };

  test("a lasting option whose response is `choice: site` validates", () => {
    expect(validateAskChoices([allowSite, once, deny])).toBeNull();
  });

  test("`site` is never a quick answer (a quick one is never lasting)", () => {
    expect(validateAskChoices([{ ...allowSite, quick: true }, deny])).not.toBeNull();
  });
});
