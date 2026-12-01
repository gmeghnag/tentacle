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
import { DESKTOP_ACTION_TOOL, type PermissionRequest } from "@tentacle/core";
import { type AskCtx, askCard } from "../src/ask-card.ts";
import { createPermissionSheet, responseFor, sheetOptions } from "../src/permission-sheet.ts";

/** A desktop ask: a grant one (`lease`) or a hard one. */
const desktopAsk = (lease: boolean, reply = false): PermissionRequest => ({
  kind: "desktop_action",
  tool: DESKTOP_ACTION_TOOL,
  level: "ask",
  title: "Type into “Notes — scratch”",
  detail: "Type into “Notes — scratch”",
  input: {},
  ...(lease ? { desktopLease: true as const } : {}),
  ...(reply ? { reply: { maxChars: 2000 } } : {}),
});

const ctx: AskCtx = { origin: askOrigin({}), cols: 40, ageMs: null, hasAutoAccept: false };

/** The sheet's own `asking` state for `req` (the card reads `options` from it). */
async function stateOf(req: PermissionRequest) {
  const sheet = createPermissionSheet({ now: () => 1000, onChange: () => {} });
  void sheet.requester(req, { signal: new AbortController().signal });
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
  test("desktop_lease is an allow-once with the lease choice", () => {
    // The wire shape the daemon maps back (permission-map.ts). Mutation: send
    // `choice:"public"` (the container-share copy) → the lease is never opened.
    expect(responseFor("desktop_lease", "")).toEqual({
      allowed: true,
      scope: "once",
      choice: "lease",
    });
  });

  test("allow_once stays the narrow answer, with no choice", () => {
    expect(responseFor("allow_once", "")).toEqual({ allowed: true, scope: "once" });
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
