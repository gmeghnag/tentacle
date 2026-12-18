/**
 * docs/feat/generic-ask-web.md: the browser's read-only view of an ask's options
 * is the phone's own layout (no web-side wording). Mutation: put a danger label
 * into `choices` → the danger test is red.
 */
import { describe, expect, test } from "bun:test";
import type { AskView } from "@tentacle/core";
import type { PermissionOption } from "@tentacle/protocol";
import { askLayout } from "../../mobile/src/ask-options.ts";
import { webAskView } from "../src/ask-view.ts";

const opt = (over: Partial<PermissionOption> & Pick<PermissionOption, "optionId" | "name">) =>
  ({ role: "allow", ...over }) as PermissionOption;
const view = (options: PermissionOption[], undrawn = 0): AskView => ({ options, undrawn });

describe("webAskView", () => {
  test("allow + deny + lasting + reply: the layout's own order and labels", () => {
    const ask = view([
      opt({ optionId: "deny", name: "Deny", role: "deny", quick: true }),
      opt({ optionId: "once", name: "Allow once", primary: true }),
      opt({ optionId: "always", name: "Always allow", lasting: true }),
      opt({ optionId: "talk", name: "Let's talk", role: "reply" }),
    ]);
    const layout = askLayout(ask, { leaseField: false });
    const web = webAskView(ask);
    expect(web?.choices).toEqual([...layout.capsules, ...layout.menu].map((o) => o.label));
    expect(web?.choices).toContain("Always allow");
    expect(web?.danger).toEqual([]);
    expect(web?.note).toBeNull();
    expect(web?.nothingDrawable).toBe(false);
  });

  test("a danger option is drawn only as danger, with its risk sentence verbatim", () => {
    const ask = view([
      opt({ optionId: "deny", name: "Deny", role: "deny" }),
      opt({
        optionId: "risky",
        name: "Share",
        danger: { risk: "This container is privileged", confirm: "Hold" },
      }),
    ]);
    const web = webAskView(ask);
    expect(web?.danger).toEqual([{ label: "Share", risk: "This container is privileged" }]);
    expect(web?.choices).toEqual(["Deny"]);
    expect(web?.choices).not.toContain("Share");
  });

  test("undrawn options give the layout's note; nothing drawable is reported", () => {
    expect(webAskView(view([opt({ optionId: "a", name: "Allow" })], 2))?.note).toBe(
      "2 more options need a newer tentacle",
    );
    expect(webAskView(view([opt({ optionId: "a", name: "Allow" })], 1))?.note).toBe(
      "1 more option needs a newer tentacle",
    );
    const none = webAskView(view([opt({ optionId: "r", name: "Say", role: "reply" })], 1));
    expect(none?.nothingDrawable).toBe(true);
    expect(none?.choices).toEqual([]);
  });

  test("a hostile label and risk are sanitized and bounded", () => {
    const evil = `A\u202eB\u001b[31m${"x".repeat(200)}\u0007`;
    const web = webAskView(
      view([
        opt({ optionId: "deny", name: evil, role: "deny" }),
        opt({ optionId: "risky", name: "S", danger: { risk: `r\u202e\u0000${evil}` } }),
      ]),
    );
    const all = [...(web?.choices ?? []), ...(web?.danger.map((d) => d.risk) ?? [])];
    for (const text of all) {
      // biome-ignore lint/suspicious/noControlCharactersInRegex: asserting their absence
      expect(/[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/.test(text)).toBe(false);
    }
    expect([...(web?.choices[0] ?? "")].length).toBeLessThanOrEqual(80);
  });

  test("no view → null (a local request keeps today's row)", () => {
    expect(webAskView(undefined)).toBeNull();
  });
});
