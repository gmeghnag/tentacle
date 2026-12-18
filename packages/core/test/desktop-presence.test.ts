/** feat/desktop-whole-pc T2 (presence, the consent's state) and T5's core half (the option). */
import { describe, expect, test } from "bun:test";
import { askOptions, validateAskChoices } from "../src/ask-choices.ts";
import { type DesktopAsk, desktopAskRequest } from "../src/desktop-lease.ts";
import {
  PRESENCE_IDLE_MS,
  type PresenceFacts,
  WHOLE_PC_MINUTES,
  presence,
  wholePcState,
} from "../src/desktop-presence.ts";

const HERE: PresenceFacts = { local: true, onConsole: true, screenLocked: false, hidIdleMs: 0 };
const consent = { grantedAt: 1_000, expiresAt: 2_000 };

describe("presence (D4)", () => {
  test("every clause holds → present, up to exactly 15 minutes idle", () => {
    expect(presence(HERE)).toEqual({ present: true });
    expect(presence({ ...HERE, hidIdleMs: PRESENCE_IDLE_MS })).toEqual({ present: true });
    expect(PRESENCE_IDLE_MS).toBe(900_000);
  });

  const absent: readonly (readonly [string, Partial<PresenceFacts>, string])[] = [
    ["one ms past the idle limit", { hidIdleMs: PRESENCE_IDLE_MS + 1 }, "idle"],
    ["a turn not started here", { local: false }, "remote"],
    ["a locked screen", { screenLocked: true }, "locked"],
    [
      "a locked screen on a remote turn (locked must not be masked)",
      {
        local: false,
        screenLocked: true,
      },
      "locked",
    ],
    ["another user on the console", { onConsole: false }, "idle"],
    ["an unknown console", { onConsole: undefined }, "idle"],
    ["an unknown lock state", { screenLocked: undefined }, "idle"],
    ["an unknown idle time", { hidIdleMs: undefined }, "idle"],
    ["a nonsense idle time", { hidIdleMs: Number.NaN }, "idle"],
    ["a negative idle time", { hidIdleMs: -1 }, "idle"],
  ];
  for (const [name, change, why] of absent) {
    test(`${name} → not present (${why})`, () => {
      expect(presence({ ...HERE, ...change })).toEqual({ present: false, why } as never);
    });
  }
});

describe("the consent's state (D5)", () => {
  const here = presence(HERE);
  test("live inside its time; over AT its expiry and on a backwards clock", () => {
    expect(wholePcState(consent, here, 1_000)).toBe("live");
    expect(wholePcState(consent, here, 1_999)).toBe("live");
    expect(wholePcState(consent, here, 2_000)).toBe("ended:expiry");
    expect(wholePcState(consent, here, 999)).toBe("ended:expiry");
    expect(wholePcState(consent, here, Number.NaN)).toBe("ended:expiry");
  });
  test("idle and remote suspend; a lock ends", () => {
    const at = (change: Partial<PresenceFacts>) =>
      wholePcState(consent, presence({ ...HERE, ...change }), 1_500);
    expect(at({ hidIdleMs: PRESENCE_IDLE_MS + 1 })).toBe("suspended:idle");
    expect(at({ local: false })).toBe("suspended:remote");
    expect(at({ screenLocked: true })).toBe("ended:locked");
  });
});

describe("the consent option (D6)", () => {
  const window = { app: "Notes", id: "7", title: "List" };
  const ask: DesktopAsk = {
    verdict: "ask",
    hard: false,
    reason: "r",
    grants: true,
    remember: "app",
  };
  const ids = (decision: DesktopAsk, offer?: boolean) =>
    askOptions(desktopAskRequest(decision, { op: "type", window }, undefined, offer)).map(
      (o) => o.id,
    );

  test("offered on an app's first contact, only when told presence holds", () => {
    expect(ids(ask, true)).toContain("desktop_whole_pc");
    expect(ids(ask)).not.toContain("desktop_whole_pc");
  });

  test("never on a disclosure's ask, nor on a hard-every-time one", () => {
    expect(ids({ ...ask, remember: "display" }, true)).not.toContain("desktop_whole_pc");
    expect(ids({ ...ask, remember: "clipboard_read" }, true)).not.toContain("desktop_whole_pc");
    const { remember: _remember, ...hard } = ask;
    expect(ids({ ...hard, hard: true, grants: false }, true)).not.toContain("desktop_whole_pc");
  });

  test("a valid set; the option is lasting, never quick or primary, after the session's", () => {
    const options = askOptions(desktopAskRequest(ask, { op: "type", window }, undefined, true));
    expect(validateAskChoices(options)).toBeNull();
    const option = options.find((o) => o.id === "desktop_whole_pc");
    expect(option?.quick).toBeUndefined();
    expect(option?.primary).toBeUndefined();
    expect(option?.role).toBe("allow");
    expect(option?.lasting).toBe(true);
    // Picked, never typed: a typed field's row is spelled «Allow 30 min».
    expect(option?.field?.choices).toEqual([15, 30, 60, 120]);
    expect(option?.field?.default).toBe(30);
    expect(options.map((o) => o.id).slice(0, 3)).toEqual([
      "allow_once",
      "desktop_session",
      "desktop_whole_pc",
    ]);
    expect(option?.response).toEqual({ allowed: true, scope: "once", choice: "whole_pc" });
    expect(WHOLE_PC_MINUTES).toEqual([15, 30, 60, 120]);
  });
});
