/**
 * The phone's browser ask (docs/feat/browser-asks-simplify.md): the ask sheet's
 * trailing row. A hard browser ask says why it always asks (a ghost switch);
 * every other ask, the browser's included, gets the generic auto-accept row.
 * The browser's own «act without asking» switch is gone.
 */
import { describe, expect, test } from "bun:test";
import { askOrigin } from "@tentacle/client";
import { BROWSER_ACTION_TOOL, type PermissionRequest } from "@tentacle/core";
import { type AskSwitchCtx, askCard, askSwitchRow } from "../src/ask-card.ts";
import { createPermissionSheet } from "../src/permission-sheet.ts";

const switches = (over: Partial<AskSwitchCtx> = {}): AskSwitchCtx => ({
  hasAutoAccept: false,
  autoAcceptShared: false,
  autoAcceptOn: false,
  ...over,
});

const browserAsk = (over: Partial<PermissionRequest> = {}): PermissionRequest => ({
  tool: BROWSER_ACTION_TOOL,
  kind: "browser_action",
  level: "ask",
  title: "Click «Pay»",
  detail: "example.com",
  input: {},
  ...over,
});

async function stateOf(req: PermissionRequest) {
  const sheet = createPermissionSheet({ now: () => 1000, onChange: () => {} });
  void sheet.requester(req, { signal: new AbortController().signal });
  await Promise.resolve();
  return sheet.view();
}

describe("askSwitchRow", () => {
  test("another ask kind keeps the generic auto-accept row and menu entry", () => {
    const row = askSwitchRow(
      { ...browserAsk({ kind: "tool", tool: "shell" }) },
      switches({ hasAutoAccept: true, autoAcceptShared: true }),
    );
    expect(row).toMatchObject({
      kind: "generic",
      on: false,
      interactive: true,
      menu: { id: "auto_accept", label: "Auto-accept" },
    });
    expect(row?.text).toContain("Auto-accept");
    // No link, no generic row (the sheet draws nothing).
    expect(askSwitchRow({ ...browserAsk({ kind: "tool" }) }, switches())).toBeNull();
  });

  test("a plain browser ask gets the generic row too, never a browser one", () => {
    const row = askSwitchRow(
      browserAsk(),
      switches({ hasAutoAccept: true, autoAcceptShared: true }),
    );
    expect(row?.kind).toBe("generic");
    expect(row?.menu).toEqual({ id: "auto_accept", label: "Auto-accept" });
    expect(row?.text).not.toContain("act without asking");
    expect(askSwitchRow(browserAsk(), switches())).toBeNull();
  });

  test("a hard ask: the approved words, the switch disabled, no menu entry", () => {
    const payment = askSwitchRow(
      browserAsk({ browserHard: "payment" }),
      switches({ hasAutoAccept: true, autoAcceptShared: true, autoAcceptOn: true }),
    );
    expect(payment).toEqual({
      kind: "browser",
      text: "Browser · always asks: payment — auto-accept never answers it",
      on: true,
      interactive: false,
      menu: null,
    });
    // Even with no auto-accept link the words are shown.
    expect(askSwitchRow(browserAsk({ browserHard: "secret" }), switches())?.text).toBe(
      "Browser · always asks: password or card — auto-accept never answers it",
    );
    // A newer daemon's reason is never shown raw, and never refuses.
    expect(askSwitchRow(browserAsk({ browserHard: "webauthn" }), switches())?.text).toBe(
      "Browser · always asks: a sensitive action — auto-accept never answers it",
    );
  });

  test("the card's `…` offers «Auto-accept» on a browser ask, never a browser entry", async () => {
    const view = askCard(await stateOf(browserAsk()), {
      origin: askOrigin({}),
      cols: 40,
      ageMs: null,
      othersExist: false,
      switches: switches({ hasAutoAccept: true, autoAcceptShared: true }),
    });
    expect(view?.kind === "asking" ? view.menu?.map((m) => m.kind) : null).toEqual([
      "option",
      "auto_accept",
    ]);
  });

  test("a hard browser ask's card has no auto-accept entry", async () => {
    const view = askCard(await stateOf(browserAsk({ browserHard: "payment" })), {
      origin: askOrigin({}),
      cols: 40,
      ageMs: null,
      othersExist: false,
      switches: switches({ hasAutoAccept: true, autoAcceptShared: true }),
    });
    expect(view?.kind === "asking" ? (view.menu ?? []).map((m) => m.kind) : []).toEqual(["option"]);
  });
});
