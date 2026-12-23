/** docs/feat/generic-ask-tui.md: the menu is built from the options' fields, never from a kind. */
import { describe, expect, test } from "bun:test";
import { type AskView, PermissionBroker, type PermissionRequest } from "@tentacle/core";
import { render } from "ink-testing-library";
import { createElement } from "react";
import { askMenu, askSourceOf, dangerStepView, dangerWord } from "../src/ask-menu.ts";
import { type PermissionController, usePermissionBroker } from "../src/permission-ui.ts";
import { menuFor } from "./support-ask-menu.ts";

type Option = AskView["options"][number];
const base: PermissionRequest = { tool: "shell", level: "ask", title: "t", input: {} };
const reply = { maxChars: 500 };
const opt = (optionId: string, role: string, over: Partial<Option> = {}): Option => ({
  optionId,
  name: optionId,
  role,
  ...over,
});
const risk = { risk: "This container is privileged", confirm: "Hold to share anyway" };
const of = (options: readonly Option[], undrawn = 0, req: PermissionRequest = base) =>
  askMenu(askSourceOf(req, { options, undrawn }), { req });
const editable = (options: readonly Option[], leaseMinutes = "") =>
  askMenu(
    { ...askSourceOf(base, { options, undrawn: 0 }), fieldEditable: true },
    { req: base, leaseMinutes },
  );
const chosen = (menu: ReturnType<typeof of>, i: number | undefined) =>
  i === undefined ? undefined : menu.choices[i]?.optionId;
const keysOf = (menu: ReturnType<typeof of>) => ({
  y: chosen(menu, menu.keys.y),
  a: chosen(menu, menu.keys.a),
  n: chosen(menu, menu.keys.n),
  t: chosen(menu, menu.keys.t),
});

describe("the standard sets", () => {
  test("labels, order, keys and preselection come from the options", () => {
    const tool = menuFor({ ...base, reply });
    expect(tool.choices.map((c) => c.label)).toEqual([
      "Allow once",
      "Allow for the rest of this session",
      "Deny",
      "No, let's talk about it",
    ]);
    expect(tool.preselect).toBe(0);
    expect(keysOf(tool)).toEqual({
      y: "allow_once",
      a: "allow_always",
      n: "reject_once",
      t: "reply",
    });
  });

  test("`a` is the first LASTING allow: keep-updated yes, a share or a lease no", () => {
    expect(keysOf(menuFor({ ...base, kind: "app_publish", appSync: true })).a).toBe("app_sync");
    expect(keysOf(menuFor({ ...base, kind: "container_share" })).a).toBeUndefined();
    expect(
      keysOf(menuFor({ ...base, kind: "desktop_action", desktopLease: true })).a,
    ).toBeUndefined();
  });

  test("the lease is primary and NOT preselected", () => {
    const menu = menuFor({ ...base, kind: "desktop_action", desktopLease: true });
    expect(menu.choices[menu.preselect]?.optionId).toBe("allow_once");
  });

  // feat/desktop-whole-pc P4 a. Mutations: `y` taken from `preselect` → red; a primary
  // option that is not lasting, or that has a number, preselected → the test above, red.
  test("auto-accept's question about an app: the session is preselected, `y` is still once", () => {
    const menu = menuFor({
      ...base,
      kind: "desktop_action",
      desktopSession: true,
      desktopSessionFirst: true,
      desktopWholePc: true,
    });
    expect(menu.choices.map((c) => c.optionId).slice(0, 2)).toEqual([
      "allow_once",
      "desktop_session",
    ]);
    expect(menu.choices[menu.preselect]?.optionId).toBe("desktop_session");
    expect(keysOf(menu)).toMatchObject({ y: "allow_once", a: "desktop_session" });
  });

  // P4 b: with auto-accept off the minutes and the session stand side by side.
  test("with auto-accept off nothing but the quick allow is preselected", () => {
    const menu = menuFor({
      ...base,
      kind: "desktop_action",
      desktopSession: true,
      desktopLease: true,
    });
    expect(menu.choices.map((c) => c.optionId).slice(0, 3)).toEqual([
      "allow_once",
      "desktop_lease",
      "desktop_session",
    ]);
    expect(menu.choices[menu.preselect]?.optionId).toBe("allow_once");
    expect(keysOf(menu)).toMatchObject({ y: "allow_once", a: "desktop_session" });
  });

  test("a danger option is never preselected, however primary", () => {
    const menu = of([
      opt("ok", "allow", { quick: true }),
      opt("bad", "allow", { primary: true, lasting: true, danger: risk }),
    ]);
    expect(chosen(menu, menu.preselect)).toBe("ok");
  });

  test("preselection is the quick allow wherever it stands", () => {
    const menu = of([opt("no", "deny", { quick: true }), opt("ok", "allow", { quick: true })]);
    expect(menu.preselect).toBe(1);
  });

  test("a laptop-built set's rows carry the declared responses", () => {
    const req: PermissionRequest = {
      ...base,
      options: [
        {
          id: "keep",
          label: "Keep",
          role: "allow",
          lasting: true,
          response: { allowed: true, scope: "session" },
        },
        { id: "no", label: "No", role: "deny", quick: true, response: { allowed: false } },
      ],
    };
    expect(menuFor(req).choices.map((c) => c.response)).toEqual([
      { allowed: true, scope: "session", optionId: "keep" },
      { allowed: false, optionId: "no" },
    ]);
  });

  test("a daemon's option is answered by role: a lasting one still says once + its id", () => {
    const menu = of([opt("always", "allow", { lasting: true }), opt("no", "deny")]);
    expect(menu.choices[0]?.response).toEqual({ allowed: true, scope: "once", optionId: "always" });
  });
});

describe("danger", () => {
  const set = [
    opt("go", "allow", { danger: risk }),
    opt("deny", "deny", { quick: true }),
    opt("talk", "reply"),
  ];

  test("last, below a separator, whatever its place on the wire", () => {
    const menu = of(set);
    expect(menu.choices.map((c) => c.optionId)).toEqual(["deny", "talk", "go"]);
    expect(menu.rows).toEqual([
      { kind: "choice", index: 0 },
      { kind: "choice", index: 1 },
      { kind: "separator" },
      { kind: "choice", index: 2 },
    ]);
    expect(menu.choices[2]?.danger).toEqual({
      risk: "This container is privileged",
      word: "share",
    });
  });

  test("no key and no preselection reaches it, whatever else it carries", () => {
    for (const flags of [{ quick: true }, { lasting: true }, { primary: true }]) {
      const menu = of([opt("go", "allow", { danger: risk, ...flags }), opt("deny", "deny")]);
      expect(keysOf(menu)).toEqual({ y: undefined, a: undefined, n: "deny", t: undefined });
      expect(menu.choices[menu.preselect]?.optionId).toBe("deny");
    }
    const only = of([opt("go", "deny", { danger: risk })]);
    expect(only.keys.n).toBeUndefined();
    expect(only.preselect).toBe(-1);
  });

  test("a danger option with a field gets no minutes field", () => {
    const field = { kind: "minutes", min: 1, max: 240, default: 10, unit: "min" };
    const menu = editable([opt("go", "allow", { danger: risk, field }), opt("deny", "deny")]);
    expect(menu.choices.some((c) => c.minutesField)).toBe(false);
  });

  test("the step's rows: the daemon's sentence, the three fixed lines, the prompt", () => {
    const choice = of(set).choices[2];
    if (choice === undefined) throw new Error("no danger choice");
    expect(dangerStepView(choice, "sha", 100)).toEqual([
      "⚠ RISK  go",
      "This container is privileged",
      "Asked every time, never remembered",
      "Never auto-accepted, never from the lock screen",
      "Esc to cancel",
      "Type share and press enter to confirm: sha▏",
    ]);
  });

  test.each([
    ["Hold to share anyway", "share"],
    [undefined, "confirm"],
    ["y", "confirm"],
    ["Hold", "confirm"],
    ["a".repeat(25), "confirm"],
    ["élève", "confirm"],
  ])("dangerWord(%p) is %p", (confirm, word) => {
    expect(dangerWord(confirm)).toBe(word);
  });
});

describe("keys and notes", () => {
  test("two quick allows are ambiguous: no `y`, the first safe once allow is preselected", () => {
    const menu = of([
      opt("a1", "allow", { quick: true }),
      opt("a2", "allow", { quick: true }),
      opt("no", "deny"),
    ]);
    expect(menu.keys.y).toBeUndefined();
    expect(menu.preselect).toBe(0);
  });

  test("no quick deny: `n` is the first deny", () => {
    expect(keysOf(of([opt("d1", "deny"), opt("d2", "deny")])).n).toBe("d1");
  });

  test("a question: Answer… preselected, `y` answers by text", () => {
    const menu = of([opt("skip", "deny", { quick: true }), opt("answer", "reply")]);
    expect(menu.answersByText).toBe(true);
    expect(menu.choices[menu.preselect]?.optionId).toBe("answer");
  });

  test("the browser row: only an eligible browser ask on a surface with the switch", () => {
    const req: PermissionRequest = { ...base, kind: "browser_action", reply };
    expect(menuFor(req, "", true).choices.map((c) => c.browserAuto === true)).toEqual([
      false,
      false,
      false,
      true,
      false,
    ]);
    for (const [r, sw] of [
      [req, false],
      [{ ...req, browserHard: "payment" }, true],
      [{ ...base, reply }, true],
    ] as const) {
      expect(menuFor(r as PermissionRequest, "", sw).choices.some((c) => c.browserAuto)).toBe(
        false,
      );
    }
  });

  test("the minutes field needs the option's field AND the laptop's bit", () => {
    const lease = { ...base, kind: "desktop_action" as const, desktopLease: true as const };
    expect(menuFor(lease).choices.some((c) => c.minutesField)).toBe(false);
    const row = menuFor(lease, "45", false, true).choices[1];
    expect(row).toMatchObject({ label: "Allow 45 min", minutesField: true });
    expect(row?.response.value).toBe(45);
    const plain = editable([opt("ok", "allow"), opt("no", "deny")]);
    expect(plain.choices.some((c) => c.minutesField)).toBe(false);
  });

  // Generic: any option's field, not only the lease's.
  test("another field: its default, unit, bounds and caption-independent answer", () => {
    const field = { kind: "seconds", min: 5, max: 30, default: 15, unit: "sec" };
    const options = [opt("go", "allow", { field }), opt("no", "deny")];
    expect(editable(options).choices[0]?.label).toBe("Allow 15 sec");
    expect(editable(options, "20").choices[0]).toMatchObject({
      label: "Allow 20 sec",
      response: { value: 20 },
    });
    expect(editable(options, "31").choices[0]?.response.value).toBeUndefined();
    expect(editable(options).field).toEqual(field);
  });

  test("undrawn options are counted in a note; nothing drawable says so", () => {
    expect(of([opt("no", "deny")], 1).rows.at(-1)).toEqual({
      kind: "note",
      text: "1 more option needs a newer tentacle",
    });
    expect(of([opt("no", "deny")], 2).rows.at(-1)).toEqual({
      kind: "note",
      text: "2 more options need a newer tentacle",
    });
    const none = of([], 3);
    expect(none.rows).toEqual([{ kind: "note", text: "Answer this on another device" }]);
    expect(none.nothingDrawable).toBe(true);
    expect(none.keys).toEqual({});
  });
});

describe("label hygiene", () => {
  test("bidi and control characters go, 80 cells, duplicates numbered", () => {
    const menu = of([
      opt("a", "allow", { name: "All\u202eow\u001b\nit" }),
      opt("b", "allow", { name: "x".repeat(200) }),
      opt("c", "deny", { name: "Same" }),
      opt("d", "deny", { name: "Same" }),
      opt("e", "deny", { name: "Same" }),
    ]);
    const labels = menu.choices.map((c) => c.label);
    expect(labels[0]).toBe("Allow it");
    expect(labels[1]).toBe(`${"x".repeat(79)}…`);
    expect(labels.slice(2)).toEqual(["Same", "Same (2)", "Same (3)"]);
  });

  test("the risk sentence is one line of at most 300 characters", () => {
    const menu = of([opt("go", "allow", { danger: { risk: `a\n${"b".repeat(400)}` } })]);
    const text = menu.choices[0]?.danger?.risk ?? "";
    expect(text.startsWith("a b")).toBe(true);
    expect(text.length).toBe(300);
  });
});

describe("usePermissionBroker", () => {
  const delay = (ms: number) => new Promise((r) => setTimeout(r, ms));
  const mount = () => {
    const broker = new PermissionBroker();
    const seen: { current?: PermissionController } = {};
    const Probe = () => {
      seen.current = usePermissionBroker(broker);
      return null;
    };
    const app = render(createElement(Probe));
    return { broker, seen, unmount: () => app.unmount() };
  };
  const view = (options: readonly Option[]): AskView => ({ options, undrawn: 0 });

  test("auto-accept answers with the daemon's quick id, on arrival and on the flip", async () => {
    const { broker, seen, unmount } = mount();
    await delay(30);
    const ask = view([opt("go_1", "allow", { quick: true }), opt("no", "deny", { quick: true })]);
    const onScreen = broker.request(base, { ask });
    await delay(30);
    seen.current?.toggleAutoApprove();
    expect(await onScreen).toEqual({ allowed: true, scope: "once", optionId: "go_1" });
    expect(await broker.request(base, { ask })).toEqual({
      allowed: true,
      scope: "once",
      optionId: "go_1",
    });
    unmount();
  });

  test("a withdrawal in the danger step sends nothing and resets the mode", async () => {
    const { broker, seen, unmount } = mount();
    await delay(30);
    const controller = new AbortController();
    const ask = view([opt("go", "allow", { danger: risk }), opt("no", "deny", { quick: true })]);
    const answered = broker.request(base, { ask, signal: controller.signal });
    await delay(30);
    seen.current?.setMode({ mode: "danger", optionId: "go", text: "sha", openedAt: 0 });
    controller.abort();
    expect((await answered).dismissed).toBe(true);
    expect(seen.current?.readMode()).toEqual({ mode: "menu" });
    unmount();
  });
});
