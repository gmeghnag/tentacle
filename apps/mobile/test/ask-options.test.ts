/**
 * The phone's layout of an ask's options, by fields (docs/feat/generic-ask-phone.md
 * Design 2): every standard set, the D9 danger set, and what a buggy or
 * untrusted daemon could send.
 */
import { describe, expect, test } from "bun:test";
import { type PermissionRequest, standardOptions, wireOption } from "@tentacle/core";
import type { PermissionOption } from "@tentacle/protocol";
import { askLayout } from "../src/ask-options.ts";

const base: PermissionRequest = { tool: "shell", level: "ask", title: "Run", input: {} };
const lay = (options: readonly PermissionOption[], undrawn = 0, leaseField = false) =>
  askLayout({ options, undrawn }, { leaseField });
const shape = (req: PermissionRequest) => {
  const l = lay(standardOptions(req).map(wireOption));
  return {
    capsules: l.capsules.map((c) => `${c.label}${c.accent ? "*" : ""}`),
    menu: l.menu.map((m) => m.label),
    danger: l.danger.length,
  };
};
const TALK = "No, let's talk about it";
const deny: PermissionOption = { optionId: "no", name: "No", role: "deny", quick: true };
const allow = (id: string, extra: Partial<PermissionOption> = {}): PermissionOption => ({
  optionId: id,
  name: id,
  role: "allow",
  ...extra,
});

describe("the standard sets", () => {
  test("an ordinary ask: Deny · Allow once, the session rule and the reply in «…»", () => {
    expect(shape(base)).toEqual({
      capsules: ["Deny", "Allow once*"],
      menu: ["Allow for the rest of this session", TALK],
      danger: 0,
    });
  });

  test("a share shows PUBLIC, the secret link last as the accent", () => {
    expect(shape({ ...base, kind: "container_share" })).toEqual({
      capsules: ["Deny", "Share PUBLICLY: anyone with the address", "Share with a secret link*"],
      menu: [TALK],
      danger: 0,
    });
  });

  test("a first publish has «Allow & keep updated» in «…»", () => {
    expect(shape({ ...base, kind: "app_publish", appSync: true })).toEqual({
      capsules: ["Deny", "Allow once*"],
      menu: ["Allow & keep updated", TALK],
      danger: 0,
    });
  });

  test("a desktop grant keeps 1b: Deny · Allow once · Allow 10 min, accent on the lease", () => {
    expect(shape({ ...base, kind: "desktop_action", desktopLease: true })).toEqual({
      capsules: ["Deny", "Allow once", "Allow 10 min*"],
      menu: [TALK],
      danger: 0,
    });
  });

  test("a remembering desktop ask: Deny · Allow once, the session in «…»", () => {
    expect(shape({ ...base, kind: "desktop_action", desktopSession: true })).toEqual({
      capsules: ["Deny", "Allow once*"],
      menu: ["Allow for this session", TALK],
      danger: 0,
    });
  });

  test("a once-only ask (a hard desktop ask)", () => {
    expect(shape({ ...base, kind: "desktop_action" })).toEqual({
      capsules: ["Deny", "Allow once*"],
      menu: [TALK],
      danger: 0,
    });
  });

  // docs/feat/browser-asks-simplify.md D2: the browser tools supply their own options; a
  // browser ask without them (a pod's raw ask) is any tool ask.
  test("a browser ask with no tool-supplied options: the standard set", () => {
    expect(shape({ ...base, kind: "browser_action" }).menu).toEqual([
      "Allow for the rest of this session",
      TALK,
    ]);
  });
});

describe("the field", () => {
  const options = standardOptions({ ...base, kind: "desktop_action", desktopLease: true }).map(
    wireOption,
  );
  test("drawn only where the surface draws it", () => {
    expect(lay(options, 0, false).capsules.some((c) => c.field)).toBe(false);
    expect(
      lay(options, 0, true)
        .capsules.filter((c) => c.field)
        .map((c) => c.optionId),
    ).toEqual(["desktop_lease"]);
  });
});

describe("a question, and an ask with no allow", () => {
  const skip: PermissionOption = { optionId: "skip", name: "Skip", role: "deny", quick: true };
  const answer: PermissionOption = { optionId: "answer", name: "Answer…", role: "reply" };

  test("Skip · Answer…, the reply as the accent", () => {
    const l = lay([skip, answer]);
    expect(l.capsules).toEqual([
      { optionId: "skip", label: "Skip", field: false, accent: false },
      { optionId: "answer", label: "Answer…", field: false, accent: true },
    ]);
    expect(l.menu).toEqual([]);
  });

  test("no reply: Skip alone, no accent", () => {
    expect(lay([skip]).capsules).toEqual([
      { optionId: "skip", label: "Skip", field: false, accent: false },
    ]);
  });
});

describe("placement by flags", () => {
  test("at most two approval capsules; the rest behind «…», in the daemon's order", () => {
    const l = lay([allow("a"), allow("b"), allow("c"), allow("d", { quick: true }), deny]);
    expect(l.capsules.map((c) => c.optionId)).toEqual(["no", "a", "d"]);
    expect(l.menu.map((m) => m.optionId)).toEqual(["b", "c"]);
  });

  test("the primary beats the quick allow as the accent", () => {
    const l = lay([allow("q", { quick: true }), allow("p", { primary: true }), deny]);
    expect(l.capsules.map((c) => [c.optionId, c.accent])).toEqual([
      ["no", false],
      ["q", false],
      ["p", true],
    ]);
  });

  test("a lasting allow marked primary stays in «…»", () => {
    const l = lay([
      allow("q", { quick: true }),
      allow("p", { primary: true, lasting: true }),
      deny,
    ]);
    expect(l.capsules.find((c) => c.accent)?.optionId).toBe("q");
    expect(l.menu.map((m) => m.optionId)).toEqual(["p"]);
  });

  test("two quick allows: no accent, both in the daemon's order", () => {
    const l = lay([allow("b", { quick: true }), allow("a", { quick: true }), deny]);
    expect(l.capsules.map((c) => [c.optionId, c.accent])).toEqual([
      ["no", false],
      ["b", false],
      ["a", false],
    ]);
  });

  test("two quick denies: neither is a capsule, both are in «…»", () => {
    const l = lay([deny, { ...deny, optionId: "no2", name: "Never" }, allow("a", { quick: true })]);
    expect(l.capsules.map((c) => c.optionId)).toEqual(["a"]);
    expect(l.menu.map((m) => m.optionId)).toEqual(["no", "no2"]);
  });
});

describe("danger", () => {
  const talk: PermissionOption = { optionId: "talk", name: "Talk", role: "reply" };
  const risky = allow("risky", { danger: { risk: "privileged" } });

  test("the D9 set: one capsule, the reply in «…», the danger option on its own row", () => {
    const l = lay([deny, talk, risky]);
    expect(l.capsules.map((c) => [c.optionId, c.accent])).toEqual([["no", false]]);
    expect(l.menu.map((m) => m.optionId)).toEqual(["talk"]);
    expect(l.danger).toEqual([
      {
        optionId: "risky",
        label: "risky",
        field: false,
        risk: "privileged",
        confirm: "Hold to confirm",
      },
    ]);
  });

  for (const [name, extra] of [
    ["quick", { quick: true }],
    ["lasting", { lasting: true }],
    ["primary", { primary: true }],
  ] as const) {
    test(`danger + ${name} is a danger row and nothing else`, () => {
      const l = lay([deny, allow("x", { ...extra, danger: { risk: "r" } })], 0, true);
      expect(l.danger.map((d) => d.optionId)).toEqual(["x"]);
      expect(l.capsules.map((c) => c.optionId)).toEqual(["no"]);
      expect(l.menu).toEqual([]);
    });
  }

  test("a danger deny or reply is not a capsule or a menu item either", () => {
    const l = lay([
      { ...deny, danger: { risk: "r" } },
      { ...talk, danger: { risk: "r" } },
      allow("a", { quick: true }),
    ]);
    expect(l.capsules.map((c) => c.optionId)).toEqual(["a"]);
    expect(l.menu).toEqual([]);
    expect(l.danger.map((d) => d.optionId)).toEqual(["no", "talk"]);
  });
});

describe("what cannot be drawn", () => {
  test("the note counts them", () => {
    expect(lay([deny], 0).undrawnNote).toBeNull();
    expect(lay([deny], 1).undrawnNote).toBe("1 more option needs a newer tentacle");
    expect(lay([deny], 3).undrawnNote).toBe("3 more options need a newer tentacle");
  });

  test("nothing drawable: no allow and no deny, so no capsule at all", () => {
    for (const set of [[], [{ optionId: "talk", name: "Talk", role: "reply" }]]) {
      const l = lay(set, 2);
      expect(l.nothingDrawable).toBe(true);
      expect(l.capsules).toEqual([]);
      expect(l.menu).toEqual([]);
    }
    expect(lay([deny]).nothingDrawable).toBe(false);
  });
});

describe("label hygiene", () => {
  const label = (name: string) => lay([{ ...deny, name }]).capsules[0]?.label;

  test("bidi, zero-width and control characters are out, on one line", () => {
    expect(label("\u202eDe\u200bny\u0007\nnow\u2066")).toBe("Deny now");
    expect(label("\u202eDe\u200bny")).toBe("Deny");
    expect(label("\u001b[31mDeny\u001b[0m")).toBe("Deny");
  });

  test("bounded to 80 characters with an ellipsis; an empty label is still a label", () => {
    expect(label("x".repeat(80))).toBe("x".repeat(80));
    expect(label("x".repeat(81))).toBe(`${"x".repeat(79)}…`);
    expect(label("\u200b")).toBe("Option");
  });

  test("two options that read the same are numbered, wherever they are drawn", () => {
    const l = lay([
      allow("a", { name: "Allow", quick: true }),
      allow("b", { name: "Allow", lasting: true }),
      allow("c", { name: "Allow\u200b", danger: { risk: "r" } }),
      deny,
    ]);
    expect(l.capsules.find((c) => c.optionId === "a")?.label).toBe("Allow");
    expect(l.menu[0]?.label).toBe("Allow (2)");
    expect(l.danger[0]?.label).toBe("Allow (3)");
  });

  test("the risk sentence is bounded to 300 and the confirm word to 80", () => {
    const l = lay([
      deny,
      allow("x", { danger: { risk: "r".repeat(400), confirm: "c".repeat(99) } }),
    ]);
    expect(l.danger[0]?.risk).toBe(`${"r".repeat(299)}…`);
    expect(l.danger[0]?.confirm).toBe(`${"c".repeat(79)}…`);
  });
});
