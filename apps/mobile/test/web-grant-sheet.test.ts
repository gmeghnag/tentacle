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
  AUTO_ACCEPT_DETAIL,
  AUTO_ACCEPT_LABEL,
  DEFAULT_CHOICES,
  FOREIGN_ORIGIN_WARNING,
  MAILBOX_FAILED_TEXT,
  MAILBOX_GONE_TEXT,
  MAILBOX_SENDING_TEXT,
  NO_COMPUTER_TEXT,
  NO_PASSCODE_NOTE,
  NO_SESSION_TEXT,
  REPAIR_TEXT,
  type SheetComputer,
  type SheetInput,
  type SheetMailbox,
  grantParamsOf,
  noRelayText,
  webGrantSheetView,
} from "../src/web-grant-sheet.ts";

const fill = (n: number, len = 32) => new Uint8Array(len).fill(n);
const PINNED_KEY = fill(11);
const PINNED_PQ = fill(12);
const RELAY_ADDRESS = `wss://relay.example.com/d/${"I".repeat(22)}/e2e`;

const payload: WebPayload = {
  v: 1,
  key: fill(21),
  pqId: fill(22),
  rendezvous: fill(23, 16),
  secret: fill(24),
  origin: "https://web.tentacle.so",
  label: "Firefox",
};

const mac: SheetComputer = {
  id: "mac",
  name: "Mac",
  projectLabel: "tentacle",
  computerKey: encodeBase64Url(PINNED_KEY),
  computerPqId: encodeBase64Url(PINNED_PQ),
  relayAddresses: [RELAY_ADDRESS],
  connected: true,
};

const RV = encodeBase64Url(payload.rendezvous);
/** The card's delivery for `computerId` and the scanned code's rendezvous. */
const at = (status: SheetMailbox, computerId = "mac", rv = RV): SheetInput["mailbox"] => ({
  computerId,
  rv,
  status,
});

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
    mailbox: at("delivered"),
    ...over,
  };
}

describe("the relay mailbox gates Connect (docs/feat/web-relay-mailbox.md §5)", () => {
  test("no relay address, sending, gone, failed: disabled with the reason in words", () => {
    const lanOnly = { ...mac, relayAddresses: ["wss://203.0.113.10:4001/e2e"] };
    const cases: [Partial<SheetInput>, string][] = [
      [{ computers: [lanOnly] }, noRelayText("Mac")],
      [{ computers: [{ ...mac, relayAddresses: [] }] }, noRelayText("Mac")],
      [{ mailbox: at("sending") }, MAILBOX_SENDING_TEXT],
      [{ mailbox: at("gone") }, MAILBOX_GONE_TEXT],
      [{ mailbox: at("failed") }, MAILBOX_FAILED_TEXT],
      // Nothing posted yet for this scan: still sending.
      [{ mailbox: undefined }, MAILBOX_SENDING_TEXT],
    ];
    for (const [over, reason] of cases) {
      const view = webGrantSheetView(input(over));
      expect(view.primary).toEqual({ label: "Connect", enabled: false, reason });
      expect(view.target).toBeUndefined();
      expect(view.sasLine).toBeUndefined();
    }
    expect(webGrantSheetView(input()).primary.enabled).toBe(true);
  });

  test("the card computer is resolved independently of the mailbox, never without a relay", () => {
    expect(webGrantSheetView(input({ mailbox: at("sending") })).cardComputer?.id).toBe("mac");
    expect(
      webGrantSheetView(input({ computers: [{ ...mac, relayAddresses: [] }] })).cardComputer,
    ).toBeUndefined();
    expect(
      webGrantSheetView(input({ payload: { ...payload, origin: "javascript:x" } })).cardComputer,
    ).toBeUndefined();
  });
});

describe("a delivery counts only for its computer and its scanned code", () => {
  const pc: SheetComputer = {
    ...mac,
    id: "pc",
    name: "PC",
    computerKey: encodeBase64Url(fill(13)),
  };
  test("delivered for A, sheet resolved to B → disabled (sending), no target", () => {
    const sessions = [
      { computerId: "pc", id: "p1", title: "PC work", lastChangeAt: 1, archived: false },
    ];
    const choices = { ...DEFAULT_CHOICES, computerId: "pc" };
    // Control: the same sheet with the delivery FOR pc is enabled.
    expect(
      webGrantSheetView(
        input({ computers: [mac, pc], sessions, choices, mailbox: at("delivered", "pc") }),
      ).primary.enabled,
    ).toBe(true);
    const view = webGrantSheetView(input({ computers: [mac, pc], sessions, choices }));
    expect(view.cardComputer?.id).toBe("pc");
    expect(view.primary).toEqual({
      label: "Connect",
      enabled: false,
      reason: MAILBOX_SENDING_TEXT,
    });
    expect(view.target).toBeUndefined();
  });
  test("delivered for an earlier scan's code → disabled; a gone/failed of another computer is not shown", () => {
    const stale = webGrantSheetView(input({ mailbox: at("delivered", "mac", "A".repeat(22)) }));
    expect(stale.primary.enabled).toBe(false);
    expect(stale.primary.reason).toBe(MAILBOX_SENDING_TEXT);
    expect(webGrantSheetView(input({ mailbox: at("gone", "pc") })).primary.reason).toBe(
      MAILBOX_SENDING_TEXT,
    );
  });
});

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
      input({ payload: { ...payload, origin: "https://web.tentacle.so.evil.com" } }),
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
        origin: "https://web.tentacle.so",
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

  // docs/feat/web-grant-auto-accept.md: off by default, only for the chat scope,
  // and sent ONLY when it is on.
  test("auto-accept: default off, shown only for the chat scope", () => {
    const chat = webGrantSheetView(input());
    expect(chat.autoAccept).toEqual({
      on: false,
      label: AUTO_ACCEPT_LABEL,
      detail: AUTO_ACCEPT_DETAIL,
    });
    expect(DEFAULT_CHOICES.autoAccept).toBeUndefined();
    // A read-only browser starts no turn: the choice is not shown at all.
    const read = webGrantSheetView(
      input({ choices: { ...DEFAULT_CHOICES, scope: "read", autoAccept: true } }),
    );
    expect(read.autoAccept).toBeUndefined();
  });

  test("grantParamsOf sends autoAccept only when it is on (and never for read)", () => {
    const off = { ...DEFAULT_CHOICES, scope: "chat" as const };
    const offView = webGrantSheetView(input({ choices: off }));
    expect("autoAccept" in (grantParamsOf(offView, payload, off) ?? {})).toBe(false);
    const on = { ...off, autoAccept: true };
    const onView = webGrantSheetView(input({ choices: on }));
    expect(grantParamsOf(onView, payload, on)?.autoAccept).toBe(true);
    expect(onView.autoAccept?.on).toBe(true);
    const read = { ...on, scope: "read" as const };
    expect(
      "autoAccept" in
        (grantParamsOf(webGrantSheetView(input({ choices: read })), payload, read) ?? {}),
    ).toBe(false);
  });
});
