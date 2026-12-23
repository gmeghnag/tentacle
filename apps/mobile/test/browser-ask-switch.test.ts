/**
 * The phone's browser ask (docs/feat/browser-ask-switch.md D2): the ask sheet's
 * own switch row, the `…` entry that replaces «Auto-accept» on such an ask, and
 * the one truth (`browserAutoSwitch`) the row, the Browser page and Session info
 * share.
 */
import { describe, expect, test } from "bun:test";
import { askOrigin } from "@tentacle/client";
import { BROWSER_ACTION_TOOL, type PermissionRequest, TOOL_GROUPS } from "@tentacle/core";
import type { SessionCapabilitiesWire } from "@tentacle/protocol";
import { type AskSwitchCtx, askCard, askSwitchRow } from "../src/ask-card.ts";
import { browserAutoSwitch } from "../src/browser-view.ts";
import { createPermissionSheet } from "../src/permission-sheet.ts";

const caps = (over: {
  readonly actions?: "ask" | "auto";
  readonly locked?: true;
  readonly browser?: false;
}): SessionCapabilitiesWire => ({
  disabledMcp: [],
  disabledSkills: [],
  disabledTools: over.locked === true ? [...(TOOL_GROUPS.browser ?? [])] : [],
  ...(over.browser === false
    ? {}
    : {
        browser: {
          enabled: over.locked !== true,
          actions: over.actions ?? "ask",
          secrets: "masked",
        },
      }),
});

const switches = (over: Partial<AskSwitchCtx> = {}): AskSwitchCtx => ({
  caps: caps({}),
  phase: "on",
  hasAutoAccept: false,
  autoAcceptShared: false,
  autoAcceptOn: false,
  error: null,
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

describe("browserAutoSwitch", () => {
  test("one truth for on / interactive / locked", () => {
    expect(browserAutoSwitch(caps({ actions: "auto" }), "on")).toEqual({
      on: true,
      interactive: true,
      locked: false,
    });
    expect(browserAutoSwitch(caps({}), "not-open")?.interactive).toBe(false);
    expect(browserAutoSwitch(caps({ locked: true }), "on")).toEqual({
      on: false,
      interactive: false,
      locked: true,
    });
    // No browser on this host (an older daemon): no switch at all.
    expect(browserAutoSwitch(caps({ browser: false }), "on")).toBeNull();
    expect(browserAutoSwitch(undefined, "on")).toBeNull();
  });
});

describe("askSwitchRow", () => {
  test("another ask kind keeps today's generic row and menu entry", () => {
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

  test("a browser ask's row is the browser one, its own words, no suffix", () => {
    expect(askSwitchRow(browserAsk(), switches())).toEqual({
      kind: "browser",
      text: "Browser · act without asking · this session",
      on: false,
      interactive: true,
      menu: { id: "browser_auto", label: "Browser · act without asking" },
    });
  });

  test("a hard ask: the approved words, the switch disabled, no menu entry", () => {
    const payment = askSwitchRow(
      browserAsk({ browserHard: "payment" }),
      switches({ caps: caps({ actions: "auto" }) }),
    );
    expect(payment).toEqual({
      kind: "browser",
      text: "Browser · always asks: payment — the switch never answers it",
      on: true,
      interactive: false,
      menu: null,
    });
    expect(askSwitchRow(browserAsk({ browserHard: "secret" }), switches())?.text).toBe(
      "Browser · always asks: password or card — the switch never answers it",
    );
    // A newer daemon's reason is never shown raw, and never refuses.
    expect(askSwitchRow(browserAsk({ browserHard: "webauthn" }), switches())?.text).toBe(
      "Browser · always asks: a sensitive action — the switch never answers it",
    );
  });

  test("no browser caps (an old daemon): no row and no «Auto-accept» entry", async () => {
    expect(
      askSwitchRow(browserAsk(), switches({ caps: caps({ browser: false }), hasAutoAccept: true })),
    ).toBeNull();
    const view = askCard(await stateOf(browserAsk()), {
      origin: askOrigin({}),
      cols: 40,
      ageMs: null,
      othersExist: false,
      switches: switches({ caps: caps({ browser: false }), hasAutoAccept: true }),
    });
    // The standard set's session row is the only entry (browser-asks-simplify D2).
    expect(view?.kind === "asking" ? (view.menu ?? []).map((m) => m.kind) : []).toEqual(["option"]);
  });

  test("locked or offline: readable, not flippable, no menu entry", () => {
    const locked = askSwitchRow(browserAsk(), switches({ caps: caps({ locked: true }) }));
    expect(locked?.interactive).toBe(false);
    expect(locked?.menu).toBeNull();
    const offline = askSwitchRow(browserAsk(), switches({ phase: "offline" }));
    expect(offline?.interactive).toBe(false);
  });

  test("a refused switch says so in the row, and stays flippable", () => {
    const row = askSwitchRow(browserAsk(), switches({ error: "Method not found" }));
    expect(row?.text).toBe("Couldn't switch · Method not found");
    expect(row?.interactive).toBe(true);
  });

  test("the card's `…` offers the browser switch, not the generic entry", async () => {
    const view = askCard(await stateOf(browserAsk()), {
      origin: askOrigin({}),
      cols: 40,
      ageMs: null,
      othersExist: false,
      switches: switches({ hasAutoAccept: true, autoAcceptShared: true }),
    });
    expect(view?.kind === "asking" ? view.menu?.map((m) => m.kind) : null).toEqual([
      "option",
      "browser_auto",
    ]);
    expect(view?.kind === "asking" ? view.menu?.[1]?.label : null).toBe(
      "Browser · act without asking",
    );
  });
});
