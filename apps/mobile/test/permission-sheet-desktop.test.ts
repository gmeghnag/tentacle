/**
 * docs/feat/desktop-control.md D0: the daemon offers a desktop action
 * allow-once / deny only — a lasting "always" would let a later keystroke run
 * unasked on the person's machine.
 *
 * docs/feat/desktop-control-d4b.md: a GRANT ask adds the 10-minute lease of that
 * one window (`desktop_lease`), and the card says what it lends.
 */
import { describe, expect, test } from "bun:test";
import { askOrigin } from "@tentacle/client";
import {
  DESKTOP_ACTION_TOOL,
  type PermissionRequest,
  type PermissionRequestOptions,
  askOptions,
  wireOption,
} from "@tentacle/core";
import { type AskCtx, askCard } from "../src/ask-card.ts";
import { createPermissionSheet } from "../src/permission-sheet.ts";
import { offeredBy as sheetOptions, tapOn } from "./support/ask-view.ts";

/** A desktop ask: a grant one (`lease`) or a hard one; `session` is the
 * `desktopSession` bit (fix/desktop-app-grant-repeat D2) — auto-accept's first
 * contact, whose approval is the app's session grant. */
const desktopAsk = (lease: boolean, reply = false, session = false): PermissionRequest => ({
  kind: "desktop_action",
  tool: DESKTOP_ACTION_TOOL,
  level: "ask",
  title: "Type into “Notes — scratch”",
  detail: "Type into “Notes — scratch”",
  input: {},
  ...(lease ? { desktopLease: true as const } : {}),
  ...(session ? { desktopSession: true as const } : {}),
  ...(reply ? { reply: { maxChars: 2000 } } : {}),
});

const ctx: AskCtx = {
  origin: askOrigin({}),
  cols: 40,
  ageMs: null,
  othersExist: false,
  switches: {
    caps: undefined,
    phase: "unsupported",
    hasAutoAccept: false,
    autoAcceptShared: false,
    autoAcceptOn: false,
    error: null,
  },
};

/** The asks whose router view says the number is editable (this laptop's daemon). */
const EDITABLE = new WeakSet<PermissionRequest>();
function optionsOf(req: PermissionRequest): PermissionRequestOptions {
  const signal = new AbortController().signal;
  if (!EDITABLE.has(req)) {
    return { signal };
  }
  const options = askOptions(req).map(wireOption);
  return { signal, ask: { options, undrawn: 0, fieldEditable: true } };
}

/** The sheet's own `asking` state for `req` (the card reads `options` from it). */
async function stateOf(req: PermissionRequest) {
  const sheet = createPermissionSheet({ now: () => 1000, onChange: () => {} });
  void sheet.requester(req, optionsOf(req));
  await Promise.resolve();
  return sheet.view();
}

describe("sheetOptions for desktop_action", () => {
  test("a grant ask offers Allow once · Allow 10 min · Deny", () => {
    // Mutation: drop the branch (fall through to the generic path) → no lease row
    // and the daemon's `desktop_lease` option could never be chosen.
    expect(sheetOptions(desktopAsk(true)).map((o) => o.optionId)).toEqual([
      "allow_once",
      "desktop_lease",
      "reject_once",
    ]);
    expect(sheetOptions(desktopAsk(true)).map((o) => o.label)).toEqual([
      "Allow once",
      "Allow 10 min",
      "Deny",
    ]);
  });

  test("a hard ask offers no lease (and no allow_always either)", () => {
    // Mutation: offer the lease whenever the kind is `desktop_action` → red, and
    // the daemon would refuse the option.
    expect(sheetOptions(desktopAsk(false)).map((o) => o.optionId)).toEqual([
      "allow_once",
      "reject_once",
    ]);
  });

  // fix/desktop-ask-buttons: a remembering ask offers the session as its own
  // answer; the narrow one is this action only.
  test("a remembering ask offers once · for this session · deny", () => {
    const options = sheetOptions(desktopAsk(false, false, true));
    expect(options.map((o) => [o.optionId, o.label])).toEqual([
      ["allow_once", "Allow once"],
      ["desktop_session", "Allow for this session"],
      ["reject_once", "Deny"],
    ]);
  });

  test("the reply row comes last", () => {
    expect(sheetOptions(desktopAsk(true, true)).map((o) => o.optionId)).toEqual([
      "allow_once",
      "desktop_lease",
      "reject_once",
      "reply",
    ]);
  });
});

describe("responseFor", () => {
  test("desktop_lease is an allow-once naming the lease option", async () => {
    // The wire shape the daemon maps back (permission-map.ts). Mutation: send
    // `choice:"public"` (the container-share copy) → the lease is never opened.
    expect(await tapOn(desktopAsk(true), "desktop_lease")).toEqual({
      allowed: true,
      scope: "once",
      optionId: "desktop_lease",
    });
  });

  test("allow_once stays the narrow answer, by its own id", async () => {
    expect(await tapOn(desktopAsk(true), "allow_once")).toEqual({
      allowed: true,
      scope: "once",
      optionId: "allow_once",
    });
  });
});

describe("askCard's actions for a desktop ask", () => {
  test("Deny · Allow once · Allow 10 min, exactly one primary (the lease)", async () => {
    // The owner's 1b order, left to right (d4b). Mutation: keep deciding the
    // accent from `optionId !== "reject_once"` → Allow once and Allow 10 min are
    // BOTH accent (two primaries).
    const view = askCard(await stateOf(desktopAsk(true)), ctx);
    if (view?.kind !== "asking") {
      throw new Error("expected an asking card");
    }
    expect(view.actions.map((a) => a.optionId)).toEqual([
      "reject_once",
      "allow_once",
      "desktop_lease",
    ]);
    expect(view.actions.map((a) => a.label)).toEqual(["Deny", "Allow once", "Allow 10 min"]);
    expect(view.actions.filter((a) => a.primary).map((a) => a.optionId)).toEqual(["desktop_lease"]);
  });

  test("the caption says what 10 minutes lend, in the owner's words", async () => {
    const view = askCard(await stateOf(desktopAsk(true)), ctx);
    expect(view?.kind === "asking" ? view.caption : "missing").toBe(
      "10 min = only this window, only this turn. Stop it from here or the PC.",
    );
  });

  test("a hard ask: Deny · Allow once, Allow once primary, no caption", async () => {
    // Mutation: a caption for every desktop ask → a button that is not drawn is
    // explained (and D5's «asked every time» title says it already).
    const view = askCard(await stateOf(desktopAsk(false)), ctx);
    if (view?.kind !== "asking") {
      throw new Error("expected an asking card");
    }
    expect(view.actions.map((a) => a.optionId)).toEqual(["reject_once", "allow_once"]);
    expect(view.actions.filter((a) => a.primary).map((a) => a.optionId)).toEqual(["allow_once"]);
    expect(view.caption).toBeNull();
  });

  test("another ask keeps ONE primary and no caption", async () => {
    const view = askCard(
      await stateOf({ tool: "shell", level: "ask", title: "Run a shell command", input: {} }),
      ctx,
    );
    if (view?.kind !== "asking") {
      throw new Error("expected an asking card");
    }
    expect(view.actions.filter((a) => a.primary).map((a) => a.optionId)).toEqual(["allow_once"]);
    expect(view.caption).toBeNull();
  });
});

/**
 * docs/feat/desktop-control-d4c.md OD5: with a `fieldEditable` view the lease
 * row carries a minutes field, prefilled 10; without it (a pod's ask) the row
 * is D4b's fixed «Allow 10 min».
 */
const fieldAsk = (): PermissionRequest => {
  const req = desktopAsk(true);
  EDITABLE.add(req);
  return req;
};

/** An ARMED sheet with `req` on screen, and what it resolved with. */
async function armedSheet(req: PermissionRequest) {
  const sheet = createPermissionSheet({ now: () => 1000, onChange: () => {}, armMs: 0 });
  const answered = sheet.requester(req, optionsOf(req));
  await Promise.resolve();
  return { sheet, answered };
}

describe("the lease's minutes field (d4c)", () => {
  test("only an ask with the bit gets a field, prefilled 10", async () => {
    // Mutation: create the field for every lease ask → a pod-forwarded ask
    // could be given a typed duration → red.
    expect((await stateOf(fieldAsk())).kind === "asking").toBe(true);
    const withBit = await stateOf(fieldAsk());
    const without = await stateOf(desktopAsk(true));
    expect(withBit.kind === "asking" ? withBit.leaseMinutes : "x").toBe("10");
    expect(without.kind === "asking" ? without.leaseMinutes : "x").toBeUndefined();
  });

  test("the typed minutes ride the lease answer", async () => {
    // Mutation: `responseFor(optionId, "")` in `answer` (drop the field) → red.
    const { sheet, answered } = await armedSheet(fieldAsk());
    sheet.setLeaseMinutes("45");
    expect(sheet.answer("desktop_lease")).toBe("sent");
    expect(await answered).toEqual({
      allowed: true,
      scope: "once",
      optionId: "desktop_lease",
      value: 45,
    });
  });

  // Generic: any option's field, not only the lease's.
  test("another field: its default, unit, bounds and digit limit", async () => {
    const req: PermissionRequest = {
      tool: "shell",
      level: "ask",
      title: "Run",
      input: {},
    };
    const field = { kind: "seconds", min: 5, max: 30, default: 15, unit: "sec" };
    const ask = {
      options: [
        { optionId: "for", name: "For a while", role: "allow", primary: true, field },
        { optionId: "no", name: "Deny", role: "deny", quick: true },
      ],
      undrawn: 0,
      fieldEditable: true as const,
    };
    const sheet = createPermissionSheet({ now: () => 1000, onChange: () => {}, armMs: 0 });
    const answered = sheet.requester(req, { ask });
    const label = () => {
      const view = askCard(sheet.view(), ctx);
      if (view?.kind !== "asking") {
        throw new Error("expected an asking card");
      }
      return [view.actions.find((a) => a.optionId === "for")?.label, view.caption];
    };
    expect(label()).toEqual(["Allow 15 sec", null]);
    sheet.setLeaseMinutes("311");
    expect(label()[0]).toBe("Allow 31 sec");
    expect(sheet.answer("for")).toBe("ignored");
    sheet.setLeaseMinutes("20");
    expect(sheet.answer("for")).toBe("sent");
    expect(await answered).toEqual({ allowed: true, scope: "once", optionId: "for", value: 20 });
  });

  test("an invalid or empty field sends nothing; the ask stays", async () => {
    for (const text of ["", "0", "241"]) {
      const { sheet } = await armedSheet(fieldAsk());
      sheet.setLeaseMinutes(text);
      expect(sheet.answer("desktop_lease")).toBe("ignored");
      expect(sheet.view().kind).toBe("asking");
    }
  });

  test("without the bit the lease answer carries no minutes, whatever was typed", async () => {
    const { sheet, answered } = await armedSheet(desktopAsk(true));
    sheet.setLeaseMinutes("200");
    expect(sheet.answer("desktop_lease")).toBe("sent");
    expect(await answered).toEqual({ allowed: true, scope: "once", optionId: "desktop_lease" });
  });

  test("Allow once never carries minutes", async () => {
    const { sheet, answered } = await armedSheet(fieldAsk());
    sheet.setLeaseMinutes("60");
    expect(sheet.answer("allow_once")).toBe("sent");
    expect(await answered).toEqual({ allowed: true, scope: "once", optionId: "allow_once" });
  });

  test("the card spells the number, disables the button and says why when invalid", async () => {
    const { sheet } = await armedSheet(fieldAsk());
    sheet.setLeaseMinutes("45");
    const ok = askCard(sheet.view(), ctx);
    if (ok?.kind !== "asking") {
      throw new Error("expected an asking card");
    }
    const lease = ok.actions.find((a) => a.optionId === "desktop_lease");
    expect([lease?.label, lease?.disabled, ok.leaseField]).toEqual([
      "Allow 45 min",
      undefined,
      { text: "45", valid: true },
    ]);
    expect(ok.caption).toBe(
      "45 min = only this window, only this turn. Stop it from here or the PC.",
    );
    sheet.setLeaseMinutes("0");
    const bad = askCard(sheet.view(), ctx);
    if (bad?.kind !== "asking") {
      throw new Error("expected an asking card");
    }
    expect(bad.actions.find((a) => a.optionId === "desktop_lease")?.disabled).toBe(true);
    expect(bad.caption).toBe("Type 1–240 min.");
  });

  test("without the bit the card has no field and the fixed label", async () => {
    const view = askCard(await stateOf(desktopAsk(true)), ctx);
    if (view?.kind !== "asking") {
      throw new Error("expected an asking card");
    }
    expect(view.leaseField).toBeNull();
    expect(view.actions.map((a) => a.label)).toEqual(["Deny", "Allow once", "Allow 10 min"]);
  });
});

// feat/desktop-whole-pc D6 (review finding 5): the phone can pick it, from the
// `…` menu only — never a capsule, never the accent, never the lock screen's.
// It is the daemon's own option: the phone knows nothing of it but its fields.
describe("the whole-PC option on the phone", () => {
  const req: PermissionRequest = { ...desktopAsk(false, false, true), desktopWholePc: true };

  test("offered only when the ask says so, and a tap answers its id", async () => {
    expect(sheetOptions(req).map((o) => o.optionId)).toEqual([
      "allow_once",
      "desktop_session",
      "desktop_whole_pc",
      "reject_once",
    ]);
    expect(
      sheetOptions(desktopAsk(false, false, true)).some((o) => o.optionId === "desktop_whole_pc"),
    ).toBe(false);
    expect(await tapOn(req, "desktop_whole_pc")).toMatchObject({
      allowed: true,
      optionId: "desktop_whole_pc",
    });
  });

  // D9, the owner's phone variant B. Mutations: no band in `askLayout` → back in
  // the menu; `pick` ignored, or the value left out of the answer → red.
  test("where the number can be picked it is a band of its own, the lengths in view", async () => {
    const editable: PermissionRequest = { ...req };
    EDITABLE.add(editable);
    const { sheet, answered } = await armedSheet(editable);
    const card = () => {
      const view = askCard(sheet.view(), ctx);
      if (view?.kind !== "asking") throw new Error("expected an asking card");
      return view;
    };
    expect(card().band).toEqual({
      optionId: "desktop_whole_pc",
      title: "▣ Or: whole computer",
      detail:
        "Every app without asking, while you are at the computer. Browsers and terminals always ask.",
      choices: [
        { value: 15, label: "15 min", selected: false },
        { value: 30, label: "✓ 30 min", selected: true },
        { value: 60, label: "1 hour", selected: false },
        { value: 120, label: "2 hours", selected: false },
      ],
      action: "▣ Whole computer for 30 min",
    });
    // The ordinary answers are untouched, and it is in one place only.
    expect(card().actions.map((a) => [a.optionId, a.label])).toEqual([
      ["reject_once", "Deny"],
      ["allow_once", "Allow once"],
    ]);
    expect(card().menu?.map((m) => m.label)).not.toContain("Whole computer for 30 min");
    expect(card().menu?.[0]?.label).toBe("Allow for this session");
    // The lease's words and its typed field are not this ask's.
    expect([card().caption, card().leaseField]).toEqual([null, null]);
    // A value that is not offered changes nothing; a tap only picks, never answers.
    sheet.pick(45);
    expect(card().band?.action).toBe("▣ Whole computer for 30 min");
    sheet.pick(60);
    expect(card().band?.action).toBe("▣ Whole computer for 1 hour");
    expect(card().band?.choices.map((c) => c.selected)).toEqual([false, false, true, false]);
    expect(sheet.answer("desktop_whole_pc")).toBe("sent");
    expect(await answered).toMatchObject({ optionId: "desktop_whole_pc", value: 60 });
  });

  test("the picked length rides the answer; the ordinary ones carry none", async () => {
    const editable: PermissionRequest = { ...req };
    EDITABLE.add(editable);
    const whole = await armedSheet(editable);
    whole.sheet.pick(120);
    expect(whole.sheet.answer("desktop_whole_pc")).toBe("sent");
    expect(await whole.answered).toEqual({
      allowed: true,
      scope: "once",
      optionId: "desktop_whole_pc",
      value: 120,
    });
    const once = await armedSheet(editable);
    once.sheet.pick(120);
    expect(once.sheet.answer("allow_once")).toBe("sent");
    expect(await once.answered).toEqual({ allowed: true, scope: "once", optionId: "allow_once" });
  });

  // Not editable (no trust bit). Mutation: the option without `lasting` → it
  // becomes a capsule → red.
  test("without the bit the card puts it in the menu, not among the actions", async () => {
    const view = askCard(await stateOf(req), ctx);
    if (view === null || view.kind !== "asking") throw new Error("expected an asking card");
    expect(view.actions.map((a) => a.optionId)).toEqual(["reject_once", "allow_once"]);
    expect(view.band).toBeNull();
    expect(view.menu?.map((m) => m.label)).toEqual([
      "Allow for this session",
      "Whole computer for 30 min",
    ]);
  });
});

// feat/desktop-whole-pc P4: what the terminal preselects is never the phone's accent,
// because a lasting answer is picked from the menu on purpose. Mutation: the accent
// taken from any `primary` option, lasting too → red.
describe("the question about an ordinary app on the phone", () => {
  const cardOf = async (over: Partial<PermissionRequest>) => {
    const view = askCard(
      await stateOf({ ...desktopAsk(false, false, true), ...over } as PermissionRequest),
      ctx,
    );
    if (view?.kind !== "asking") throw new Error("expected an asking card");
    return {
      actions: view.actions.map((a) => [a.label, a.primary]),
      menu: view.menu?.map((m) => m.label),
    };
  };

  test("auto-accept on: Deny · Allow once, and the session in the menu", async () => {
    expect(await cardOf({ desktopSessionFirst: true })).toEqual({
      actions: [
        ["Deny", false],
        ["Allow once", true],
      ],
      menu: ["Allow for this session"],
    });
  });

  test("auto-accept off: the minutes stay a button, and the session is in the menu", async () => {
    expect(await cardOf({ desktopLease: true })).toEqual({
      actions: [
        ["Deny", false],
        ["Allow once", false],
        ["Allow 10 min", true],
      ],
      menu: ["Allow for this session"],
    });
  });
});
