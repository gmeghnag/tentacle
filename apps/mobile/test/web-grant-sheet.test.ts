/**
 * The connect-a-browser sheet (docs/feat/web-grant-pairing.md §5): defaults
 * Chat + 8 h; a foreign origin warns in WORDS with an icon flag and the button
 * says "Connect anyway" (never colour alone); an invalid origin has no Connect;
 * a v1 record asks to pair again; no live session disables Connect with its
 * reason; the SAS is from the PINNED computer key, never the card.
 */
import { describe, expect, test } from "bun:test";
import { type WebPayload, encodeBase64Url } from "@tentacle/protocol";
import { formatPairingSas, webSas } from "@tentacle/transport/noise";
import {
  DEFAULT_CHOICES,
  FOREIGN_ORIGIN_WARNING,
  NO_COMPUTER_TEXT,
  NO_PASSCODE_NOTE,
  NO_SESSION_TEXT,
  REPAIR_TEXT,
  type SheetComputer,
  type SheetInput,
  grantParamsOf,
  webGrantSheetView,
} from "../src/web-grant-sheet.ts";

const fill = (n: number, len = 32) => new Uint8Array(len).fill(n);
const PINNED_KEY = fill(11);
const PINNED_PQ = fill(12);

const payload: WebPayload = {
  v: 1,
  key: fill(21),
  pqId: fill(22),
  rendezvous: fill(23, 16),
  origin: "https://app.tentacle.so",
  label: "Firefox",
};

const mac: SheetComputer = {
  id: "mac",
  name: "Mac",
  projectLabel: "tentacle",
  computerKey: encodeBase64Url(PINNED_KEY),
  computerPqId: encodeBase64Url(PINNED_PQ),
  connected: true,
};

function input(over: Partial<SheetInput> = {}): SheetInput {
  return {
    payload,
    computers: [mac],
    sessions: [
      { computerId: "mac", id: "old", title: "Older", lastChangeAt: 1, archived: false },
      { computerId: "mac", id: "new", title: "Fix the build", lastChangeAt: 5, archived: false },
      { computerId: "mac", id: "arch", title: "Archived", lastChangeAt: 9, archived: true },
    ],
    choices: DEFAULT_CHOICES,
    passcode: "ok",
    ...over,
  };
}

describe("webGrantSheetView", () => {
  test("defaults: Chat, 8 h, the most recent LIVE session, plain official origin", () => {
    const view = webGrantSheetView(input());
    expect(view.scopes.find((s) => s.selected)?.label).toBe("Chat");
    expect(view.durations.find((d) => d.selected)?.label).toBe("8 h");
    expect(view.target?.session.id).toBe("new");
    expect(view.sessionChoices.map((s) => s.id)).toEqual(["new", "old"]);
    expect(view.warning).toBeUndefined();
    expect(view.primary).toEqual({ label: "Connect", enabled: true });
    expect(view.cancelFirst).toBe(false);
    const browser = view.rows.find((r) => r.key === "browser");
    expect(browser?.note).toBe("as it describes itself");
    expect(view.rows.find((r) => r.key === "access")?.note).toBe("approvals stay on this phone");
  });

  test("a foreign origin: warning TEXT + icon flag, Connect anyway, Cancel first", () => {
    const view = webGrantSheetView(
      input({ payload: { ...payload, origin: "https://app.tentacle.so.evil.com" } }),
    );
    expect(view.warning).toEqual({ icon: "warning", text: FOREIGN_ORIGIN_WARNING });
    expect(FOREIGN_ORIGIN_WARNING).toContain("doesn't come from tentacle");
    expect(view.primary.label).toBe("Connect anyway");
    expect(view.primary.enabled).toBe(true);
    expect(view.cancelFirst).toBe(true);
  });

  test("an invalid origin: no Connect", () => {
    const view = webGrantSheetView(input({ payload: { ...payload, origin: "javascript:x" } }));
    expect(view.primary.enabled).toBe(false);
    expect(grantParamsOf(view, payload, DEFAULT_CHOICES)).toBeUndefined();
  });

  test("a v1 record (no pinned fingerprint): Pair this computer again", () => {
    const { computerPqId: _drop, ...v1 } = mac;
    const view = webGrantSheetView(input({ computers: [v1] }));
    expect(view.primary).toEqual({ label: "Connect", enabled: false, reason: REPAIR_TEXT });
    expect(view.sasLine).toBeUndefined();
  });

  test("no connected computer / no live session: Connect disabled with its reason", () => {
    expect(
      webGrantSheetView(input({ computers: [{ ...mac, connected: false }] })).primary.reason,
    ).toBe(NO_COMPUTER_TEXT);
    const view = webGrantSheetView(input({ sessions: [] }));
    expect(view.primary).toEqual({ label: "Connect", enabled: false, reason: NO_SESSION_TEXT });
  });

  test("the SAS is from the PINNED computer key, not from anything in the card", () => {
    const view = webGrantSheetView(input());
    const expected = formatPairingSas(webSas(PINNED_KEY, PINNED_PQ, payload.key, payload.pqId));
    expect(view.sas).toBe(expected);
    expect(view.sasLine).toBe(`Does the browser show ${expected}?`);
  });

  test("grantParamsOf: ttl 1 / 8 / 24 h in ms, the chosen scope and target", () => {
    for (const h of [1, 8, 24] as const) {
      const choices = { ...DEFAULT_CHOICES, durationH: h, scope: "read" as const };
      const view = webGrantSheetView(input({ choices }));
      expect(grantParamsOf(view, payload, choices)).toEqual({
        browserKey: encodeBase64Url(payload.key),
        browserPqId: encodeBase64Url(payload.pqId),
        label: "Firefox",
        origin: "https://app.tentacle.so",
        sessionId: "new",
        scope: "read",
        ttlMs: h * 3_600_000,
      });
    }
  });

  test("no passcode at all: the sheet says so in one line", () => {
    expect(webGrantSheetView(input({ passcode: "none" })).note).toBe(NO_PASSCODE_NOTE);
    expect(webGrantSheetView(input()).note).toBeUndefined();
  });
});
